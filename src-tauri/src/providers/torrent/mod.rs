//! Torrent downloads a registry lists for an instance or a mod.
//!
//! A small BitTorrent client (librqbit) runs inside the launcher. Its session
//! is only started by a torrent download, with the user's torrent settings
//! (see download::settings), and restores nothing from earlier runs (no
//! session or DHT state). A torrent is taken out of it once it finished
//! (unless it seeds, see `seed`) or was cancelled, which also closes its
//! files, and the session stops once nothing downloads or seeds.
//! The files themselves stay, so a cancelled download resumes where it
//! stopped, from a note of what it had (see `resume`), or once the client
//! checked what is on disk when there is no note or a file changed since.
//!
//! The paths inside a torrent are third-party data like the registry, so its
//! metadata is fetched first and every path checked (see files::confine)
//! before a single file is created: one bad path fails the whole download.
//!
//! The download dialog also asks for a torrent's size (see download::size),
//! which never starts the client: the user has not agreed to the torrent yet,
//! and some networks don't allow any.

mod client;
mod metadata;
mod resume;
pub mod seed;
#[cfg(test)]
mod testing;
mod transfer;

use std::{
    net::SocketAddr,
    ops::Deref,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};

use librqbit::{
    api::TorrentIdOrHash, AddTorrent, AddTorrentOptions, AddTorrentResponse, ListOnlyResponse,
    Session,
};
use tauri::{ipc::Channel, Manager};
use tokio::sync::watch;

use crate::{
    download::{settings::Transfer, wait_cancelled, work, DownloadCancels, DownloadState},
    files::{
        archive::EXTRACT_FAILED,
        confine::{confined_dir, instance_root, relative_segments},
        filter::file_list,
    },
    providers::torrent::seed::{SeedSettings, Seeds},
};

pub(crate) use client::apply_limits;
pub use client::TorrentClient;
pub(crate) use metadata::torrent_size;
use metadata::{fetch_torrent_file, parse_source, plan_files, Source};
use transfer::{extract_archives, follow, prepare_files, remove_placeholders};

const CANCELLED: &str = "errors.download.cancelled";
const UNSAFE_PATH: &str = crate::files::confine::UNSAFE_PATH;
const NO_FILES_MATCHED: &str = "errors.download.no_files_matched";
// Not a magnet link or https:// address, or not a torrent behind it
const INVALID: &str = "errors.download.torrent_invalid";
// The client could not be started
const CLIENT_FAILED: &str = "errors.download.torrent_client_failed";
// No peer sent the torrent's metadata (a magnet link with no one sharing it)
const METADATA_FAILED: &str = "errors.download.torrent_metadata_failed";
// The torrent ran into an error while downloading (a file it could not write)
const TORRENT_FAILED: &str = "errors.download.torrent_failed";
// The same torrent is being downloaded already, into another folder
const BUSY: &str = "errors.download.torrent_busy";

/// What one torrent download needs, apart from the client and its channel
struct Request {
    url: String,
    dir: String,
    path: Option<String>,
    files: Option<Vec<String>>,
    extract: bool,
    // With extract, the archives stay next to what they unpacked
    keep_archives: bool,
    strip_root: bool,
    password: Option<String>,
    /// The client's seeds: one of this torrent stops before it's added
    /// again, and with `seed` it seeds once finished
    seeds: Arc<Seeds>,
    seed: Option<SeedSettings>,
    /// The client's folder, with the notes of stopped downloads
    scratch: PathBuf,
}

/// The id of the next torrent. The client would give a removed torrent's id
/// again, and the seeds go by theirs.
static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

async fn run_torrent_download(
    session: impl Deref<Target = Arc<Session>>,
    request: Request,
    channel: &Channel<DownloadState>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let add = match parse_source(&request.url)? {
        Source::Magnet(magnet) => AddTorrent::Url(magnet.into()),
        Source::TorrentFile(url) => {
            AddTorrent::TorrentFileBytes(fetch_torrent_file(url, cancel).await?)
        }
    };
    download_into(session, add, request, Vec::new(), channel, cancel).await
}

