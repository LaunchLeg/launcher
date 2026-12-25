use std::{path::PathBuf, sync::Arc};

use steamroom::depot::{manifest::ManifestFile, DepotId};
use steamroom_client::download::{DownloadError, FileFilter};

use crate::download::settings::{SteamLimits, Transfer};
use crate::download::{wait_cancelled, DownloadCancels, DownloadState};
use crate::files::{confine, disk};
use crate::providers::https::{status_error, CONNECTION_LOST};
use crate::{
    files::filter::{file_list, selected_files},
    providers::steam::{fetcher::TimeoutChunkFetcher, pool::ServerPool},
};

use super::{
    depot::{forget_depot, open_depot, Source},
    parts::split_files,
    progress::{forward_data, Checks},
};

// The command's arguments are what the frontend sends; a struct would
// change that shape for nothing
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn download_game(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadCancels>,
    settings: tauri::State<'_, Transfer>,
    download_id: String,
    // Without one, Steam is used anonymously (a download marked anonymous)
    account_name: Option<String>,
    app_id: u32,
    depot_id: u32,
    branch: Option<String>,
    manifest_id: String,
    files: Option<Vec<String>>,
    dir: String,
    // Folder inside `dir` to install into, from the registry
    path: Option<String>,
    channel: tauri::ipc::Channel<DownloadState>,
) -> Result<(), String> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    let (run, mut cancel) = state.register(&download_id);
    let limits = settings.get().steam_speed.limits();

    // Everything, from logging in to the last chunk, stops when cancelled.
    // Chunk tasks steamroom already spawned finish on their own.
    let cancelled = tokio::select! {
        _ = run_download(account_name, app_id, depot_id, branch, manifest_id, files, dir, path, limits, channel.clone()) => false,
        _ = wait_cancelled(&mut cancel) => true,
    };

    state.release(&download_id, run);
    if cancelled {
        let _ = channel.send(DownloadState::DownloadCancelled);
    }
    Ok(())
}

const FAILED: &str = "errors.download.failed";

