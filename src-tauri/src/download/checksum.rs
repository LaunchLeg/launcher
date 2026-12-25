//! SHA-256 checksums a registry gives for its downloads.
//!
//! A checksum is one hash or a map of paths (from the instance folder) to
//! hashes. Which part of it a download checks is decided here only (see
//! `scoped` and `scoped_for`), so the frontend asks `scoped_checksums`
//! instead of repeating the rules. For an HTTPS download:
//!   - one hash: the downloaded file, or with `extract` the archive itself
//!   - a map, without `extract`: the entry for the file's own destination
//!   - a map, with `extract`: every entry inside the folder it unpacks into
//!
//! A Steam or torrent download brings many files into a folder, so it is
//! checked like an extracted archive: every map entry inside that folder. A
//! single hash names no file for it and is ignored.

use std::{
    collections::BTreeMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;

use crate::{
    download::{
        work::{self, Phase},
        DownloadState,
    },
    files::confine::{instance_root, relative_segments},
    providers::https::{destination, download_name, http_client},
};

pub const CHECKSUM_MISMATCH: &str = "errors.download.checksum_mismatch";
const FETCH_FAILED: &str = "errors.download.checksum_fetch_failed";
const CHECK_FAILED: &str = "errors.download.failed";

// A checksum file is a few lines of text; anything bigger is not one
const MAX_BODY: usize = 1024 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// One hash, or hashes by path from the instance folder
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Checksum {
    Single(String),
    Map(BTreeMap<String, String>),
}

/// A SHA-256 hash as 64 lower-case hex digits. Takes an optional `sha256:`
/// prefix and any case.
pub fn normalize(hash: &str) -> Option<String> {
    let hash = hash.trim();
    let hash = hash
        .get(..7)
        .filter(|prefix| prefix.eq_ignore_ascii_case("sha256:"))
        .map_or(hash, |_| &hash[7..]);
    (hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| hash.to_ascii_lowercase())
}

/// A path from the instance folder as `a/b/c`, or `None` when it is not one
fn normalize_path(path: &str) -> Option<String> {
    let segments = relative_segments(path).ok()?;
    (!segments.is_empty()).then(|| segments.join("/"))
}

pub fn sha256_hex(hasher: Sha256) -> String {
    format!("{:x}", hasher.finalize())
}

/// The file's hash, `None` when it cannot be read
pub fn sha256_file(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        work::add(read as u64);
    }
    Some(sha256_hex(hasher))
}

/// The part of `checksum` one download checks, with hashes normalized and map
/// paths written as `a/b/c`. `None` when nothing in it is for this download.
/// `name` is the file's name when it is not the URL's (see `download_name`).
pub fn scoped(
    checksum: &Checksum,
    url: &str,
    name: Option<&str>,
    path: Option<&str>,
    extract: bool,
) -> Option<Checksum> {
    let map = match checksum {
        Checksum::Single(hash) => return normalize(hash).map(Checksum::Single),
        Checksum::Map(map) => map,
    };
    let entries = map
        .iter()
        .filter_map(|(path, hash)| Some((normalize_path(path)?, normalize(hash)?)));

    if !extract {
        let url = reqwest::Url::parse(url).ok()?;
        let (folder, name) = destination(path, false, &download_name(&url, name)).ok()?;
        let own = [folder.join("/"), name]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("/")
            .to_lowercase();
        return entries
            .into_iter()
            .find(|(path, _)| path.to_lowercase() == own)
            .map(|(_, hash)| Checksum::Single(hash));
    }

    // The folder it unpacks into, from the instance folder
    let folder = relative_segments(path.unwrap_or(""))
        .ok()?
        .join("/")
        .to_lowercase();
    let inside: BTreeMap<String, String> = entries
        .filter(|(path, _)| {
            folder.is_empty() || path.to_lowercase().starts_with(&format!("{folder}/"))
        })
        .collect();
    (!inside.is_empty()).then_some(Checksum::Map(inside))
}

/// The file a map entry names, when it is a file inside `root` (canonical)
fn file_inside(root: &Path, path: &str) -> Option<PathBuf> {
    let segments = relative_segments(path).ok()?;
    let file = segments
        .iter()
        .fold(root.to_path_buf(), |dir, segment| dir.join(segment));
    let resolved = std::fs::canonicalize(file).ok()?;
    (resolved.starts_with(root) && resolved.is_file()).then_some(resolved)
}