/// The download once its torrent is known: metadata, checks, transfer,
/// archives. `peers` are tried along with the ones the torrent finds. The
/// session is let go of before unpacking, which can take long without it.
async fn download_into(
    session: impl Deref<Target = Arc<Session>>,
    add: AddTorrent<'_>,
    request: Request,
    peers: Vec<SocketAddr>,
    channel: &Channel<DownloadState>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let root = instance_root(&request.dir)?;
    let segments = match request.path.as_deref().map(str::trim) {
        Some(path) if !path.is_empty() => relative_segments(path)?,
        _ => Vec::new(),
    };
    let folder = confined_dir(&root, &root, &segments)?;
    let folder_name = folder.to_str().ok_or(UNSAFE_PATH)?.to_string();

    // The metadata alone first: for a magnet link it comes from peers, which
    // can take a while, or never come when no one shares the torrent
    let listed = tokio::select! {
        listed = session.add_torrent(add, Some(AddTorrentOptions {
            list_only: true,
            output_folder: Some(folder_name.clone()),
            initial_peers: (!peers.is_empty()).then(|| peers.clone()),
            ..Default::default()
        })) => listed,
        _ = wait_cancelled(cancel) => return Err(CANCELLED.into()),
    };
    let ListOnlyResponse {
        info_hash,
        info,
        mut seen_peers,
        torrent_bytes,
        ..
    } = match listed {
        Ok(AddTorrentResponse::ListOnly(listed)) => listed,
        Ok(_) => return Err(BUSY.into()),
        Err(error) => {
            eprintln!("Reading the torrent failed: {error:#}");
            return Err(METADATA_FAILED.into());
        }
    };

    let list = file_list(request.files);
    let files = plan_files(&info, list.as_deref())?;
    let name = info
        .name()
        .map(|name| name.into_owned())
        .unwrap_or_else(|| "torrent".to_string());
    let selected: Vec<usize> = files
        .iter()
        .enumerate()
        .filter(|(_, file)| file.as_ref().is_some_and(|file| file.selected))
        .map(|(index, _)| index)
        .collect();
    let placeholders = {
        let (root, folder, files) = (root.clone(), folder.clone(), files.clone());
        tokio::task::spawn_blocking(move || prepare_files(&root, &folder, &files))
            .await
            .map_err(|_| UNSAFE_PATH.to_string())??
    };
    let _ = channel.send(DownloadState::FileStarted {
        filename: name.clone(),
    });

    for peer in peers {
        if !seen_peers.contains(&peer) {
            seen_peers.push(peer);
        }
    }
    // Seeding into another folder (another instance): the client holds one
    // copy of a torrent at a time
    request.seeds.stop_torrent(info_hash).await;
    {
        let (scratch, folder, files) = (request.scratch.clone(), folder.clone(), files.clone());
        let _ = tokio::task::spawn_blocking(move || {
            resume::offer(&scratch, info_hash, &folder, &files)
        })
        .await;
    }
    let added = session
        .add_torrent(
            AddTorrent::TorrentFileBytes(torrent_bytes),
            Some(AddTorrentOptions {
                // Files already there are checked and kept where they match
                overwrite: true,
                preferred_id: Some(NEXT_ID.fetch_add(1, Ordering::Relaxed)),
                output_folder: Some(folder_name),
                only_files: list.is_some().then(|| selected.clone()),
                initial_peers: (!seen_peers.is_empty()).then_some(seen_peers),
                ..Default::default()
            }),
        )
        .await;
    let (id, handle) = match added {
        Ok(AddTorrentResponse::Added(id, handle)) => (id, handle),
        Ok(AddTorrentResponse::AlreadyManaged(..)) => {
            remove_placeholders(&placeholders);
            return Err(BUSY.into());
        }
        Ok(AddTorrentResponse::ListOnly(_)) => {
            remove_placeholders(&placeholders);
            return Err(TORRENT_FAILED.into());
        }
        Err(error) => {
            eprintln!("Starting the torrent failed: {error:#}");
            remove_placeholders(&placeholders);
            return Err(TORRENT_FAILED.into());
        }
    };

    let followed = follow(&handle, &files, &name, channel, cancel).await;
    let cancelled = matches!(&followed, Err(error) if error == CANCELLED);
    let had = cancelled
        .then(|| resume::pieces(&session, &handle))
        .flatten();
    // Seeds only when it finished whole, as it stays on disk: not unpacked
    // (its archives go) and with no placeholders (they go too)
    let seed = request
        .seed
        .filter(|_| followed.is_ok() && !request.extract && placeholders.is_empty());
    if let Some(rules) = seed {
        request.seeds.start(
            Arc::clone(&session),
            id,
            handle,
            root.clone(),
            name.clone(),
            rules,
        );
    } else {
        drop(handle);
        // This also closes every file the torrent has open. The files stay,
        // for the next try to resume from.
        if let Err(error) = session.delete(TorrentIdOrHash::Id(id), false).await {
            eprintln!("Removing the torrent from the client failed: {error:#}");
        }
    }
    drop(session);
    remove_placeholders(&placeholders);
    if let Some(had) = had {
        let (scratch, folder, files) = (request.scratch.clone(), folder.clone(), files.clone());
        let _ = tokio::task::spawn_blocking(move || {
            resume::save(&scratch, info_hash, &folder, &files, had)
        })
        .await;
    } else if !cancelled {
        // Stopped while still checking, an earlier note stays good
        resume::forget(&request.scratch, info_hash);
    }
    let downloaded = followed?;

    if request.extract {
        let _ = channel.send(DownloadState::DownloadUnpacking);
        let (root, folder, files) = (root, folder, files);
        let (strip_root, password) = (request.strip_root, request.password);
        let keep = request.keep_archives;
        let report = channel.clone();
        tokio::task::spawn_blocking(move || {
            work::reported(report, || {
                extract_archives(
                    &root,
                    &folder,
                    &files,
                    strip_root,
                    password.as_deref(),
                    keep,
                )
            })
        })
        .await
        .map_err(|_| EXTRACT_FAILED.to_string())??;
    }

    let _ = channel.send(DownloadState::DownloadCompleted {
        bytes_downloaded: downloaded,
        files_completed: selected.len() as u64,
        files_skipped: 0,
        files_removed: 0,
    });
    Ok(())
}

