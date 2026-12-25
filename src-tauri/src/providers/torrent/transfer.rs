//! A running torrent download: the folders its files need, following its
//! progress until every selected byte is in, and unpacking its archives.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    time::Duration,
};

use librqbit::TorrentStatsState;
use tauri::ipc::Channel;
use tokio::sync::watch;

use crate::{
    download::{
        wait_cancelled,
        work::{self, Phase},
        DownloadState,
    },
    files::{
        archive::{archive_sets, extract_split_archive_into, EXTRACT_FAILED},
        confine::{confined_dir, prepare_file},
    },
};

use super::{metadata::TorrentFile, CANCELLED, TORRENT_FAILED, UNSAFE_PATH};

// How often progress is read from the client
pub(super) const POLL_EVERY: Duration = Duration::from_millis(250);

/// Creates the folders of every file the client will open (it opens all of
/// them, also the ones left out of the download) through files::confine,
/// and removes links where files go. Returns the files left out that did not
/// exist yet: the client creates them, so they are removed afterwards.
pub(super) fn prepare_files(
    root: &Path,
    folder: &Path,
    files: &[Option<TorrentFile>],
) -> Result<Vec<PathBuf>, String> {
    let mut created = Vec::new();
    for file in files.iter().flatten() {
        let (name, parents) = file.segments.split_last().ok_or(UNSAFE_PATH)?;
        let dir = confined_dir(root, folder, parents)?;
        let path = prepare_file(&dir, name)?;
        if !file.selected {
            crate::mods::files::forget_note(&path);
            if !path.exists() {
                created.push(path);
            }
        }
    }
    Ok(created)
}

