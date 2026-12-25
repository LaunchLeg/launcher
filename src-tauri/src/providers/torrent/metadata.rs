//! What a torrent is before anything downloads: where its metadata comes
//! from (a magnet link or a .torrent file over https), its files checked
//! against the registry's list, and its size.

use bytes::Bytes;
use librqbit::{torrent_from_bytes, Magnet, ValidatedTorrentMetaV1Info};
use tokio::sync::watch;

use crate::{
    download::wait_cancelled,
    files::{
        confine::is_plain_name,
        filter::{build_filter, file_list},
    },
    providers::https::{http_client, send_error, status_error, CONNECTION_LOST},
};

use super::{CANCELLED, INVALID, NO_FILES_MATCHED, UNSAFE_PATH};

// A .torrent file is metadata: a few hundred KB at most for large games
pub(super) const MAX_TORRENT_FILE: usize = 16 * 1024 * 1024;

/// What a registry's `url` points at
#[derive(Debug, PartialEq)]
pub(super) enum Source {
    Magnet(String),
    TorrentFile(reqwest::Url),
}

pub(super) fn parse_source(url: &str) -> Result<Source, String> {
    let url = url.trim();
    if url
        .get(..7)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("magnet:"))
    {
        let magnet = Magnet::parse(url).map_err(|_| INVALID.to_string())?;
        // Only BitTorrent v1 torrents can be downloaded
        magnet.as_id20().ok_or(INVALID)?;
        return Ok(Source::Magnet(url.to_string()));
    }
    let parsed = reqwest::Url::parse(url).map_err(|_| INVALID.to_string())?;
    if parsed.scheme() != "https" {
        return Err(INVALID.into());
    }
    Ok(Source::TorrentFile(parsed))
}