/// Downloads a torrent into the instance folder `dir`, or the folder `path`
/// inside it. `url` is a magnet link or the https:// address of a .torrent
/// file. `files` picks some of the torrent's files, in the format of a Steam
/// download's list; all of them when not set. With `extract`, every zip and
/// RAR archive it brought is unpacked where it is (opened with `password`
/// when encrypted) and removed, unless `keep_archives`. `cancel_download` with the same id stops it; it
/// then fails with the cancelled error and keeps what arrived.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn download_torrent(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadCancels>,
    client: tauri::State<'_, TorrentClient>,
    download_id: String,
    url: String,
    dir: String,
    path: Option<String>,
    files: Option<Vec<String>>,
    extract: Option<bool>,
    keep_archives: Option<bool>,
    strip_root: Option<bool>,
    password: Option<String>,
    channel: Channel<DownloadState>,
) -> Result<(), String> {
    let (run, mut cancel) = state.register(&download_id);
    let result = async {
        // Anything seeding in this folder stops before it changes
        client.seeds().stop_in(Path::new(&dir)).await;
        let session = client.session_for(&app).await?;
        let settings = app.state::<Transfer>().get();
        let request = Request {
            url,
            dir,
            path,
            files,
            extract: extract.unwrap_or(false),
            keep_archives: keep_archives.unwrap_or(false),
            strip_root: strip_root.unwrap_or(false),
            password,
            seeds: Arc::clone(client.seeds()),
            // Only a session that shares can seed
            seed: (settings.seed.enabled && settings.torrent.upload && client.shares())
                .then_some(settings.seed),
            scratch: client::scratch_dir(&app)?,
        };
        run_torrent_download(session, request, &channel, &mut cancel).await
    }
    .await;
    state.release(&download_id, run);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use crate::providers::torrent::testing::*;
    use std::{sync::atomic::AtomicU64, time::Duration};

    #[tokio::test(flavor = "multi_thread")]
    async fn downloads_from_a_peer_and_lets_go_of_the_files() {
        let dir = scratch("torrent-download");
        let content = write_content(&dir);
        let (_seeder, torrent, peer) = seed(&dir, &content).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();

        let (_cancel_tx, mut cancel) = watch::channel(false);
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(&leecher, torrent, peer, request(&root, None), &mut cancel),
        )
        .await
        .expect("download timed out")
        .unwrap();

        // The client counts what it fetched, for the launcher's traffic
        assert!(leecher.stats_snapshot().counters.fetched_bytes >= 4 * 1024 * 1024);
        // The torrent's own folder is not created: its files go straight in
        assert_eq!(
            std::fs::read(root.join("bin/game.dll")).unwrap(),
            std::fs::read(content.join("bin/game.dll")).unwrap()
        );
        assert_eq!(std::fs::read(root.join("game.exe")).unwrap(), b"exe");
        // Closed: they can be removed right away (Windows refuses open files)
        std::fs::remove_file(root.join("bin/game.dll")).unwrap();
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_file_list_downloads_only_those_files() {
        let dir = scratch("torrent-filter");
        let content = write_content(&dir);
        let (_seeder, torrent, peer) = seed(&dir, &content).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();

        let (_cancel_tx, mut cancel) = watch::channel(false);
        let list = Some(vec!["GAME.EXE".to_string()]);
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(
                &leecher,
                torrent.clone(),
                peer,
                request(&root, list),
                &mut cancel,
            ),
        )
        .await
        .expect("download timed out")
        .unwrap();
        assert_eq!(std::fs::read(root.join("game.exe")).unwrap(), b"exe");
        // The client's empty stand-ins for the files left out are gone
        assert!(!root.join("readme.txt").exists());

        let nothing = Some(vec!["missing.txt".to_string()]);
        let result = leech(
            &leecher,
            torrent,
            peer,
            request(&root, nothing),
            &mut cancel,
        )
        .await;
        assert_eq!(result.unwrap_err(), NO_FILES_MATCHED);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_file_arriving_is_reported_by_its_path() {
        let dir = scratch("torrent-working-file");
        let content = write_content(&dir);
        // 4 MB at 2 MB/s: long enough to be seen arriving
        let (_seeder, torrent, peer) = seed_at(&dir, &content, Some(2 * 1024 * 1024)).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();

        let events = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let channel = {
            let events = events.clone();
            Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                    events.lock().unwrap().push(json);
                }
                Ok(())
            })
        };
        let (_cancel_tx, mut cancel) = watch::channel(false);
        tokio::time::timeout(
            Duration::from_secs(60),
            download_into(
                &leecher,
                AddTorrent::TorrentFileBytes(torrent),
                request(&root, None),
                vec![peer],
                &channel,
                &mut cancel,
            ),
        )
        .await
        .expect("download timed out")
        .unwrap();

        let started: Vec<String> = events
            .lock()
            .unwrap()
            .iter()
            .filter(|json| json.contains("\"fileStarted\""))
            .cloned()
            .collect();
        // The torrent's name first, then the file that is arriving
        assert!(started[0].contains("\"filename\":\"Game\""), "{started:?}");
        assert!(
            started[1..]
                .iter()
                .any(|json| json.contains("\"filename\":\"bin/game.dll\"")),
            "{started:?}"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Starts the download and cancels it once some of it is there, however
    /// long that takes. Returns the bytes that arrived.
    async fn cancelled_part_way(
        leecher: &Arc<Session>,
        torrent: &bytes::Bytes,
        peer: SocketAddr,
        request: Request,
    ) -> u64 {
        let (cancel_tx, mut cancel) = watch::channel(false);
        let arrived = Arc::new(AtomicU64::new(0));
        let channel = {
            let arrived = arrived.clone();
            Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                    let state: serde_json::Value = serde_json::from_str(&json).unwrap();
                    if state["event"] == "chunkCompleted" {
                        let bytes = state["data"]["bytes"].as_u64().unwrap();
                        if arrived.fetch_add(bytes, Ordering::SeqCst) + bytes >= 512 * 1024 {
                            let _ = cancel_tx.send(true);
                        }
                    }
                }
                Ok(())
            })
        };
        let result = tokio::time::timeout(
            Duration::from_secs(60),
            download_into(
                leecher,
                AddTorrent::TorrentFileBytes(torrent.clone()),
                request,
                vec![peer],
                &channel,
                &mut cancel,
            ),
        )
        .await
        .expect("cancel timed out");
        assert_eq!(result.unwrap_err(), CANCELLED);
        arrived.load(Ordering::SeqCst)
    }

    /// The client goes by the note of what the torrent had, also one started
    /// anew, and doesn't look through the files: a note that says there is
    /// nothing has it all fetched again. A changed file brings the check back.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_resumed_torrent_goes_by_its_note_unless_a_file_changed() {
        for changed in [false, true] {
            let dir = scratch(&format!("torrent-note-{changed}"));
            let content = write_content(&dir);
            let (_seeder, torrent, peer) = seed_at(&dir, &content, Some(1024 * 1024)).await;
            let leecher = local_session(&dir.join("leecher")).await;
            let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
            let arrived = cancelled_part_way(&leecher, &torrent, peer, request(&root, None)).await;
            leecher.stop().await;
            drop(leecher);

            let notes = request(&root, None).scratch.join("resume");
            let note = std::fs::read_dir(&notes).unwrap().next().unwrap().unwrap();
            let mut json: serde_json::Value =
                serde_json::from_slice(&std::fs::read(note.path()).unwrap()).unwrap();
            for byte in json["pieces"].as_array_mut().unwrap() {
                *byte = 0.into();
            }
            std::fs::write(note.path(), json.to_string()).unwrap();
            if changed {
                std::fs::write(root.join("readme.txt"), b"changed").unwrap();
            }

            let leecher = local_session(&dir.join("leecher")).await;
            let (_cancel_tx, mut cancel) = watch::channel(false);
            tokio::time::timeout(
                Duration::from_secs(60),
                leech(&leecher, torrent, peer, request(&root, None), &mut cancel),
            )
            .await
            .expect("download timed out")
            .unwrap();
            let fetched = leecher.stats_snapshot().counters.fetched_bytes;
            let size = 4 * 1024 * 1024 + 3 + 6;
            if changed {
                // The last piece again at most: it holds the changed file
                assert!(fetched <= size - arrived + 64 * 1024, "{fetched}");
            } else {
                assert!(fetched >= size, "{fetched}");
            }
            for file in ["bin/game.dll", "readme.txt"] {
                assert_eq!(
                    std::fs::read(root.join(file)).unwrap(),
                    std::fs::read(content.join(file)).unwrap()
                );
            }
            // Finished: the note is gone
            assert_eq!(std::fs::read_dir(&notes).unwrap().count(), 0);
            std::fs::remove_dir_all(&root).unwrap();
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancel_stops_the_download_and_the_next_one_resumes() {
        let dir = scratch("torrent-cancel");
        let content = write_content(&dir);
        // 4 MB at 1 MB/s: far from done when the cancel comes
        let (_seeder, torrent, peer) = seed_at(&dir, &content, Some(1024 * 1024)).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();

        let arrived = cancelled_part_way(&leecher, &torrent, peer, request(&root, None)).await;
        // Closed: a copy of what arrived can be moved and back right away
        // (Windows refuses to rename an open file)
        let dll = root.join("bin/game.dll");
        std::fs::rename(&dll, root.join("bin/moved.dll")).unwrap();
        std::fs::rename(root.join("bin/moved.dll"), &dll).unwrap();

        // The rest arrives on the next try
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let fetched = || leecher.stats_snapshot().counters.fetched_bytes;
        let before = fetched();
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(&leecher, torrent, peer, request(&root, None), &mut cancel),
        )
        .await
        .expect("download timed out")
        .unwrap();
        assert_eq!(
            std::fs::read(&dll).unwrap(),
            std::fs::read(content.join("bin/game.dll")).unwrap()
        );
        // What had arrived was not fetched again
        let size = 4 * 1024 * 1024 + 3 + 6;
        let resumed = fetched() - before;
        assert!(
            resumed <= size - arrived,
            "{resumed} more after {arrived} of {size}"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn unpacks_a_password_protected_archive_from_the_torrent() {
        let dir = scratch("torrent-extract");
        let content = dir.join("Game");
        std::fs::create_dir_all(content.join("data")).unwrap();
        {
            use std::io::Write;
            let file = std::fs::File::create(content.join("data/files.zip")).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default()
                .with_aes_encryption(zip::AesMode::Aes256, "hunter2");
            zip.start_file("Files/level.dat", options).unwrap();
            zip.write_all(b"level data").unwrap();
            zip.finish().unwrap();
        }
        std::fs::write(content.join("game.exe"), b"exe").unwrap();
        let (_seeder, torrent, peer) = seed(&dir, &content).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();

        let (_cancel_tx, mut cancel) = watch::channel(false);
        let mut locked = Request {
            path: Some("install".into()),
            extract: true,
            strip_root: true,
            ..request(&root, None)
        };
        let wrong = Request {
            password: Some("hunter3".into()),
            ..request(&root, None)
        };
        let wrong = Request {
            path: locked.path.clone(),
            extract: true,
            ..wrong
        };
        let result = leech(&leecher, torrent.clone(), peer, wrong, &mut cancel).await;
        assert_eq!(result.unwrap_err(), crate::files::archive::WRONG_PASSWORD);

        locked.password = Some("hunter2".into());
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(&leecher, torrent, peer, locked, &mut cancel),
        )
        .await
        .expect("download timed out")
        .unwrap();
        let install = root.join("install");
        assert_eq!(
            std::fs::read(install.join("data/level.dat")).unwrap(),
            b"level data"
        );
        assert_eq!(std::fs::read(install.join("game.exe")).unwrap(), b"exe");
        assert!(!install.join("data/files.zip").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
