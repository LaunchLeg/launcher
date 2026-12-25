//! How much a download takes, asked before it starts so the download dialog
//! can show it next to the free space. Steam downloads have their manifest
//! for that (providers::steam::manifest::fetch_manifest); this covers HTTPS and torrent
//! ones.
//!
//! Best effort only: a server that gives no size, a magnet link without one
//! or anything that takes too long leaves the size unknown, and the download
//! itself goes ahead all the same. Asking never touches the torrent network.

use std::time::Duration;

use serde::Serialize;

use crate::providers::{https::remote_size, torrent::torrent_size};

const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadSize {
    /// What is transferred
    pub download: u64,
    /// What it takes on disk; with `estimated`, at least this much
    pub disk: u64,
    /// An archive is unpacked: it takes more space than it did, by an amount
    /// only unpacking tells
    pub estimated: bool,
}

/// The size of a download, from what it is as transferred. An unpacked
/// archive is counted at its own size, the least its contents take.
fn sized(bytes: u64, archive: bool) -> DownloadSize {
    DownloadSize {
        download: bytes,
        disk: bytes,
        estimated: archive,
    }
}

/// The size of a registry download: `source` is `https` or `torrent`, with
/// the rest of its fields as the download commands take them. `None` when
/// it could not be told in time, or for any other source.
#[tauri::command]
pub async fn probe_download_size(
    source: String,
    url: String,
    files: Option<Vec<String>>,
    extract: Option<bool>,
) -> Result<Option<DownloadSize>, String> {
    let extract = extract.unwrap_or(false);
    let probe = async {
        match source.as_str() {
            "https" => remote_size(&url).await.map(|bytes| sized(bytes, extract)),
            "torrent" => match torrent_size(&url, files, extract).await {
                Ok(size) => size.map(|size| sized(size.bytes, size.archives)),
                Err(error) => {
                    eprintln!("Reading the torrent's size failed: {error}");
                    None
                }
            },
            _ => None,
        }
    };
    Ok(tokio::time::timeout(PROBE_TIMEOUT, probe)
        .await
        .ok()
        .flatten())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unpacked_archive_counts_as_at_least_its_size() {
        assert_eq!(
            sized(100, true),
            DownloadSize {
                download: 100,
                disk: 100,
                estimated: true
            }
        );
        assert!(!sized(100, false).estimated);
    }
}