/// Fetches a .torrent file over https, refusing one too large to be metadata
pub(super) async fn fetch_torrent_file(
    url: reqwest::Url,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Bytes, String> {
    let client = http_client()?;
    let mut response = tokio::select! {
        response = client.get(url).send() => {
            response.map_err(|error| send_error(&error).to_string())?
        }
        _ = wait_cancelled(cancel) => return Err(CANCELLED.into()),
    };
    if !response.status().is_success() {
        return Err(status_error(response.status()).into());
    }
    let mut body = Vec::new();
    loop {
        let chunk = tokio::select! {
            chunk = response.chunk() => chunk.map_err(|_| CONNECTION_LOST.to_string())?,
            _ = wait_cancelled(cancel) => return Err(CANCELLED.into()),
        };
        let Some(chunk) = chunk else { break };
        if body.len() + chunk.len() > MAX_TORRENT_FILE {
            return Err(INVALID.into());
        }
        crate::download::activity::count_received(chunk.len() as u64);
        body.extend_from_slice(&chunk);
    }
    Ok(body.into())
}

/// A file of the torrent, as the client will write it
#[derive(Debug, Clone, PartialEq)]
pub(super) struct TorrentFile {
    // From the download's folder; every one a plain name
    pub(super) segments: Vec<String>,
    pub(super) len: u64,
    pub(super) selected: bool,
}

impl TorrentFile {
    pub(super) fn path(&self) -> String {
        self.segments.join("/")
    }
}

/// The torrent's files, checked and matched against the registry's list.
/// Padding files (BEP 47) are never written, so they are left out. Fails on
/// any path that is not a plain path inside the download's folder, and when
/// a list matches nothing.
pub(super) fn plan_files<B: AsRef<[u8]>>(
    info: &ValidatedTorrentMetaV1Info<B>,
    list: Option<&[String]>,
) -> Result<Vec<Option<TorrentFile>>, String> {
    let filter = build_filter(list)?;
    let mut files = Vec::new();
    for details in info.iter_file_details() {
        if details.attrs().padding {
            files.push(None);
            continue;
        }
        let segments: Vec<String> = details
            .filename
            .iter_components()
            .map(|component| component.into_owned())
            .collect();
        if segments.is_empty() || !segments.iter().all(|segment| is_plain_name(segment)) {
            return Err(UNSAFE_PATH.into());
        }
        let mut file = TorrentFile {
            segments,
            len: details.len,
            selected: true,
        };
        file.selected = filter.matches(&file.path());
        files.push(Some(file));
    }
    if list.is_some() && !files.iter().flatten().any(|file| file.selected) {
        return Err(NO_FILES_MATCHED.into());
    }
    Ok(files)
}

/// What a torrent download takes, read from its metadata before it starts
pub(crate) struct TorrentSize {
    /// The selected files together
    pub bytes: u64,
    /// Among them a zip archive that is unpacked once it arrived: it then
    /// takes more space than it did
    pub archives: bool,
}

pub(super) fn size_of<B: AsRef<[u8]>>(
    info: &ValidatedTorrentMetaV1Info<B>,
    files: Option<Vec<String>>,
    extract: bool,
) -> Result<TorrentSize, String> {
    let list = file_list(files);
    let planned = plan_files(info, list.as_deref())?;
    let selected = planned.iter().flatten().filter(|file| file.selected);
    let mut size = TorrentSize {
        bytes: 0,
        archives: false,
    };
    for file in selected {
        size.bytes += file.len;
        size.archives |= extract && file.path().to_ascii_lowercase().ends_with(".zip");
    }
    Ok(size)
}

/// The size a magnet link gives itself (`xl`, in bytes): all of the torrent,
/// so it says nothing about a list of some of its files.
fn magnet_size(magnet: &str, files: Option<Vec<String>>, extract: bool) -> Option<TorrentSize> {
    if file_list(files).is_some() {
        return None;
    }
    let bytes = reqwest::Url::parse(magnet)
        .ok()?
        .query_pairs()
        .find(|(key, _)| key.eq_ignore_ascii_case("xl"))
        .and_then(|(_, value)| value.parse().ok())
        .filter(|bytes| *bytes > 0)?;
    Some(TorrentSize {
        bytes,
        archives: extract,
    })
}

/// Reads a torrent's size without the torrent network, which the user may
/// not want or be allowed to use: a .torrent file is fetched over https, and
/// a magnet link may say its size. `None` when it doesn't: only peers could
/// tell, and they are asked once the download starts.
pub(crate) async fn torrent_size(
    url: &str,
    files: Option<Vec<String>>,
    extract: bool,
) -> Result<Option<TorrentSize>, String> {
    match parse_source(url)? {
        Source::TorrentFile(url) => {
            // Nothing cancels it: the caller's time limit drops it instead
            let (_keep, mut cancel) = watch::channel(false);
            let bytes = fetch_torrent_file(url, &mut cancel).await?;
            let torrent = torrent_from_bytes(&bytes).map_err(|_| INVALID.to_string())?;
            let info = torrent
                .info
                .data
                .validate()
                .map_err(|_| INVALID.to_string())?;
            size_of(&info, files, extract).map(Some)
        }
        Source::Magnet(magnet) => Ok(magnet_size(&magnet, files, extract)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use crate::providers::torrent::testing::*;
    use librqbit::{create_torrent, spawn_utils::BlockingSpawner, CreateTorrentOptions};

    #[test]
    fn sources_are_magnets_or_https_torrent_files() {
        let magnet = "magnet:?xt=urn:btih:c9e15763f722f23e98a29decdfae341b98d53056&dn=Game";
        assert_eq!(
            parse_source(magnet).unwrap(),
            Source::Magnet(magnet.to_string())
        );
        assert!(matches!(
            parse_source("https://example.com/game.torrent").unwrap(),
            Source::TorrentFile(_)
        ));
        assert_eq!(
            parse_source("http://example.com/game.torrent").unwrap_err(),
            INVALID
        );
        assert_eq!(parse_source("magnet:?dn=nothing").unwrap_err(), INVALID);
        assert_eq!(parse_source("C:\\game.torrent").unwrap_err(), INVALID);
    }

    #[tokio::test]
    async fn a_magnets_size_is_the_one_it_gives() {
        let magnet = "magnet:?xt=urn:btih:c9e15763f722f23e98a29decdfae341b98d53056";
        let sized = format!("{magnet}&xl=1234");
        let size = torrent_size(&sized, None, true).await.unwrap().unwrap();
        assert_eq!((size.bytes, size.archives), (1234, true));
        // It gives none, or that of more than is downloaded
        for (url, files) in [
            (magnet.to_string(), None),
            (format!("{magnet}&xl=0"), None),
            (format!("{magnet}&xl=big"), None),
            (sized, Some(vec!["game.exe".to_string()])),
        ] {
            assert!(torrent_size(&url, files, false).await.unwrap().is_none());
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrents_size_is_its_selected_files() {
        let dir = scratch("torrent-size");
        let content = write_content(&dir);
        std::fs::write(content.join("data.zip"), b"zip").unwrap();
        let bytes = create_torrent(
            &content,
            CreateTorrentOptions {
                name: Some("Game"),
                trackers: vec![],
                piece_length: Some(64 * 1024),
            },
            &BlockingSpawner::new(1),
        )
        .await
        .unwrap()
        .as_bytes()
        .unwrap();
        let info = torrent_from_bytes(&bytes)
            .unwrap()
            .info
            .data
            .validate()
            .unwrap();

        let all = size_of(&info, None, false).unwrap();
        assert_eq!(all.bytes, 4 * 1024 * 1024 + 3 + 6 + 3);
        assert!(!all.archives);
        // Unpacked, a zip among the files makes it an estimate
        assert!(size_of(&info, None, true).unwrap().archives);
        let exe = size_of(&info, Some(vec!["game.exe".into()]), true).unwrap();
        assert_eq!(exe.bytes, 3);
        assert!(!exe.archives);
    }

    #[test]
    fn unsafe_names_in_a_torrent_fail_it() {
        for bad in ["C:", "con:x", "..", ". .", " lead"] {
            assert!(!is_plain_name(bad), "{bad} passed");
        }
    }
}
