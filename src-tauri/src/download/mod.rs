//! What every download has in common, whatever its source: the progress
//! events it sends the page, and the switch that cancels it.

use serde::Serialize;

pub mod activity;
pub mod checksum;
pub mod settings;
pub mod size;
pub mod work;

/// A download's progress, sent to the page over its channel
#[derive(Clone, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "event",
    content = "data"
)]
pub enum DownloadState {
    DownloadStarted {
        total_bytes: u64,
        total_files: u64,
    },
    FileStarted {
        filename: String,
    },
    // A file is read through to check it: one on disk before it is skipped
    // or downloaded again, or one just written
    FileChecking {
        filename: String,
    },
    FileCompleted {
        filename: String,
    },
    FileSkipped {
        filename: String,
        bytes: u64,
    },
    DownloadCompleted {
        bytes_downloaded: u64,
        files_completed: u64,
        files_skipped: u64,
        files_removed: u64,
    },
    DownloadFailed {
        error: String,
    },
    // Stopped by `cancel_download`; the frontend does not report it as a failure
    DownloadCancelled,
    // An HTTPS download finished and its archive is being unpacked
    DownloadUnpacking,
    // How far unpacking, checking or patching files is (see `work`), in
    // bytes; a total of 0 is not known
    WorkProgress {
        phase: work::Phase,
        file: String,
        done: u64,
        total: u64,
    },
    ChunkCompleted {
        bytes: u64,
    },
    // A torrent's peers, sent when they change: connected now, the seeders
    // among them, and every address found so far (trackers, DHT, peer
    // exchange)
    TorrentPeers {
        connected: u32,
        seeders: u32,
        found: u32,
    },
}

/// Cancel switches of the downloads in progress, by the id the frontend gives
/// them. Each run has its own generation, so a run that ends never removes the
/// switch of a newer run with the same id.
#[derive(Default)]
pub struct DownloadCancels(
    pub std::sync::Mutex<std::collections::HashMap<String, (u64, tokio::sync::watch::Sender<bool>)>>,
);

static DOWNLOAD_RUN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

impl DownloadCancels {
    /// A cancel switch for a download that is starting, and the run it belongs to
    pub fn register(&self, download_id: &str) -> (u64, tokio::sync::watch::Receiver<bool>) {
        let run = DOWNLOAD_RUN.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);
        if let Ok(mut cancels) = self.0.lock() {
            cancels.insert(download_id.to_string(), (run, cancel_tx));
        }
        (run, cancel_rx)
    }

    /// Drops the switch of a run that ended, unless a newer run took the id
    pub fn release(&self, download_id: &str, run: u64) {
        if let Ok(mut cancels) = self.0.lock() {
            if cancels
                .get(download_id)
                .is_some_and(|(owner, _)| *owner == run)
            {
                cancels.remove(download_id);
            }
        }
    }
}

/// Settles once the download is cancelled. A switch that is gone is not a
/// cancel: then it never settles and the download runs to its end.
pub async fn wait_cancelled(cancel: &mut tokio::sync::watch::Receiver<bool>) {
    if cancel.wait_for(|cancelled| *cancelled).await.is_err() {
        std::future::pending::<()>().await;
    }
}

/// Stops a download, by the id it was started with: any download command
/// that registers with `DownloadCancels`. Does nothing when it already ended.
#[tauri::command]
pub fn cancel_download(state: tauri::State<'_, DownloadCancels>, download_id: String) {
    if let Ok(cancels) = state.0.lock() {
        if let Some((_, cancel)) = cancels.get(&download_id) {
            let _ = cancel.send(true);
        }
    }
}