/// What a failed job fails with. Only Steam's servers not answering, or
/// being busy, passes on its own; a full disk or a damaged file does not.
fn job_error(error: &DownloadError) -> &'static str {
    if disk::is_full(error) {
        return disk::NO_SPACE;
    }
    let DownloadError::Fetch { source } = error else {
        return FAILED;
    };
    match source.downcast_ref::<steamroom::Error>() {
        Some(steamroom::Error::Http(_)) => CONNECTION_LOST,
        Some(steamroom::Error::CdnStatus { status, .. }) => status_error(*status),
        _ => FAILED,
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn run_download(
    account_name: Option<String>,
    app_id: u32,
    depot_id: u32,
    branch: Option<String>,
    manifest_id: String,
    // Only these files of the depot, see files::filter
    files: Option<Vec<String>>,
    dir: String,
    path: Option<String>,
    // How many parts, chunks and servers at once (the Steam speed setting)
    limits: SteamLimits,
    channel: tauri::ipc::Channel<DownloadState>,
) {
    let list = file_list(files);
    // Parse destination dir. A folder the registry names has to stay inside it.
    let path = match path.as_deref().map(str::trim).filter(|sub| !sub.is_empty()) {
        None => {
            let path = PathBuf::from(dir);
            if std::fs::create_dir_all(&path).is_err() {
                let _ = channel.send(DownloadState::DownloadFailed {
                    error: confine::CREATE_DIR_FAILED.into(),
                });
                return;
            }
            path
        }
        Some(sub) => {
            let inside = confine::relative_segments(sub).and_then(|segments| {
                let root = confine::instance_root(&dir)?;
                confine::confined_dir(&root, &root, &segments)
            });
            match inside {
                Ok(path) => confine::display_path(path),
                Err(error) => {
                    let _ = channel.send(DownloadState::DownloadFailed { error });
                    return;
                }
            }
        }
    };

    let source = Source {
        account: account_name,
        app_id,
        depot_id,
        branch,
        manifest_id,
    };
    let depot = match open_depot(&source).await {
        Ok(depot) => depot,
        Err(error) => {
            let _ = channel.send(DownloadState::DownloadFailed { error });
            return;
        }
    };

    // Only some files when the download lists them
    let selected = match selected_files(&depot.manifest.files, list.as_deref()) {
        Ok(selected) => selected,
        Err(error) => {
            let _ = channel.send(DownloadState::DownloadFailed { error });
            return;
        }
    };
    let files: Vec<ManifestFile> = depot
        .manifest
        .files
        .iter()
        .filter(|file| selected.as_ref().is_none_or(|s| s.contains(&file.filename)))
        .cloned()
        .collect();
    // The Steam library writes them itself: a mod's are recorded as the mod's
    {
        let folder = path.clone();
        let names: Vec<String> = files.iter().map(|file| file.filename.clone()).collect();
        let _ = tokio::task::spawn_blocking(move || {
            crate::mods::files::note_all(&folder, names.iter().map(String::as_str));
        })
        .await;
    }
    let _ = channel.send(DownloadState::DownloadStarted {
        total_bytes: files.iter().map(|file| file.size).sum(),
        total_files: files.len() as u64,
    });

    // Not steamroom's own fetcher: that one waits forever on a stalled server.
    // One for every job, so they share the servers and the limit on chunks
    // at once.
    let pool = ServerPool::new(depot.servers.clone(), limits.servers);
    let fetcher = match TimeoutChunkFetcher::new(pool, None, limits.in_flight) {
        Ok(fetcher) => Arc::new(fetcher),
        Err(_) => {
            let _ = channel.send(DownloadState::DownloadFailed {
                error: "errors.cdn.http_client_error".into(),
            });
            return;
        }
    };

    // The parts download side by side, each a job over a manifest of its own
    // files. Dropping this future (a cancel) drops the set, which stops them.
    let mut bare_manifest = depot.manifest.clone();
    bare_manifest.files = Vec::new();
    let mut jobs = tokio::task::JoinSet::new();
    let mut forwarders = Vec::new();
    for part in split_files(files, limits.jobs) {
        let (event_tx, event_rx) = tokio::sync::mpsc::unbounded_channel();
        let checks = Checks::new(&part, &path);
        let job = match steamroom_client::download::DepotJob::builder()
            .depot_id(DepotId(depot_id))
            .depot_key(depot.key.clone())
            .install_dir(path.clone())
            .event_sender(event_tx)
            .verify(true)
            .file_filter(FileFilter::None)
            // The fetcher holds the real limit, over every job; this one only
            // lets a job that is left on its own use all of it
            .max_downloads(limits.in_flight)
            .build()
        {
            Ok(job) => job,
            Err(_) => {
                let _ = channel.send(DownloadState::DownloadFailed {
                    error: "errors.download.build_job_failed".into(),
                });
                return;
            }
        };
        forwarders.push(forward_data(event_rx, channel.clone(), checks));
        let mut part_manifest = bare_manifest.clone();
        part_manifest.files = part;
        let fetcher = fetcher.clone();
        jobs.spawn(async move {
            // The job, and with it its event sender, ends with the task
            job.download(&part_manifest, fetcher)
                .await
                .map_err(|report| (job_error(report.current_context()), format!("{report:?}")))
        });
    }

    let mut stats = steamroom_client::download::DownloadStats::default();
    // The error of the first job that failed; the others stop with it
    let mut failed: Option<&str> = None;
    while let Some(result) = jobs.join_next().await {
        match result {
            Ok(Ok(part)) => {
                stats.bytes_downloaded += part.bytes_downloaded;
                stats.files_completed += part.files_completed;
                stats.files_skipped += part.files_skipped;
                stats.files_removed += part.files_removed;
            }
            // Cancelled by the abort below, after the first failure
            Err(err) if err.is_cancelled() => {}
            Ok(Err((error, cause))) => {
                eprintln!("[download] depot {depot_id} failed: {cause}");
                failed.get_or_insert(error);
                jobs.abort_all();
            }
            Err(err) => {
                eprintln!("[download] depot {depot_id} failed: {err}");
                failed.get_or_insert(FAILED);
                jobs.abort_all();
            }
        }
    }
    // Every event goes out before the download ends either way: the
    // forwarders stop once their jobs, which hold the senders, are gone
    for forwarder in forwarders {
        let _ = forwarder.await;
    }
    if let Some(error) = failed {
        forget_depot(&source);
        let _ = channel.send(DownloadState::DownloadFailed {
            error: error.into(),
        });
        return;
    }

    let _ = channel.send(DownloadState::DownloadCompleted {
        bytes_downloaded: stats.bytes_downloaded,
        files_completed: stats.files_completed,
        files_skipped: stats.files_skipped,
        files_removed: stats.files_removed,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_servers_not_answering_reads_as_a_lost_connection() {
        let status = |status| DownloadError::Fetch {
            source: Box::new(steamroom::Error::CdnStatus {
                status,
                retry_after: None,
            }),
        };
        use reqwest::StatusCode;
        assert_eq!(
            job_error(&status(StatusCode::BAD_GATEWAY)),
            "errors.download.server_busy"
        );
        assert_eq!(
            job_error(&status(StatusCode::NOT_FOUND)),
            "errors.download.http_failed"
        );
        let full = std::io::Error::from(std::io::ErrorKind::StorageFull);
        assert_eq!(job_error(&DownloadError::Io(full)), disk::NO_SPACE);
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert_eq!(job_error(&DownloadError::Io(denied)), FAILED);
    }
}
