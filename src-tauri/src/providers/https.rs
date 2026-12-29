//! HTTPS downloads a registry lists for an instance or a mod.
//!
//! The file is written to `<name>.part` next to where it goes and only moved
//! into place once complete, so a cancelled or failed download leaves nothing
//! but that temporary file behind. It is removed, unless it came in pieces
//! and the next try can go on from it (providers::partial). An archive that
//! arrived but fails to unpack stays as that file, until the next try
//! replaces it. All paths go through files::confine: the file never lands
//! outside the instance folder.
//!
//! A plain file without a checksum that is still the server's current one is
//! not fetched again, see providers::unchanged. Nor is an archive while all it
//! unpacked is there as it came, see providers::unpacked.
//!
//! A RAR archive split into parts (a registry's `parts`) comes as one
//! download per part, each into a folder of its own beside where the archive
//! unpacks (`parts_dir`), and is unpacked once all are there (`unpack_parts`).
//! The page drives that: it opens a page download's pages before the first
//! part is fetched, and one again when what it handed over did not last.

use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{ipc::Channel, Manager};
use tokio::{io::AsyncWriteExt, sync::watch};

use crate::{
    download::{
        checksum::{
            file_matches, files_match, normalize, scoped, sha256_hex, Checksum, CHECKSUM_MISMATCH,
        },
        wait_cancelled, work, DownloadCancels, DownloadState,
    },
    error::CommandError,
    files::{
        archive::{
            extract_archive_into, extract_split_archive_into, forget_kept, keep_archive,
            EXTRACT_FAILED, MISSING_PART,
        },
        confine::{
            confined_dir, instance_root, is_plain_name, prepare_file, relative_segments,
            remove_link, UNSAFE_PATH,
        },
        disk::{write_error, WRITE_FAILED},
    },
    providers::{
        page::{
            challenge::{is_challenge, Clearance, CHALLENGE},
            hosts::max_connections,
        },
        partial,
        ranges::Ranged,
        unchanged::{self, Known},
        unpacked,
    },
};

const FAILED: &str = "errors.download.failed";
pub(crate) const HTTP_FAILED: &str = "errors.download.http_failed";
// These two pass on their own: the page tries again after them a few times
// (src/lib/download/retries.ts)
pub const CONNECTION_LOST: &str = "errors.download.connection_lost";
pub(crate) const SERVER_BUSY: &str = "errors.download.server_busy";
// A site's window handed over a download, and the site sent a web page for it
const NOT_A_FILE: &str = "errors.download.not_a_file";
pub(crate) const CANCELLED: &str = "errors.download.cancelled";

// The most parts an archive is downloaded in
const MAX_PARTS: u32 = 999;

// Progress is sent at most this often: a chunk is only a few KB, and each
// event re-renders the download's progress
pub(crate) const PROGRESS_EVERY: Duration = Duration::from_millis(100);
// How many connections a large file comes over: more from a file host's page,
// as those hosts slow each one down (AkiraBox gives one about 0.8 MB/s)
const CONNECTIONS: usize = 4;
const HOST_CONNECTIONS: usize = 8;

/// The last segment of the URL's path, decoded, when it is a usable file name
pub(crate) fn file_name_from_url(url: &reqwest::Url) -> String {
    let last = url
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .unwrap_or("");
    let decoded = percent_decode(last);
    // Decoding may reveal separators: only the part after the last one counts
    let name = decoded.rsplit(['/', '\\']).next().unwrap_or("");
    if is_plain_name(name) {
        name.to_string()
    } else {
        "download".to_string()
    }
}

/// The name of the file a download brings: `name` when it is given and
/// could be a file name (a release names its files), otherwise the URL's
pub(crate) fn download_name(url: &reqwest::Url, name: Option<&str>) -> String {
    match name.map(str::trim) {
        Some(name) if is_plain_name(name) => name.to_string(),
        _ => file_name_from_url(url),
    }
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = |byte: u8| (byte as char).to_digit(16);
            if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Where a download goes, as segments from the instance folder: the folder
/// and the file's name in it. With `extract`, `path` is the folder to unpack
/// into and the file is the archive. Otherwise `path` is the file, or, when
/// it ends in a slash, the folder to put the file from the URL in.
pub(crate) fn destination(
    path: Option<&str>,
    extract: bool,
    url_name: &str,
) -> Result<(Vec<String>, String), String> {
    let path = path.map(str::trim).filter(|path| !path.is_empty());
    let Some(path) = path else {
        return Ok((Vec::new(), url_name.to_string()));
    };
    let mut segments = relative_segments(path)?;
    if extract || path.ends_with('/') || path.ends_with('\\') {
        return Ok((segments, url_name.to_string()));
    }
    let name = segments.pop().ok_or(UNSAFE_PATH)?;
    Ok((segments, name))
}

pub(crate) fn http_client() -> Result<reqwest::Client, String> {
    client_builder().build().map_err(|_| FAILED.to_string())
}

/// A client that carries the session a site granted once the user passed its
/// check (providers::page::challenge), or a plain one
pub(crate) fn http_client_for(clearance: Option<&Clearance>) -> Result<reqwest::Client, String> {
    client_builder_for(clearance)?
        .build()
        .map_err(|_| FAILED.to_string())
}

fn client_builder_for(clearance: Option<&Clearance>) -> Result<reqwest::ClientBuilder, String> {
    let Some(clearance) = clearance else {
        return Ok(client_builder());
    };
    let jar = clearance.jar().ok_or(FAILED)?;
    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(language) = clearance
        .accept_language
        .as_deref()
        .and_then(|language| language.parse().ok())
    {
        headers.insert(reqwest::header::ACCEPT_LANGUAGE, language);
    }
    if let Some(referer) = clearance
        .referer
        .as_deref()
        .and_then(|referer| referer.parse().ok())
    {
        headers.insert(reqwest::header::REFERER, referer);
    }
    Ok(client_builder()
        .default_headers(headers)
        .cookie_provider(std::sync::Arc::new(jar))
        // The session only holds with the window's user agent, and some
        // hosts' files with its languages too
        .user_agent(&clearance.user_agent))
}

pub(crate) fn client_builder() -> reqwest::ClientBuilder {
    steamroom::tls::ensure_crypto_provider();
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        // A stalled server fails the download; a slow one does not
        .read_timeout(Duration::from_secs(60))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.url().scheme() != "https" {
                attempt.error("redirect away from https")
            } else if attempt.previous().len() >= 10 {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        // BRAND_USER_AGENT is set when the launcher is built (scripts/tauri.mjs)
        .user_agent(format!(
            "{}/{}",
            option_env!("BRAND_USER_AGENT").unwrap_or("LaunchLeg"),
            env!("CARGO_PKG_VERSION")
        ))
}

/// The size a server gives for the file at `url`, read before downloading it.
/// Asks with HEAD, then with a GET whose body is never read, as some servers
/// refuse HEAD or leave the size out of it. `None` when it gives none.
pub(crate) async fn remote_size(url: &str) -> Option<u64> {
    let url = reqwest::Url::parse(url).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let client = http_client().ok()?;
    // Read from the header: a HEAD response has no body, so its own length
    // is always 0
    let length = |response: &reqwest::Response| {
        response
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)?
            .to_str()
            .ok()?
            .parse::<u64>()
            .ok()
            .filter(|bytes| *bytes > 0)
    };
    if let Ok(response) = client.head(url.clone()).send().await {
        if response.status().is_success() {
            if let Some(bytes) = length(&response) {
                return Some(bytes);
            }
        }
    }
    // Dropped right after the headers arrive, which ends the transfer
    let response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    length(&response)
}

/// What a request that got no answer fails with: a lost connection or a
/// timeout, unless the request itself was refused (a redirect away from https)
pub(crate) fn send_error(error: &reqwest::Error) -> &'static str {
    if error.is_redirect() || error.is_builder() {
        FAILED
    } else {
        CONNECTION_LOST
    }
}

