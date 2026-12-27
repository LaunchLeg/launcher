//! What the torrent tests share: a client of their own on this machine,
//! content to share, a peer seeding it, and a download from it.

use super::*;

use std::{net::Ipv4Addr, path::PathBuf};

use bytes::Bytes;
use librqbit::{
    create_torrent, spawn_utils::BlockingSpawner, CreateTorrentOptions, ListenerMode,
    ListenerOptions, SessionOptions,
};

use super::client::start_session;

/// A session that only talks to the peers it is given: no DHT, trackers
/// or local discovery
pub(super) async fn local_session(dir: &Path) -> Arc<Session> {
    start_local(dir, None).await
}

/// A session like it that other peers can connect to, and its address. The
/// system picks the port as it is bound: one looked up before could go to
/// another test meanwhile, and Windows lets both listen on it.
pub(super) async fn listening_session(dir: &Path) -> (Arc<Session>, SocketAddr) {
    let session = start_local(
        dir,
        Some(ListenerOptions {
            mode: ListenerMode::TcpOnly,
            listen_addr: SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
            ..Default::default()
        }),
    )
    .await;
    let addr = session.listen_addr().unwrap();
    (session, addr)
}

async fn start_local(dir: &Path, listen: Option<ListenerOptions>) -> Arc<Session> {
    start_session(
        dir.join("session"),
        SessionOptions {
            dht: None,
            disable_trackers: true,
            disable_local_service_discovery: true,
            listen,
            ..Default::default()
        },
    )
    .await
    .unwrap()
}

pub(super) fn channel() -> Channel<DownloadState> {
    Channel::new(|_| Ok(()))
}

/// The content shared by the seeder in these tests: a multi-file torrent
pub(super) fn write_content(dir: &Path) -> PathBuf {
    let content = dir.join("Game");
    std::fs::create_dir_all(content.join("bin")).unwrap();
    // Several pieces, so a cancel lands in the middle
    let big: Vec<u8> = (0..4 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
    std::fs::write(content.join("bin/game.dll"), &big).unwrap();
    std::fs::write(content.join("game.exe"), b"exe").unwrap();
    std::fs::write(content.join("readme.txt"), b"readme").unwrap();
    content
}

/// Starts a seeder for the content and returns the torrent and its address
pub(super) async fn seed(dir: &Path, content: &Path) -> (Arc<Session>, Bytes, SocketAddr) {
    seed_at(dir, content, None).await
}

/// A seeder that sends at most `upload_bps`, when set
pub(super) async fn seed_at(
    dir: &Path,
    content: &Path,
    upload_bps: Option<u32>,
) -> (Arc<Session>, Bytes, SocketAddr) {
    let torrent = create_torrent(
        content,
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
    let (seeder, addr) = listening_session(&dir.join("seeder")).await;
    let handle = seeder
        .add_torrent(
            AddTorrent::TorrentFileBytes(torrent.clone()),
            Some(AddTorrentOptions {
                overwrite: true,
                output_folder: Some(content.to_str().unwrap().to_string()),
                ratelimits: librqbit::limits::LimitsConfig {
                    upload_bps: upload_bps.and_then(std::num::NonZeroU32::new),
                    download_bps: None,
                },
                ..Default::default()
            }),
        )
        .await
        .unwrap()
        .into_handle()
        .unwrap();
    handle.wait_until_completed().await.unwrap();
    (seeder, torrent, addr)
}

/// What a download into `root` asks for, apart from the torrent
pub(super) fn request(root: &Path, files: Option<Vec<String>>) -> Request {
    Request {
        url: String::new(),
        dir: root.to_str().unwrap().to_string(),
        path: None,
        files,
        extract: false,
        keep_archives: false,
        strip_root: false,
        password: None,
        seeds: Arc::default(),
        seed: None,
        // The folder of the tests' leecher
        scratch: root.with_file_name("leecher").join("session"),
    }
}

/// Downloads the torrent the way the command does, from the seeder only
pub(super) async fn leech(
    leecher: &Arc<Session>,
    torrent: Bytes,
    peer: SocketAddr,
    request: Request,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    download_into(
        leecher,
        AddTorrent::TorrentFileBytes(torrent),
        request,
        vec![peer],
        &channel(),
        cancel,
    )
    .await
}