/// Whether every file of the map is in `root` with its hash. Resolves with
/// their total size when they are.
pub fn files_match(root: &Path, files: &BTreeMap<String, String>) -> Option<u64> {
    // All of them there first: one that is missing is told without hashing
    let mut size = 0;
    let mut found = Vec::with_capacity(files.len());
    for (path, hash) in files {
        let file = file_inside(root, path)?;
        size += std::fs::metadata(&file).map(|meta| meta.len()).unwrap_or(0);
        found.push((path, file, hash));
    }
    work::begin(Phase::Checking, size);
    for (path, file, hash) in found {
        work::file(path);
        if sha256_file(&file).as_deref() != Some(hash.as_str()) {
            return None;
        }
    }
    // Right as they are: a mod's download that finds them has them too
    crate::mods::files::note_all(root, files.keys().map(String::as_str));
    Some(size)
}

/// Whether `file` is there with this hash. Resolves with its size when it is.
pub fn file_matches(file: &Path, hash: &str) -> Option<u64> {
    let meta = std::fs::symlink_metadata(file).ok()?;
    if !meta.is_file() {
        return None;
    }
    work::begin(Phase::Checking, meta.len());
    if sha256_file(file).as_deref() != Some(hash) {
        return None;
    }
    Some(meta.len())
}

/// A download, as `scoped_checksums` gets it
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeRequest {
    /// steam, https or torrent; https when not given. A release download is
    /// asked about as the https one it becomes.
    source: Option<String>,
    url: Option<String>,
    /// The file's name, when it is not the URL's
    name: Option<String>,
    path: Option<String>,
    extract: Option<bool>,
    checksum: Checksum,
}

/// `scoped` for a download of any source
fn scoped_for(download: &ScopeRequest) -> Option<Checksum> {
    match download.source.as_deref().unwrap_or("https") {
        "https" => scoped(
            &download.checksum,
            download.url.as_deref().unwrap_or(""),
            download.name.as_deref(),
            download.path.as_deref(),
            download.extract.unwrap_or(false),
        ),
        // Many files into a folder: the entries inside it
        _ => match &download.checksum {
            Checksum::Single(_) => None,
            map => scoped(map, "", None, download.path.as_deref(), true),
        },
    }
}

/// What each download would check, see `scoped`. The frontend compares these
/// with what it recorded for the instance.
#[tauri::command]
pub fn scoped_checksums(downloads: Vec<ScopeRequest>) -> Vec<Option<Checksum>> {
    downloads.iter().map(scoped_for).collect()
}

/// Whether every file of `files` (a map `scoped_checksums` gave) is in the
/// instance folder with its hash: their total size when they are. How Steam
/// and torrent downloads are checked, before and after downloading.
#[tauri::command]
pub async fn check_files(
    dir: String,
    files: BTreeMap<String, String>,
    channel: Channel<DownloadState>,
) -> Result<Option<u64>, String> {
    let root = instance_root(&dir)?;
    tokio::task::spawn_blocking(move || work::reported(channel, || files_match(&root, &files)))
        .await
        .map_err(|_| CHECK_FAILED.to_string())
}

async fn fetch_body(url: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(url).map_err(|_| FETCH_FAILED.to_string())?;
    if url.scheme() != "https" {
        return Err(FETCH_FAILED.into());
    }
    let client = http_client()?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|_| FETCH_FAILED.to_string())?;
    if !response.status().is_success() {
        return Err(FETCH_FAILED.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| FETCH_FAILED.to_string())?
    {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_BODY {
            return Err(FETCH_FAILED.into());
        }
    }
    String::from_utf8(body).map_err(|_| FETCH_FAILED.to_string())
}