/// What an answer without the file fails with: a server that is busy or
/// broken for now, or one that does not give the file
pub(crate) fn status_error(status: reqwest::StatusCode) -> &'static str {
    use reqwest::StatusCode;
    if status.is_server_error()
        || status == StatusCode::TOO_MANY_REQUESTS
        || status == StatusCode::REQUEST_TIMEOUT
    {
        SERVER_BUSY
    } else {
        HTTP_FAILED
    }
}

/// What a server answered with: the file, to be read from the response, or
/// over several connections when it is large and its server gives pieces
struct Offer {
    response: reqwest::Response,
    ranged: Option<Ranged>,
}

impl From<reqwest::Response> for Offer {
    fn from(response: reqwest::Response) -> Self {
        Self {
            response,
            ranged: None,
        }
    }
}

/// Writes the response into `part`, until it ends or the download is
/// cancelled, hashing it on the way. Resolves with its size and SHA-256. The
/// file is closed before this returns, so it can be moved or removed right
/// away (Windows keeps an open file). One that comes in pieces goes on from
/// what `record` says is there, and keeps it up to date.
async fn transfer(
    offer: impl Into<Offer>,
    part: &Path,
    record: Option<&Path>,
    channel: &Channel<DownloadState>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(u64, String), String> {
    let Offer {
        mut response,
        ranged,
    } = offer.into();
    if let Some(ranged) = ranged {
        drop(response);
        return ranged.transfer(part, record, channel, cancel).await;
    }
    if let Some(record) = record {
        partial::start_over(record, part);
    }
    let mut file = tokio::fs::File::create(part)
        .await
        .map_err(|error| write_error(&error, WRITE_FAILED))?;
    let result: Result<(u64, String), String> = async {
        let mut hasher = Sha256::new();
        let mut written = 0u64;
        let mut unsent = 0u64;
        let mut sent_at = Instant::now();
        loop {
            let chunk = tokio::select! {
                chunk = response.chunk() => chunk.map_err(|_| CONNECTION_LOST.to_string())?,
                _ = wait_cancelled(cancel) => return Err(CANCELLED.to_string()),
            };
            let Some(chunk) = chunk else { break };
            crate::download::activity::count_received(chunk.len() as u64);
            // The user's speed limit; the next read waits for it. A wait is
            // short (one read's worth), so the read timeout never sees it.
            tokio::select! {
                _ = crate::download::settings::throttle_http(chunk.len()) => {}
                _ = wait_cancelled(cancel) => return Err(CANCELLED.to_string()),
            }
            file.write_all(&chunk)
                .await
                .map_err(|error| write_error(&error, WRITE_FAILED))?;
            hasher.update(&chunk);
            written += chunk.len() as u64;
            unsent += chunk.len() as u64;
            if sent_at.elapsed() >= PROGRESS_EVERY {
                let _ = channel.send(DownloadState::ChunkCompleted { bytes: unsent });
                unsent = 0;
                sent_at = Instant::now();
            }
        }
        file.flush()
            .await
            .map_err(|error| write_error(&error, WRITE_FAILED))?;
        if unsent > 0 {
            let _ = channel.send(DownloadState::ChunkCompleted { bytes: unsent });
        }
        Ok((written, sha256_hex(hasher)))
    }
    .await;
    drop(file.into_std().await);
    result
}

#[allow(clippy::too_many_arguments)]
async fn run_file_download(
    url: String,
    name: Option<String>,
    dir: String,
    path: Option<String>,
    extract: bool,
    keep: bool,
    strip_root: bool,
    password: Option<String>,
    checksum: Option<Checksum>,
    clearance: Option<&Clearance>,
    part: Option<Part>,
    // Where what servers said about files is kept, see providers::unchanged
    records: Option<&Path>,
    // Where what is there of an unfinished file is kept, see providers::partial
    unfinished: Option<&Path>,
    // Where what the archive unpacked is kept, see providers::unpacked
    unpacked: Option<&Path>,
    channel: &Channel<DownloadState>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Option<Checksum>, String> {
    let url = reqwest::Url::parse(&url).map_err(|_| FAILED.to_string())?;
    if url.scheme() != "https" {
        return Err(FAILED.into());
    }
    if let Some(part) = part {
        if !extract {
            return Err(FAILED.into());
        }
        let single = match checksum {
            Some(Checksum::Single(hash)) if part.index == 1 => normalize(&hash),
            _ => None,
        };
        let target = PartTarget {
            dir: &dir,
            path: path.as_deref(),
            part,
            hash: single,
            name: download_name(&url, name.as_deref()),
        };
        return stage_part(&url, target, clearance, unfinished, channel, cancel).await;
    }
    // What this download checks, see download::checksum
    let expected = checksum.as_ref().and_then(|checksum| {
        scoped(
            checksum,
            url.as_str(),
            name.as_deref(),
            path.as_deref(),
            extract,
        )
    });
    let (folder, name) = destination(
        path.as_deref(),
        extract,
        &download_name(&url, name.as_deref()),
    )?;
    let root = instance_root(&dir)?;
    let folder = confined_dir(&root, &root, &folder)?;
    // An archive is only ever the temporary file: its own name is not written
    let target = if extract {
        None
    } else {
        Some(prepare_file(&folder, &name)?)
    };
    let part = prepare_file(&folder, &format!("{name}.part"))?;

    // Already there with the right hash: nothing to fetch. An archive with a
    // single hash is gone once unpacked: what it brought tells, below.
    let on_disk = match (&expected, &target) {
        (Some(Checksum::Single(hash)), Some(target)) => {
            let (target, hash, report) = (target.clone(), hash.clone(), channel.clone());
            tokio::task::spawn_blocking(move || {
                work::reported(report, || file_matches(&target, &hash))
            })
            .await
            .ok()
            .flatten()
        }
        (Some(Checksum::Map(files)), _) if extract => {
            let (root, files, report) = (root.clone(), files.clone(), channel.clone());
            tokio::task::spawn_blocking(move || {
                work::reported(report, || files_match(&root, &files))
            })
            .await
            .ok()
            .flatten()
        }
        _ => None,
    };
    if let Some(bytes) = on_disk {
        send_skipped(name, bytes, channel);
        return Ok(expected);
    }

    // A checksum already told that the file on disk is another one, and a
    // link a site's window handed over is only good once
    let record = match (&expected, &target, clearance) {
        (None, Some(_), None) => records.map(|folder| unchanged::record_path(folder, &url)),
        _ => None,
    };
    // Without a checksum the server is asked, which a link good only once
    // can't be
    let unpacked = match (&expected, unpacked) {
        (Some(Checksum::Map(_)), _) | (_, None) => None,
        (None, _) if clearance.is_some() => None,
        (_, Some(record)) if extract => Some((
            record.to_path_buf(),
            unpacked::Source::new(&url, strip_root, keep),
        )),
        _ => None,
    };
    let known = match (&record, &target) {
        _ if unpacked.is_some() => {
            let (unpacked, root, report) = (unpacked.clone(), root.clone(), channel.clone());
            let hash = match &expected {
                Some(Checksum::Single(hash)) => Some(hash.clone()),
                _ => None,
            };
            let known = tokio::task::spawn_blocking(move || {
                let (record, source) = unpacked?;
                work::reported(report, || {
                    unpacked::known(&record, &root, &source, hash.as_deref())
                })
            })
            .await
            .ok()
            .flatten();
            if let (Some(known), Some(_)) = (&known, &expected) {
                send_skipped(name, known.bytes, channel);
                return Ok(expected);
            }
            known
        }
        (Some(record), Some(target)) => {
            let (record, target, report) = (record.clone(), target.clone(), channel.clone());
            tokio::task::spawn_blocking(move || {
                work::reported(report, || unchanged::known(&record, &target))
            })
            .await
            .ok()
            .flatten()
        }
        _ => None,
    };
    let offer = match fetch(&url, clearance, known, cancel).await? {
        Answer::File(offer) => *offer,
        Answer::Unchanged { bytes } => {
            send_skipped(name, bytes, channel);
            return Ok(expected);
        }
    };
    let placement = Placement {
        root,
        folder,
        part,
        target,
        keep: (extract && keep).then_some(name),
        strip_root,
        password,
        record,
        unfinished: unfinished.map(Path::to_path_buf),
        unpacked,
    };
    receive(offer, placement, expected, channel, cancel).await
}

/// Tells the page that the file is there already
fn send_skipped(filename: String, bytes: u64, channel: &Channel<DownloadState>) {
    let _ = channel.send(DownloadState::DownloadStarted {
        total_bytes: bytes,
        total_files: 1,
    });
    let _ = channel.send(DownloadState::FileSkipped { filename, bytes });
    let _ = channel.send(DownloadState::DownloadCompleted {
        bytes_downloaded: 0,
        files_completed: 0,
        files_skipped: 1,
        files_removed: 0,
    });
}

/// What a server said when asked for a file
enum Answer {
    File(Box<Offer>),
    /// The file on disk, of this size, is still its current one
    Unchanged {
        bytes: u64,
    },
}

/// Asks for the file at `url`, with the session a site granted if there is
/// one: the response, once the server answered with the file. With `known`,
/// the server may say that the file did not change instead.
async fn fetch(
    url: &reqwest::Url,
    clearance: Option<&Clearance>,
    known: Option<Known>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Answer, String> {
    let client = http_client_for(clearance)?;
    let mut request = client.get(url.clone());
    if let Some(known) = &known {
        request = request.header(reqwest::header::IF_NONE_MATCH, &known.etag);
    }
    let response = tokio::select! {
        response = request.send() => {
            response.map_err(|error| send_error(&error).to_string())?
        }
        _ = wait_cancelled(cancel) => return Err(CANCELLED.into()),
    };
    // Dropping the response ends a transfer the server started all the same
    if let Some(known) = known.filter(|known| known.is_current(&response)) {
        return Ok(Answer::Unchanged { bytes: known.bytes });
    }
    if !response.status().is_success() {
        // The page asks the user to pass the check, see providers::page::challenge
        return Err(if is_challenge(&response) {
            CHALLENGE
        } else {
            status_error(response.status())
        }
        .into());
    }
    // A file a site's window handed over is never a web page: one there means
    // the site wanted its page again (a check, or a link only good once), and
    // saving it would leave a page where the file belongs
    if clearance.is_some() && is_web_page(response.headers()) {
        return Err(NOT_A_FILE.into());
    }
    // HTTP/2 would send everything over one connection
    let several = client_builder_for(clearance)?
        .http1_only()
        .build()
        .map_err(|_| FAILED)?;
    let connections = if clearance.is_some() {
        max_connections(url).unwrap_or(HOST_CONNECTIONS)
    } else {
        CONNECTIONS
    };
    let ranged = tokio::select! {
        ranged = Ranged::of(&response, several, connections) => ranged,
        _ = wait_cancelled(cancel) => return Err(CANCELLED.into()),
    };
    Ok(Answer::File(Box::new(Offer { response, ranged })))
}

/// One part of an archive split into parts: which archive, by the address
/// the registry gives for its first part, and which part, from 1
#[derive(Debug, Clone, Deserialize)]
pub struct Part {
    key: String,
    index: u32,
}

/// Where a part goes, and the hash it has to have (the first part's, when
/// the checksum is a single hash)
struct PartTarget<'a> {
    dir: &'a str,
    path: Option<&'a str>,
    part: Part,
    hash: Option<String>,
    // The part's own file name, kept with it for `keepArchive`
    name: String,
}

/// The folder an archive's parts wait in until all are there: inside the
/// folder it unpacks into (from `path`), named after the archive's `key`
fn parts_dir(root: &Path, path: Option<&str>, key: &str) -> Result<PathBuf, String> {
    let (mut folder, _) = destination(path, true, "")?;
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    folder.push(format!(".parts-{}", &sha256_hex(hasher)[..16]));
    confined_dir(root, root, &folder)
}

fn part_name(index: u32) -> String {
    format!("part{index}")
}

/// The file next to a part that holds the part's own name
fn part_name_file(index: u32) -> String {
    format!("part{index}.name")
}

/// The parts of an archive that arrived whole, from the first one on without
/// a gap: a part has its name only once all of it is there (`stage_part`)
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct StagedParts {
    count: u32,
    bytes: u64,
}

fn staged_in(parts: &Path) -> StagedParts {
    let mut staged = StagedParts::default();
    while let Ok(meta) = std::fs::metadata(parts.join(part_name(staged.count + 1))) {
        if !meta.is_file() || staged.count == MAX_PARTS {
            break;
        }
        staged.count += 1;
        staged.bytes += meta.len();
    }
    staged
}

/// The parts of a paused download that are there already, so it goes on
/// with the next one
#[tauri::command]
pub fn staged_parts(
    dir: String,
    key: String,
    path: Option<String>,
) -> Result<StagedParts, CommandError> {
    if !Path::new(&dir).is_dir() {
        return Ok(StagedParts::default());
    }
    let root = instance_root(&dir)?;
    let parts = parts_dir(&root, path.as_deref(), &key)?;
    let staged = staged_in(&parts);
    // Looking for the folder made it; one with nothing in it goes
    let _ = std::fs::remove_dir(&parts);
    Ok(staged)
}

/// Removes everything in `folder` but the file `except`
fn clear_folder(folder: &Path, except: &str) -> std::io::Result<()> {
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let is_dir = entry.file_type()?.is_dir();
        if is_dir {
            std::fs::remove_dir_all(entry.path())?;
        } else if entry.file_name() != except {
            remove_link(&entry.path())?;
        }
    }
    Ok(())
}

/// Downloads one part of an archive into its parts folder. The first part
/// starts the folder afresh, but for what is there of itself. A part that
/// fails or is stopped is removed, unless the next try can go on from it; the
/// others stay for the page to go on from them, or to `discard_parts`.
async fn stage_part(
    url: &reqwest::Url,
    PartTarget {
        dir,
        path,
        part,
        hash,
        name,
    }: PartTarget<'_>,
    clearance: Option<&Clearance>,
    unfinished: Option<&Path>,
    channel: &Channel<DownloadState>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Option<Checksum>, String> {
    if part.index == 0 || part.index > MAX_PARTS {
        return Err(FAILED.into());
    }
    let root = instance_root(dir)?;
    let parts = parts_dir(&root, path, &part.key)?;
    let arriving = format!("{}.part", part_name(part.index));
    if part.index == 1 {
        clear_folder(&parts, &arriving).map_err(|error| write_error(&error, WRITE_FAILED))?;
    }
    let file = prepare_file(&parts, &part_name(part.index))?;
    let arriving = prepare_file(&parts, &arriving)?;
    std::fs::write(parts.join(part_name_file(part.index)), name.as_bytes())
        .map_err(|error| write_error(&error, WRITE_FAILED))?;

    let Answer::File(offer) = fetch(url, clearance, None, cancel).await? else {
        return Err(HTTP_FAILED.into());
    };
    let offer = *offer;
    let _ = channel.send(DownloadState::DownloadStarted {
        total_bytes: offer.response.content_length().unwrap_or(0),
        total_files: 1,
    });
    let written = match transfer(offer, &arriving, unfinished, channel, cancel).await {
        Ok((_, got)) if hash.as_ref().is_some_and(|want| *want != got) => {
            Err(CHECKSUM_MISMATCH.to_string())
        }
        Ok((written, _)) => std::fs::rename(&arriving, &file)
            .map(|()| written)
            .map_err(|error| write_error(&error, WRITE_FAILED)),
        Err(error) => Err(error),
    };
    let written = written.inspect_err(|_| {
        partial::clear(&arriving, unfinished);
    })?;
    let _ = channel.send(DownloadState::DownloadCompleted {
        bytes_downloaded: written,
        files_completed: 0,
        files_skipped: 0,
        files_removed: 0,
    });
    Ok(None)
}

/// Unpacks an archive whose `count` parts `download_file` brought, into the
/// folder `path` names (the instance folder when not set), then removes the
/// parts, or with `keep_archive` moves them there under their own names.
/// When it fails to unpack, the parts stay where they are.
/// With `strip_root`, the archive's single top-level folder is left out;
/// `password` opens it. A checksum map has to match what came out; a
/// single hash was the first part's, checked as it arrived. Resolves with
/// the part of the checksum that was checked, for the instance's record.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn unpack_parts(
    app: tauri::AppHandle,
    dir: String,
    key: String,
    path: Option<String>,
    count: u32,
    strip_root: Option<bool>,
    password: Option<String>,
    checksum: Option<Checksum>,
    keep_archive: Option<bool>,
    channel: Channel<DownloadState>,
) -> Result<Option<Checksum>, CommandError> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    let unpacked = tokio::task::spawn_blocking(move || {
        let root = instance_root(&dir)?;
        let parts = parts_dir(&root, path.as_deref(), &key)?;
        let options = UnpackOptions {
            count,
            keep: keep_archive.unwrap_or(false),
            strip_root: strip_root.unwrap_or(false),
            password,
            expected: checksum
                .as_ref()
                .and_then(|checksum| scoped(checksum, &key, None, path.as_deref(), true)),
        };
        work::reported(channel, || {
            unpack_and_clear_parts(&root, path.as_deref(), &parts, options)
        })
    })
    .await
    .map_err(|_| EXTRACT_FAILED.to_string())?;
    Ok(unpacked?)
}