/// Removes what the client created for files left out of the download. Not
/// always empty: a piece shared with a selected file is written whole, so a
/// left-out file can hold the start or end of its content.
pub(super) fn remove_placeholders(created: &[PathBuf]) {
    for path in created {
        if std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// The file being downloaded, from how much of each file there was at the
/// last look (`before`) and now, both indexed like `files`. The one shown
/// stays while it still grows, so the name does not flicker between files
/// that arrive together; otherwise it is the selected file that grew the
/// most, preferring one not finished yet. Nothing grew: the one shown stays.
pub(super) fn working_file(
    files: &[Option<TorrentFile>],
    before: &[u64],
    now: &[u64],
    current: Option<usize>,
) -> Option<usize> {
    if before.len() != files.len() || now.len() != files.len() {
        return current;
    }
    let grew = |index: usize| now[index].saturating_sub(before[index]);
    let selected = |index: usize| files[index].as_ref().filter(|file| file.selected);
    if let Some(index) = current {
        if selected(index).is_some_and(|file| now[index] < file.len) && grew(index) > 0 {
            return current;
        }
    }
    // A file still missing bytes comes before one that just finished
    (0..files.len())
        .filter(|&index| grew(index) > 0)
        .filter_map(|index| Some((index, selected(index)?)))
        .max_by_key(|(index, file)| (now[*index] < file.len, grew(*index)))
        .map(|(index, _)| index)
        .or(current)
}

/// Follows a running torrent until it has every selected byte, reporting
/// progress and the file being downloaded. What was on disk already is
/// reported once as skipped, so the speed only counts what really arrives.
/// Resolves with the bytes fetched.
pub(super) async fn follow(
    handle: &librqbit::ManagedTorrent,
    files: &[Option<TorrentFile>],
    name: &str,
    channel: &Channel<DownloadState>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<u64, String> {
    let total_files = files.iter().flatten().filter(|file| file.selected).count() as u64;
    let mut reported: Option<(u64, u64)> = None;
    let mut checked: Option<u64> = None;
    let mut peers_reported: Option<(u32, u32, u32)> = None;
    // How much of each file there was at the last look, and the one shown
    let mut file_bytes: Vec<u64> = Vec::new();
    let mut shown: Option<usize> = None;
    loop {
        let stats = handle.stats();
        if let Some(error) = &stats.error {
            eprintln!("Torrent download failed: {error}");
            return Err(TORRENT_FAILED.into());
        }
        if let Some(live) = &stats.live {
            let peers = &live.snapshot.peer_stats;
            let now = (peers.live, peers.live_seeders, peers.seen);
            if peers_reported != Some(now) {
                let _ = channel.send(DownloadState::TorrentPeers {
                    connected: now.0,
                    seeders: now.1,
                    found: now.2,
                });
                peers_reported = Some(now);
            }
        }
        match stats.state {
            TorrentStatsState::Error => return Err(TORRENT_FAILED.into()),
            // Still checking the files on disk
            TorrentStatsState::Initializing { .. } => {
                if checked != Some(stats.progress_bytes) {
                    let _ = channel.send(DownloadState::WorkProgress {
                        phase: Phase::Checking,
                        file: String::new(),
                        done: stats.progress_bytes.min(stats.total_bytes),
                        total: stats.total_bytes,
                    });
                    checked = Some(stats.progress_bytes);
                }
            }
            TorrentStatsState::Live | TorrentStatsState::Paused => match reported {
                None => {
                    let _ = channel.send(DownloadState::DownloadStarted {
                        total_bytes: stats.total_bytes,
                        total_files,
                    });
                    let _ = channel.send(DownloadState::FileSkipped {
                        filename: name.to_string(),
                        bytes: stats.progress_bytes,
                    });
                    reported = Some((stats.progress_bytes, stats.progress_bytes));
                }
                Some((first, last)) => {
                    if stats.progress_bytes > last {
                        let _ = channel.send(DownloadState::ChunkCompleted {
                            bytes: stats.progress_bytes - last,
                        });
                        reported = Some((first, stats.progress_bytes));
                    }
                    let working = working_file(files, &file_bytes, &stats.file_progress, shown);
                    if let Some(index) = working.filter(|index| shown != Some(*index)) {
                        if let Some(file) = &files[index] {
                            let _ = channel.send(DownloadState::FileStarted {
                                filename: file.path(),
                            });
                        }
                    }
                    shown = working;
                }
            },
        }
        if reported.is_some() && stats.file_progress.len() == files.len() {
            file_bytes = stats.file_progress;
        }
        if let Some((first, last)) = reported {
            if stats.finished {
                return Ok(last.saturating_sub(first));
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(POLL_EVERY) => {}
            _ = wait_cancelled(cancel) => return Err(CANCELLED.into()),
        }
    }
}

/// Unpacks every zip and RAR archive the download brought, each into the
/// folder it is in, then removes it, unless `keep`: a RAR archive split
/// into volumes from its first, with all its volumes (see
/// files::archive::archive_sets)
pub(super) fn extract_archives(
    root: &Path,
    folder: &Path,
    files: &[Option<TorrentFile>],
    strip_root: bool,
    password: Option<&str>,
    keep: bool,
) -> Result<(), String> {
    // The files of each folder, by name
    let mut folders: BTreeMap<&[String], Vec<String>> = BTreeMap::new();
    for file in files.iter().flatten().filter(|file| file.selected) {
        if let Some((name, parents)) = file.segments.split_last() {
            folders.entry(parents).or_default().push(name.clone());
        }
    }
    let folders: Vec<_> = folders
        .into_iter()
        .map(|(parents, names)| (parents, archive_sets(&names)))
        .filter(|(_, sets)| !sets.is_empty())
        .collect();
    let count = folders.iter().map(|(_, sets)| sets.len()).sum();
    let mut unpacked = 0;
    for (parents, sets) in folders {
        let dir = confined_dir(root, folder, parents)?;
        for set in sets {
            let paths: Vec<PathBuf> = set.iter().map(|name| dir.join(name)).collect();
            work::part(unpacked, count);
            extract_split_archive_into(&paths[0], &paths[1..], root, &dir, strip_root, password)?;
            unpacked += 1;
            if keep {
                continue;
            }
            for path in &paths {
                std::fs::remove_file(path).map_err(|_| EXTRACT_FAILED.to_string())?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_split_archive_unpacks_with_all_its_volumes_removed() {
        use crate::files::{
            archive::rar::tests::{content, rar4_volumes},
            confine::{instance_root, tests::scratch},
        };
        let dir = scratch("torrent-volumes");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        std::fs::create_dir(root.join("Data")).unwrap();
        let file = |segments: &[&str], selected: bool| {
            Some(TorrentFile {
                segments: segments.iter().map(|segment| segment.to_string()).collect(),
                len: 0,
                selected,
            })
        };
        let mut files = Vec::new();
        for (index, volume) in rar4_volumes("game.bin", &content(), 3, true)
            .iter()
            .enumerate()
        {
            let name = format!("Game.part{}.rar", index + 1);
            std::fs::write(root.join("Data").join(&name), volume).unwrap();
            files.push(file(&["Data", &name], true));
        }
        std::fs::write(root.join("Data/readme.txt"), b"hi").unwrap();
        files.push(file(&["Data", "readme.txt"], true));
        extract_archives(&root, &root, &files, false, None, false).unwrap();
        assert_eq!(
            std::fs::read(root.join("Data/game.bin")).unwrap(),
            content()
        );
        let mut left: Vec<_> = std::fs::read_dir(root.join("Data"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["game.bin", "readme.txt"]);

        // Kept, the volumes stay next to what came out
        std::fs::remove_file(root.join("Data/game.bin")).unwrap();
        for (index, volume) in rar4_volumes("game.bin", &content(), 3, true)
            .iter()
            .enumerate()
        {
            let name = format!("Game.part{}.rar", index + 1);
            std::fs::write(root.join("Data").join(&name), volume).unwrap();
        }
        extract_archives(&root, &root, &files, false, None, true).unwrap();
        let mut left: Vec<_> = std::fs::read_dir(root.join("Data"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(
            left,
            [
                "Game.part1.rar",
                "Game.part2.rar",
                "Game.part3.rar",
                "game.bin",
                "readme.txt"
            ]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_file_shown_is_the_one_downloading() {
        let file = |name: &str, len: u64, selected: bool| {
            Some(TorrentFile {
                segments: vec![name.to_string()],
                len,
                selected,
            })
        };
        // A padding file, one left out and three downloading
        let files = [
            file("a", 100, true),
            None,
            file("skipped", 100, false),
            file("b", 100, true),
            file("c", 100, true),
        ];
        // The first look: nothing to compare with
        assert_eq!(working_file(&files, &[], &[0, 0, 0, 0, 0], None), None);
        // The one that grew the most, never one left out
        assert_eq!(
            working_file(&files, &[0; 5], &[10, 0, 90, 20, 0], None),
            Some(3)
        );
        // Stays while it grows, even when another grows faster
        assert_eq!(
            working_file(&files, &[10, 0, 0, 20, 0], &[60, 0, 0, 30, 0], Some(3)),
            Some(3)
        );
        // Done or stalled: the next one that grows
        assert_eq!(
            working_file(&files, &[60, 0, 0, 90, 0], &[60, 0, 0, 100, 5], Some(3)),
            Some(4)
        );
        assert_eq!(
            working_file(&files, &[60, 0, 0, 100, 5], &[70, 0, 0, 100, 5], Some(4)),
            Some(0)
        );
        // Nothing grew: the one shown stays
        assert_eq!(
            working_file(&files, &[70, 0, 0, 100, 5], &[70, 0, 0, 100, 5], Some(0)),
            Some(0)
        );
    }
}