/// The text a registry's checksum URL serves, parsed by the frontend. Goes
/// through here because the frontend may only fetch from its own servers.
#[tauri::command]
pub async fn fetch_checksums(url: String) -> Result<String, String> {
    tokio::time::timeout(FETCH_TIMEOUT, fetch_body(&url))
        .await
        .map_err(|_| FETCH_FAILED.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::{instance_root, tests::scratch};

    const A: &str = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb";
    const B: &str = "3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d";

    fn map(entries: &[(&str, &str)]) -> Checksum {
        Checksum::Map(
            entries
                .iter()
                .map(|(path, hash)| (path.to_string(), hash.to_string()))
                .collect(),
        )
    }

    #[test]
    fn hashes_are_normalized() {
        assert_eq!(
            normalize(&format!("SHA256:{}", A.to_uppercase())).as_deref(),
            Some(A)
        );
        assert_eq!(normalize(&format!("  {A} ")).as_deref(), Some(A));
        assert_eq!(normalize("md5:abc"), None);
        assert_eq!(normalize(&A[1..]), None);
        assert_eq!(normalize(&format!("{}g", &A[1..])), None);
    }

    #[test]
    fn a_single_hash_is_for_the_file() {
        let url = "https://cdn.example/mod.dll";
        assert_eq!(
            scoped(&Checksum::Single(A.to_uppercase()), url, None, None, false),
            Some(Checksum::Single(A.into()))
        );
        assert_eq!(
            scoped(&Checksum::Single("nope".into()), url, None, None, false),
            None
        );
    }

    #[test]
    fn a_map_gives_a_file_its_own_entry() {
        let shared = map(&[
            ("csgo.exe", A),
            ("BepInEx\\plugins\\Mod.dll", B),
            ("bad", "x"),
        ]);
        let url = "https://cdn.example/files/mod.dll";
        assert_eq!(
            scoped(&shared, "https://cdn.example/csgo.exe", None, None, false),
            Some(Checksum::Single(A.into()))
        );
        assert_eq!(
            scoped(&shared, url, None, Some("bepinex/plugins/"), false),
            Some(Checksum::Single(B.into()))
        );
        assert_eq!(
            scoped(
                &shared,
                "https://cdn.example/x.zip",
                None,
                Some("BepInEx/plugins/mod.dll"),
                false
            ),
            Some(Checksum::Single(B.into()))
        );
        assert_eq!(scoped(&shared, url, None, None, false), None);
        // A release names its file: that name counts, not the URL's
        assert_eq!(
            scoped(
                &shared,
                "https://forge.example/attachments/0f1e",
                Some("mod.dll"),
                Some("bepinex/plugins/"),
                false
            ),
            Some(Checksum::Single(B.into()))
        );
        assert_eq!(
            scoped(&shared, "https://cdn.example/bad", None, None, false),
            None
        );
    }

    #[test]
    fn an_archive_takes_the_entries_in_its_folder() {
        let shared = map(&[
            ("csgo.exe", A),
            ("BepInEx/plugins/Mod.dll", B),
            ("../out", A),
        ]);
        let url = "https://cdn.example/mod.zip";
        assert_eq!(
            scoped(&shared, url, None, Some("bepinex"), true),
            Some(map(&[("BepInEx/plugins/Mod.dll", B)]))
        );
        assert_eq!(
            scoped(&shared, url, None, None, true),
            Some(map(&[("BepInEx/plugins/Mod.dll", B), ("csgo.exe", A)]))
        );
        assert_eq!(scoped(&shared, url, None, Some("Other"), true), None);
    }

    #[test]
    fn files_are_checked_inside_the_instance() {
        let dir = scratch("checksum-files");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::fs::write(root.join("bin/a.txt"), b"a").unwrap();
        let good: BTreeMap<_, _> = [("bin/a.txt".to_string(), A.to_string())].into();
        let wrong: BTreeMap<_, _> = [("bin/a.txt".to_string(), B.to_string())].into();
        let missing: BTreeMap<_, _> = [("bin/b.txt".to_string(), A.to_string())].into();
        let (size, sent) = work::tests::reports(|| files_match(&root, &good));
        assert_eq!(size, Some(1));
        let (phase, _, done, total) = sent.last().unwrap();
        assert_eq!((phase.as_str(), *done, *total), ("checking", 1, 1));
        assert_eq!(files_match(&root, &wrong), None);
        assert_eq!(files_match(&root, &missing), None);
        assert_eq!(file_matches(&root.join("bin/a.txt"), A), Some(1));
        assert_eq!(file_matches(&root.join("bin/a.txt"), B), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn steam_and_torrent_downloads_check_the_entries_in_their_folder() {
        let shared = map(&[("game/a.txt", A), ("other/b.txt", B)]);
        let request = |source: &str, path: Option<&str>, checksum: Checksum| ScopeRequest {
            source: Some(source.into()),
            url: None,
            name: None,
            path: path.map(str::to_string),
            extract: None,
            checksum,
        };
        assert_eq!(
            scoped_for(&request("steam", Some("game"), shared.clone())),
            Some(map(&[("game/a.txt", A)]))
        );
        // No folder: the whole instance folder, so every entry
        assert_eq!(
            scoped_for(&request("torrent", None, shared.clone())),
            Some(shared.clone())
        );
        assert_eq!(scoped_for(&request("steam", Some("none"), shared)), None);
        assert_eq!(
            scoped_for(&request("torrent", None, Checksum::Single(A.into()))),
            None
        );
        // Without a source it is an HTTPS download, as before
        let https = ScopeRequest {
            source: None,
            url: Some("https://cdn.example/a.txt".into()),
            name: None,
            path: Some("game/".into()),
            extract: None,
            checksum: map(&[("game/a.txt", A)]),
        };
        assert_eq!(scoped_for(&https), Some(Checksum::Single(A.into())));
    }
}