struct UnpackOptions {
    count: u32,
    keep: bool,
    strip_root: bool,
    password: Option<String>,
    expected: Option<Checksum>,
}

/// Whether a downloaded archive is done with: it unpacked, even if what came
/// out is not what the checksum lists. One that failed to unpack stays.
fn archive_unpacked<T>(result: &Result<T, String>) -> bool {
    match result {
        Ok(_) => true,
        Err(error) => error == CHECKSUM_MISMATCH,
    }
}

/// `unpack_parts_in`, then removes the parts unless they failed to unpack
fn unpack_and_clear_parts(
    root: &Path,
    path: Option<&str>,
    parts: &Path,
    options: UnpackOptions,
) -> Result<Option<Checksum>, String> {
    let result = unpack_parts_in(root, path, parts, options);
    if archive_unpacked(&result) {
        let _ = std::fs::remove_dir_all(parts);
    }
    result
}

fn unpack_parts_in(
    root: &Path,
    path: Option<&str>,
    parts: &Path,
    UnpackOptions {
        count,
        keep,
        strip_root,
        password,
        expected,
    }: UnpackOptions,
) -> Result<Option<Checksum>, String> {
    if count == 0 || count > MAX_PARTS {
        return Err(FAILED.into());
    }
    let (folder, _) = destination(path, true, "")?;
    let dest = confined_dir(root, root, &folder)?;
    let files: Vec<PathBuf> = (1..=count)
        .map(|index| parts.join(part_name(index)))
        .collect();
    if !files.iter().all(|file| file.is_file()) {
        return Err(MISSING_PART.into());
    }
    let kept = if keep { kept_names(parts, count) } else { None };
    for name in kept.iter().flatten() {
        forget_kept(&dest, name);
    }
    extract_split_archive_into(
        &files[0],
        &files[1..],
        root,
        &dest,
        strip_root,
        password.as_deref().filter(|password| !password.is_empty()),
    )?;
    // Every file the checksum lists has to have come out right
    if let Some(Checksum::Map(files)) = &expected {
        if files_match(root, files).is_none() {
            return Err(CHECKSUM_MISMATCH.into());
        }
    }
    for (file, name) in files.iter().zip(kept.iter().flatten()) {
        keep_archive(file, &dest, name);
    }
    Ok(expected)
}

/// The own names of an archive's parts, as `stage_part` recorded them. None
/// when one is missing, or two would be one file: the parts are not kept.
fn kept_names(parts: &Path, count: u32) -> Option<Vec<String>> {
    let names = (1..=count)
        .map(|index| std::fs::read_to_string(parts.join(part_name_file(index))).ok())
        .collect::<Option<Vec<String>>>()?;
    let mut seen = std::collections::HashSet::new();
    let distinct = names
        .iter()
        .all(|name| is_plain_name(name) && seen.insert(name.to_lowercase()));
    if !distinct {
        eprintln!("Not keeping an archive's parts: their names clash");
    }
    distinct.then_some(names)
}

/// Removes the parts `download_file` brought for an archive that is not
/// unpacked after all: one failed or the download was cancelled
#[tauri::command]
pub async fn discard_parts(
    app: tauri::AppHandle,
    dir: String,
    key: String,
    path: Option<String>,
) -> Result<(), CommandError> {
    // Deleted meanwhile: looking for the parts would make it again
    if !Path::new(&dir).is_dir() {
        return Ok(());
    }
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    let root = instance_root(&dir)?;
    let parts = parts_dir(&root, path.as_deref(), &key)?;
    let _ = std::fs::remove_dir_all(parts);
    Ok(())
}

/// Whether a response is a web page, by its type
fn is_web_page(headers: &reqwest::header::HeaderMap) -> bool {
    headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.trim().to_ascii_lowercase())
        .is_some_and(|value| {
            value.starts_with("text/html") || value.starts_with("application/xhtml+xml")
        })
}

/// Where an arriving download goes, all inside the instance folder `root`
struct Placement {
    root: PathBuf,
    // The file's folder, or the one an archive unpacks into
    folder: PathBuf,
    part: PathBuf,
    // `None` for an archive: only its contents are kept
    target: Option<PathBuf>,
    // An archive's name, when it stays next to what it unpacked
    keep: Option<String>,
    strip_root: bool,
    // Opens an encrypted archive
    password: Option<String>,
    // Where the file's ETag is kept for the next time, see providers::unchanged
    record: Option<PathBuf>,
    // Where what is there of it is kept while it arrives, see providers::partial
    unfinished: Option<PathBuf>,
    // Where what an archive unpacked is kept, and what it is kept of, see
    // providers::unpacked
    unpacked: Option<(PathBuf, unpacked::Source)>,
}

/// Takes the response into place and checks it against `expected`: the file,
/// or with an archive (`target` not set) what it unpacked. An archive that
/// fails to unpack stays as its `part` file.
async fn receive(
    offer: impl Into<Offer>,
    Placement {
        root,
        folder,
        part,
        target,
        keep,
        strip_root,
        password,
        record,
        unfinished,
        unpacked,
    }: Placement,
    expected: Option<Checksum>,
    channel: &Channel<DownloadState>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Option<Checksum>, String> {
    let extract = target.is_none();
    let offer = offer.into();
    let etag = unchanged::etag(offer.response.headers());
    let _ = channel.send(DownloadState::DownloadStarted {
        total_bytes: offer.response.content_length().unwrap_or(0),
        total_files: 1,
    });

    // Only the transfer races the cancel: unpacking or moving the file into
    // place runs to the end, so a cancel never leaves half an archive behind
    let (written, hash) = match transfer(offer, &part, unfinished.as_deref(), channel, cancel).await
    {
        Ok((written, hash)) => {
            if matches!(&expected, Some(Checksum::Single(want)) if *want != hash) {
                let _ = std::fs::remove_file(&part);
                return Err(CHECKSUM_MISMATCH.into());
            }
            (written, hash)
        }
        Err(error) => {
            partial::clear(&part, unfinished.as_deref());
            return Err(error);
        }
    };

    if extract {
        let _ = channel.send(DownloadState::DownloadUnpacking);
        let archive = part.clone();
        let files = match &expected {
            Some(Checksum::Map(files)) => Some(files.clone()),
            _ => None,
        };
        let report = channel.clone();
        let unpack = move || {
            if let Some(name) = &keep {
                forget_kept(&folder, name);
            }
            let mut brought =
                extract_archive_into(&archive, &root, &folder, strip_root, password.as_deref())?;
            // Every file the checksum lists has to have come out right
            match files {
                Some(files) if files_match(&root, &files).is_none() => {
                    return Err(CHECKSUM_MISMATCH.to_string());
                }
                _ => {}
            }
            if let Some(name) = &keep {
                if keep_archive(&archive, &folder, name) {
                    brought.file(&root, &folder.join(name), hash.clone());
                }
            }
            if let Some((record, source)) = unpacked {
                unpacked::remember(&record, source, hash, etag, brought);
            }
            Ok(())
        };
        let unpacked = tokio::task::spawn_blocking(move || work::reported(report, unpack))
            .await
            .unwrap_or_else(|_| Err(EXTRACT_FAILED.to_string()));
        if archive_unpacked(&unpacked) {
            let _ = std::fs::remove_file(&part);
        }
        unpacked?;
    } else if let Some(target) = target {
        if std::fs::rename(&part, &target).is_err() {
            let _ = std::fs::remove_file(&part);
            return Err(WRITE_FAILED.into());
        }
        if let Some(record) = record {
            unchanged::remember(&record, etag, hash);
        }
    }

    let _ = channel.send(DownloadState::DownloadCompleted {
        bytes_downloaded: written,
        files_completed: 1,
        files_skipped: 0,
        files_removed: 0,
    });
    Ok(expected)
}

/// Downloads one file over HTTPS into the instance folder `dir`, see
/// `destination` for where it goes. `cancel_download` with the same id stops
/// it; it then fails with the cancelled error. A large file goes on from what
/// a stopped run with the same id brought, until `discard_partial` removes it.
///
/// With a `checksum` (the registry's, its URL already fetched), a file that
/// is already there with the right hash is not downloaded again, and one that
/// arrives with another hash fails with the mismatch error. Resolves with the
/// part of the checksum that was checked, for the instance's record. Without
/// one, a plain file is fetched again only when the server has another one.
///
/// A site that asks to verify the user first fails it with the challenge
/// error; the try after `solve_challenge` sends the `clearance` it gave.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn download_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadCancels>,
    download_id: String,
    url: String,
    // The file's name, when it is not the URL's (a release's file)
    name: Option<String>,
    dir: String,
    path: Option<String>,
    extract: Option<bool>,
    // With extract, the archive stays next to what it unpacked
    keep_archive: Option<bool>,
    strip_root: Option<bool>,
    // The archive's password, with extract
    password: Option<String>,
    checksum: Option<Checksum>,
    // The session a site granted once its check was passed
    clearance: Option<Clearance>,
    // One part of an archive split into parts, see `unpack_parts`
    part: Option<Part>,
    channel: Channel<DownloadState>,
) -> Result<Option<Checksum>, String> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    let records = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|cache| cache.join("downloads"));
    let unfinished = records
        .as_ref()
        .map(|folder| partial::record_path(folder, &download_id));
    let unpacked = records
        .as_ref()
        .map(|folder| unpacked::record_path(folder, &download_id));
    let (run, mut cancel) = state.register(&download_id);
    let result = run_file_download(
        url,
        name,
        dir,
        path,
        extract.unwrap_or(false),
        keep_archive.unwrap_or(false),
        strip_root.unwrap_or(false),
        password,
        checksum,
        clearance.as_ref(),
        part,
        records.as_deref(),
        unfinished.as_deref(),
        unpacked.as_deref(),
        &channel,
        &mut cancel,
    )
    .await;
    state.release(&download_id, run);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::{
        archive::UNKNOWN_ARCHIVE,
        confine::{instance_root, tests::scratch},
    };
    use tokio::{io::AsyncReadExt, net::TcpListener};

    /// A plain HTTP server that sends `body` and then, with `stall`, keeps
    /// the connection open without finishing the response
    async fn spawn_server(body: &'static [u8], stall: bool) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    let length = if stall { body.len() * 4 } else { body.len() };
                    let head = format!(
                        "HTTP/1.1 200 OK
Content-Length: {length}

"
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(body).await;
                    let _ = socket.flush().await;
                    if stall {
                        tokio::time::sleep(Duration::from_secs(3600)).await;
                    }
                });
            }
        });
        port
    }

    async fn response(port: u16) -> reqwest::Response {
        steamroom::tls::ensure_crypto_provider();
        reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/file.bin"))
            .send()
            .await
            .unwrap()
    }

    fn channel() -> Channel<DownloadState> {
        Channel::new(|_| Ok(()))
    }

    #[tokio::test]
    async fn transfer_writes_the_whole_body() {
        let dir = scratch("http-transfer");
        let part = dir.join("file.bin.part");
        let port = spawn_server(b"0123456789", false).await;
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let received = crate::download::activity::received();
        let (written, hash) = transfer(response(port).await, &part, None, &channel(), &mut cancel)
            .await
            .unwrap();
        assert_eq!(written, 10);
        // Counted as the launcher's traffic (other tests count too: at least)
        assert!(crate::download::activity::received() >= received + 10);
        assert_eq!(
            hash,
            "84d89877f0d4041efb6bf91a16f0248f2fd573e6af05c19f96bedb9f882f7882"
        );
        assert_eq!(std::fs::read(&part).unwrap(), b"0123456789");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn cancel_stops_the_transfer_and_frees_the_file() {
        let dir = scratch("http-cancel");
        let part = dir.join("file.bin.part");
        let port = spawn_server(b"first bytes", true).await;
        let (cancel_tx, mut cancel) = watch::channel(false);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let _ = cancel_tx.send(true);
            // Keep the switch alive: a dropped one is not a cancel
            tokio::time::sleep(Duration::from_secs(3600)).await;
        });
        let started = Instant::now();
        let result = transfer(response(port).await, &part, None, &channel(), &mut cancel).await;
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert!(started.elapsed() < Duration::from_secs(5));
        // Closed already, so it can be removed right away (Windows refuses an open file)
        std::fs::remove_file(&part).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn parts_count_once_whole_and_without_a_gap() {
        let dir = scratch("http-staged");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let key = "https://example.com/game.part1.rar";
        let staged = || {
            staged_parts(
                dir.to_str().unwrap().to_string(),
                key.to_string(),
                Some("Game/".to_string()),
            )
            .unwrap()
        };
        assert_eq!(staged(), StagedParts::default());
        // Looking leaves no folder behind
        assert_eq!(std::fs::read_dir(root.join("Game")).unwrap().count(), 0);

        let parts = parts_dir(&root, Some("Game/"), key).unwrap();
        for (name, text) in [
            ("part1", "one"),
            ("part1.name", "game.part1.rar"),
            ("part2", "two2"),
            // Still arriving when the launcher closed
            ("part3.part", "th"),
            ("part4", "four"),
        ] {
            std::fs::write(parts.join(name), text).unwrap();
        }
        assert_eq!(staged(), StagedParts { count: 2, bytes: 7 });
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_busy_server_is_told_apart_from_a_refusal() {
        use reqwest::StatusCode;
        for status in [500, 502, 503, 429, 408] {
            let status = StatusCode::from_u16(status).unwrap();
            assert_eq!(status_error(status), SERVER_BUSY, "{status}");
        }
        for status in [400, 401, 403, 404, 410] {
            let status = StatusCode::from_u16(status).unwrap();
            assert_eq!(status_error(status), HTTP_FAILED, "{status}");
        }
    }

    #[test]
    fn an_archive_in_parts_unpacks_from_all_of_them() {
        use crate::files::archive::rar::tests::{content, rar4_volumes};
        let dir = scratch("http-parts");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let key = "https://example.com/game.part1.rar";
        let parts = parts_dir(&root, Some("Game/"), key).unwrap();
        // Inside the folder it unpacks into, one folder per archive
        assert!(parts.starts_with(root.join("Game")));
        assert_ne!(
            parts,
            parts_dir(&root, Some("Game/"), "https://example.com/other.rar").unwrap()
        );
        for (index, volume) in rar4_volumes("data.bin", &content(), 3, true)
            .iter()
            .enumerate()
        {
            std::fs::write(parts.join(part_name(index as u32 + 1)), volume).unwrap();
        }
        let options = |count, expected| UnpackOptions {
            count,
            keep: false,
            strip_root: false,
            password: None,
            expected,
        };
        let unpack = |count, expected| {
            unpack_parts_in(&root, Some("Game/"), &parts, options(count, expected))
        };
        // A part that never came
        assert_eq!(unpack(4, None).unwrap_err(), MISSING_PART);
        // The third is there but not counted: it is not read
        assert_eq!(unpack(2, None).unwrap_err(), MISSING_PART);
        // What came out has to match the map
        let wrong = Checksum::Map([("Game/data.bin".to_string(), A.to_string())].into());
        assert_eq!(unpack(3, Some(wrong)).unwrap_err(), CHECKSUM_MISMATCH);
        let mut hasher = Sha256::new();
        hasher.update(content());
        let right = Checksum::Map([("Game/data.bin".to_string(), sha256_hex(hasher))].into());
        assert_eq!(unpack(3, Some(right.clone())).unwrap(), Some(right));
        assert_eq!(
            std::fs::read(root.join("Game/data.bin")).unwrap(),
            content()
        );

        // Kept, the parts go next to it under their own names
        let names = ["Game.part1.rar", "Game.part2.rar", "Game.part3.rar"];
        let stage = |names: &[&str]| {
            std::fs::create_dir_all(&parts).unwrap();
            for (index, volume) in rar4_volumes("data.bin", &content(), 3, true)
                .iter()
                .enumerate()
            {
                let index = index as u32 + 1;
                std::fs::write(parts.join(part_name(index)), volume).unwrap();
                std::fs::write(parts.join(part_name_file(index)), names[index as usize - 1])
                    .unwrap();
            }
        };
        let keep = |count| UnpackOptions {
            keep: true,
            ..options(count, None)
        };
        stage(&names);
        unpack_parts_in(&root, Some("Game/"), &parts, keep(3)).unwrap();
        for name in names {
            assert!(root.join("Game").join(name).is_file(), "{name}");
        }
        assert_eq!(
            std::fs::read(root.join("Game/data.bin")).unwrap(),
            content()
        );
        // Names that would be one file: unpacked, but not kept
        stage(&["a.rar", "A.rar", "b.rar"]);
        unpack_parts_in(&root, Some("Game/"), &parts, keep(3)).unwrap();
        assert!(!root.join("Game/b.rar").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_web_page_is_told_from_a_file() {
        use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
        let of = |value: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(CONTENT_TYPE, HeaderValue::from_static(value));
            headers
        };
        assert!(is_web_page(&of("text/html; charset=UTF-8")));
        assert!(is_web_page(&of("Text/HTML")));
        assert!(is_web_page(&of("application/xhtml+xml")));
        assert!(!is_web_page(&of("application/octet-stream")));
        assert!(!is_web_page(&of("application/x-rar-compressed")));
        assert!(!is_web_page(&HeaderMap::new()));
    }

    // SHA-256 of "a"
    const A: &str = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb";

    async fn download_into(root: &Path, checksum: &str) -> Result<Option<Checksum>, String> {
        let (_cancel_tx, mut cancel) = watch::channel(false);
        // Nothing listens there: a request fails the download
        run_file_download(
            "https://127.0.0.1:9/mod.dll".into(),
            None,
            root.to_str().unwrap().into(),
            None,
            false,
            false,
            false,
            None,
            Some(Checksum::Single(checksum.into())),
            None,
            None,
            None,
            None,
            None,
            &channel(),
            &mut cancel,
        )
        .await
    }

    #[tokio::test]
    #[ignore = "network"]
    async fn an_unchanged_file_is_not_fetched_again() {
        // Answers 304
        fetch_twice("https://raw.githubusercontent.com/tauri-apps/tauri/tauri-v2.0.0/LICENSE_MIT")
            .await;
    }

    async fn fetch_twice(url: &str) {
        use std::sync::{Arc, Mutex};
        let dir = scratch("http-unchanged");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let records = dir.join("cache");
        let file = root.join("file.bin");
        let download = || async {
            let events = Arc::new(Mutex::new(String::new()));
            let seen = events.clone();
            let channel = Channel::new(move |event| {
                if let tauri::ipc::InvokeResponseBody::Json(json) = event {
                    seen.lock().unwrap().push_str(&json);
                }
                Ok(())
            });
            let (_cancel_tx, mut cancel) = watch::channel(false);
            run_file_download(
                url.into(),
                None,
                root.to_str().unwrap().into(),
                Some("file.bin".into()),
                false,
                false,
                false,
                None,
                None,
                None,
                None,
                Some(&records),
                None,
                None,
                &channel,
                &mut cancel,
            )
            .await
            .unwrap();
            let skipped = events.lock().unwrap().contains("fileSkipped");
            skipped
        };
        assert!(!download().await);
        let content = std::fs::read(&file).unwrap();
        assert!(download().await);
        // Changed on disk: fetched in full
        std::fs::write(&file, b"patched").unwrap();
        assert!(!download().await);
        assert_eq!(std::fs::read(&file).unwrap(), content);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn an_archive_is_not_fetched_while_its_files_are_right() {
        use std::io::Write;
        let dir = scratch("http-unpacked");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("Mod/a.dll", options).unwrap();
        zip.write_all(b"a").unwrap();
        let body: &'static [u8] = zip.finish().unwrap().into_inner().leak();
        let mut hasher = Sha256::new();
        hasher.update(body);
        let hash = Checksum::Single(sha256_hex(hasher));
        // Nothing listens there: a request fails the download
        let url = "https://127.0.0.1:9/mod.zip";
        let record = unpacked::record_path(&dir.join("cache"), "id");
        let source = unpacked::Source::new(&reqwest::Url::parse(url).unwrap(), true, true);
        let placement = Placement {
            strip_root: true,
            keep: Some("mod.zip".into()),
            unpacked: Some((record.clone(), source)),
            ..placement(&root, "mod.zip", true)
        };
        receive_from(body, placement, hash.clone()).await.unwrap();
        assert!(root.join("mod.zip").is_file());

        let again = |expected: Checksum| {
            let (root, record) = (root.clone(), record.clone());
            async move {
                let (_cancel_tx, mut cancel) = watch::channel(false);
                run_file_download(
                    url.into(),
                    None,
                    root.to_str().unwrap().into(),
                    None,
                    true,
                    true,
                    true,
                    None,
                    Some(expected),
                    None,
                    None,
                    None,
                    None,
                    Some(&record),
                    &channel(),
                    &mut cancel,
                )
                .await
            }
        };
        assert_eq!(again(hash.clone()).await, Ok(Some(hash.clone())));
        // Another version, a damaged file, and the archive it keeps gone
        assert!(again(Checksum::Single(A.into())).await.is_err());
        std::fs::write(root.join("a.dll"), "b").unwrap();
        assert!(again(hash.clone()).await.is_err());
        std::fs::write(root.join("a.dll"), "a").unwrap();
        assert!(again(hash.clone()).await.is_ok());
        std::fs::remove_file(root.join("mod.zip")).unwrap();
        assert!(again(hash).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    // SHA-256 of "0123456789", what spawn_server sends in these tests
    const TEN: &str = "84d89877f0d4041efb6bf91a16f0248f2fd573e6af05c19f96bedb9f882f7882";

    fn placement(root: &Path, name: &str, extract: bool) -> Placement {
        Placement {
            root: root.to_path_buf(),
            folder: root.to_path_buf(),
            part: root.join(format!("{name}.part")),
            target: (!extract).then(|| root.join(name)),
            keep: None,
            strip_root: false,
            password: None,
            record: None,
            unfinished: None,
            unpacked: None,
        }
    }

    async fn receive_from(
        body: &'static [u8],
        placement: Placement,
        expected: Checksum,
    ) -> Result<Option<Checksum>, String> {
        let port = spawn_server(body, false).await;
        let (_cancel_tx, mut cancel) = watch::channel(false);
        receive(
            response(port).await,
            placement,
            Some(expected),
            &channel(),
            &mut cancel,
        )
        .await
    }

    #[tokio::test]
    async fn a_file_with_another_hash_fails_and_keeps_the_old_one() {
        let dir = scratch("http-mismatch");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        std::fs::write(root.join("mod.dll"), b"old").unwrap();
        let result = receive_from(
            b"0123456789",
            placement(&root, "mod.dll", false),
            Checksum::Single(A.into()),
        )
        .await;
        assert_eq!(result.unwrap_err(), CHECKSUM_MISMATCH);
        assert!(!root.join("mod.dll.part").exists());
        assert_eq!(std::fs::read(root.join("mod.dll")).unwrap(), b"old");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_file_with_its_hash_is_moved_into_place() {
        let dir = scratch("http-match");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let result = receive_from(
            b"0123456789",
            placement(&root, "mod.dll", false),
            Checksum::Single(TEN.into()),
        )
        .await;
        assert_eq!(result.unwrap(), Some(Checksum::Single(TEN.into())));
        assert_eq!(std::fs::read(root.join("mod.dll")).unwrap(), b"0123456789");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A zip archive of these files, kept for the test server
    fn zip_of(entries: &[(&str, &[u8])]) -> &'static [u8] {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, content) in entries {
            zip.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            std::io::Write::write_all(&mut zip, content).unwrap();
        }
        Box::leak(zip.finish().unwrap().into_inner().into_boxed_slice())
    }

    #[tokio::test]
    async fn an_archive_is_checked_once_unpacked() {
        let dir = scratch("http-archive");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let archive = zip_of(&[("plugins/a.dll", b"a")]);
        let files =
            |hash: &str| Checksum::Map([("plugins/a.dll".to_string(), hash.to_string())].into());

        let good = receive_from(archive, placement(&root, "mod.zip", true), files(A)).await;
        assert_eq!(good.unwrap(), Some(files(A)));
        assert_eq!(std::fs::read(root.join("plugins/a.dll")).unwrap(), b"a");

        let wrong = receive_from(archive, placement(&root, "mod.zip", true), files(TEN)).await;
        assert_eq!(wrong.unwrap_err(), CHECKSUM_MISMATCH);
        assert!(!root.join("mod.zip.part").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn an_archive_that_fails_to_unpack_stays() {
        let dir = scratch("http-unpack-fails");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let files = Checksum::Map([("plugins/a.dll".to_string(), A.to_string())].into());
        let part = root.join("mod.zip.part");
        let archive = zip_of(&[("plugins/a.dll", b"a")]);

        // Not an archive, then one cut short
        let cut = &archive[..archive.len() - 10];
        for (body, error) in [(&b"0123456789"[..], UNKNOWN_ARCHIVE), (cut, EXTRACT_FAILED)] {
            let failed = receive_from(body, placement(&root, "mod.zip", true), files.clone()).await;
            assert_eq!(failed.unwrap_err(), error);
            assert_eq!(std::fs::read(&part).unwrap(), body);
        }

        // The next try replaces it, and it goes once unpacked
        receive_from(archive, placement(&root, "mod.zip", true), files)
            .await
            .unwrap();
        assert_eq!(std::fs::read(root.join("plugins/a.dll")).unwrap(), b"a");
        assert!(!part.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn parts_that_fail_to_unpack_stay() {
        use crate::files::archive::rar::tests::{content, rar4_volumes};
        let dir = scratch("http-parts-fail");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let parts = parts_dir(&root, None, "https://example.com/game.part1.rar").unwrap();
        let volumes = rar4_volumes("data.bin", &content(), 3, true);
        for (index, volume) in volumes.iter().enumerate() {
            std::fs::write(parts.join(part_name(index as u32 + 1)), volume).unwrap();
        }
        let unpack = |count| {
            let options = UnpackOptions {
                count,
                keep: false,
                strip_root: false,
                password: None,
                expected: None,
            };
            unpack_and_clear_parts(&root, None, &parts, options)
        };
        assert_eq!(unpack(2).unwrap_err(), MISSING_PART);
        for (index, volume) in volumes.iter().enumerate() {
            let part = parts.join(part_name(index as u32 + 1));
            assert_eq!(&std::fs::read(part).unwrap(), volume);
        }
        unpack(3).unwrap();
        assert!(!parts.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_kept_archive_stays_under_its_name() {
        let dir = scratch("http-keep");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let archive = zip_of(&[("plugins/a.dll", b"a")]);
        let files = Checksum::Map([("plugins/a.dll".to_string(), A.to_string())].into());
        let keep = |name: &str| Placement {
            keep: Some(name.into()),
            ..placement(&root, name, true)
        };
        // The copy kept last time makes way for the new one
        std::fs::write(root.join("mod.zip"), b"old").unwrap();
        receive_from(archive, keep("mod.zip"), files.clone())
            .await
            .unwrap();
        assert_eq!(std::fs::read(root.join("plugins/a.dll")).unwrap(), b"a");
        assert_eq!(std::fs::read(root.join("mod.zip")).unwrap(), archive);
        assert!(!root.join("mod.zip.part").exists());

        // What the archive holds under its own name wins over the archive
        let named = zip_of(&[("plugins/a.dll", b"a"), ("same.zip", b"inside")]);
        receive_from(named, keep("same.zip"), files).await.unwrap();
        assert_eq!(std::fs::read(root.join("same.zip")).unwrap(), b"inside");
        assert!(!root.join("same.zip.part").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_file_that_matches_is_not_fetched() {
        let dir = scratch("http-skip");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        std::fs::write(root.join("mod.dll"), b"a").unwrap();
        let result = download_into(&root, &A.to_uppercase()).await;
        assert_eq!(result.unwrap(), Some(Checksum::Single(A.into())));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_file_that_differs_is_fetched() {
        let dir = scratch("http-refetch");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        std::fs::write(root.join("mod.dll"), b"b").unwrap();
        // It tried: the request is what failed
        assert_eq!(download_into(&root, A).await.unwrap_err(), CONNECTION_LOST);
        assert!(!root.join("mod.dll.part").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn name(url: &str) -> String {
        file_name_from_url(&reqwest::Url::parse(url).unwrap())
    }

    #[test]
    fn names_come_from_the_url() {
        assert_eq!(
            name("https://cdn.example/mods/Mod%20One.zip?v=2"),
            "Mod One.zip"
        );
        assert_eq!(name("https://cdn.example/"), "download");
        assert_eq!(name("https://cdn.example/a/%2e%2e"), "download");
        assert_eq!(name("https://cdn.example/a%2Fb.dll"), "b.dll");
        assert_eq!(name("https://cdn.example/a%5C..%5Cb.dll"), "b.dll");
        assert_eq!(name("https://cdn.example/odd%"), "odd%");
    }

    #[test]
    fn destination_follows_the_path() {
        let plain = |path: Option<&str>, extract| destination(path, extract, "mod.dll");
        assert_eq!(plain(None, false).unwrap(), (vec![], "mod.dll".to_string()));
        assert_eq!(
            plain(Some("BepInEx/plugins/"), false).unwrap(),
            (
                vec!["BepInEx".to_string(), "plugins".to_string()],
                "mod.dll".to_string()
            )
        );
        assert_eq!(
            plain(Some("bin\\renamed.dll"), false).unwrap(),
            (vec!["bin".to_string()], "renamed.dll".to_string())
        );
        assert_eq!(
            plain(Some("BepInEx"), true).unwrap(),
            (vec!["BepInEx".to_string()], "mod.dll".to_string())
        );
        assert!(plain(Some("../x.dll"), false).is_err());
        assert!(plain(Some("C:\\x.dll"), false).is_err());
        assert!(plain(Some("./"), false).is_ok_and(|(folder, _)| folder.is_empty()));
    }

    // Network: a release's file, downloaded under its own name and checked
    // against the hash GitHub gives for it
    #[tokio::test]
    #[ignore]
    async fn downloads_a_release_file_with_its_digest() {
        let found = crate::providers::release::resolve_release(
            None,
            None,
            "cli/cli".into(),
            None,
            None,
            None,
            vec![vec!["regex:_checksums[.]txt$".into()]],
        )
        .await
        .unwrap();
        let asset = found[0].assets[0].clone().unwrap();
        let digest = asset.digest.clone().expect("GitHub gives a digest");
        let dir = scratch("http-release");
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let checked = run_file_download(
            asset.url.clone(),
            Some(asset.name.clone()),
            dir.to_str().unwrap().into(),
            Some("tools/".into()),
            false,
            false,
            false,
            None,
            Some(Checksum::Single(digest.clone())),
            None,
            None,
            None,
            None,
            None,
            &channel(),
            &mut cancel,
        )
        .await
        .unwrap();
        assert_eq!(
            checked,
            Some(Checksum::Single(
                digest.trim_start_matches("sha256:").into()
            ))
        );
        let file = dir.join("tools").join(&asset.name);
        assert_eq!(std::fs::metadata(&file).unwrap().len(), asset.size.unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
