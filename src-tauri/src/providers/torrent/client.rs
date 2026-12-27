//! The launcher's torrent client: one librqbit session, started on first use
//! with the user's torrent settings and stopped once nothing downloads or
//! seeds, so the launcher is on the torrent network only while it has to be.

use std::{
    net::Ipv6Addr,
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use librqbit::{
    DhtSessionConfig, ListenerOptions, Session, SessionOptions, SessionPersistenceConfig,
};
use tauri::Manager;

use crate::{
    download::settings::{SpeedLimits, TorrentSettings, Transfer},
    providers::torrent::seed::Seeds,
};

use super::{resume::session_dir, CLIENT_FAILED};

/// How often a running session is checked for having nothing to do. It stops
/// at the second check in a row that finds it idle, so that torrents queued
/// one after another share it.
const IDLE_CHECK: Duration = if cfg!(test) {
    Duration::from_millis(200)
} else {
    Duration::from_secs(3)
};

/// The launcher's torrent client, started on first use
#[derive(Default)]
pub struct TorrentClient {
    shared: Arc<Shared>,
    /// The torrents seeding (providers::torrent::seed)
    seeds: Arc<Seeds>,
}

/// What the client shares with the task that stops it once idle
#[derive(Default)]
struct Shared {
    current: Mutex<Current>,
    /// Callers working with the session right now (see `InUse`)
    users: Arc<AtomicUsize>,
    /// One start or stop at a time
    starting: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct Current {
    /// The session, and the settings it was started with
    session: Option<(Arc<Session>, TorrentSettings)>,
    /// What the sessions before it transferred
    past: Transferred,
}

/// Bytes the client fetched from peers and sent to them
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Transferred {
    pub fetched: u64,
    pub uploaded: u64,
}

impl Transferred {
    fn with(self, session: &Session) -> Self {
        let counters = session.stats_snapshot().counters;
        Self {
            fetched: self.fetched + counters.fetched_bytes,
            uploaded: self.uploaded + counters.uploaded_bytes,
        }
    }
}

impl Current {
    /// Takes the session out to stop it, keeping what it transferred
    fn take(&mut self) -> Option<Arc<Session>> {
        let (session, _) = self.session.take()?;
        self.past = self.past.with(&session);
        Some(session)
    }
}

impl Shared {
    fn current(&self) -> std::sync::MutexGuard<'_, Current> {
        self.current.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Whether anything uses the session or has a torrent in it: one that
    /// downloads or seeds
    fn busy(&self, session: &Session) -> bool {
        self.users.load(Ordering::SeqCst) > 0
            || session.with_torrents(|torrents| torrents.count() > 0)
    }

    /// Stops `session` once it is idle; ends when another took its place
    async fn stop_when_idle(&self, session: std::sync::Weak<Session>) {
        let mut idle = false;
        loop {
            tokio::time::sleep(IDLE_CHECK).await;
            // Held while it stops: a new one starts after, on a free port
            let _starting = self.starting.lock().await;
            let stopped = {
                let mut current = self.current();
                let Some((running, _)) = &current.session else {
                    return;
                };
                if !std::ptr::eq(Arc::as_ptr(running), session.as_ptr()) {
                    return;
                }
                let was_idle = std::mem::replace(&mut idle, !self.busy(running));
                if !(idle && was_idle) {
                    continue;
                }
                current.take()
            };
            if let Some(stopped) = stopped {
                stopped.stop().await;
            }
            return;
        }
    }
}

/// The session, for as long as a caller works with it. While any is held,
/// the session is never started again for new settings.
pub(crate) struct InUse {
    session: Arc<Session>,
    users: Arc<AtomicUsize>,
}

impl std::ops::Deref for InUse {
    type Target = Arc<Session>;
    fn deref(&self) -> &Arc<Session> {
        &self.session
    }
}

impl Drop for InUse {
    fn drop(&mut self) {
        self.users.fetch_sub(1, Ordering::SeqCst);
    }
}

impl TorrentClient {
    pub(crate) fn seeds(&self) -> &Arc<Seeds> {
        &self.seeds
    }

    /// The session if it was started; never starts it
    pub(crate) fn running(&self) -> Option<Arc<Session>> {
        let current = self.shared.current();
        current.session.as_ref().map(|(session, _)| session.clone())
    }

    /// What the client transferred since the launcher started, also in
    /// sessions stopped since; never starts one
    pub(crate) fn transferred(&self) -> Transferred {
        let current = self.shared.current();
        match &current.session {
            Some((session, _)) => current.past.with(session),
            None => current.past,
        }
    }

    /// Whether the running session shares; a busy one keeps the settings it
    /// started with, whatever they are now
    pub(super) fn shares(&self) -> bool {
        let current = self.shared.current();
        current
            .session
            .as_ref()
            .is_some_and(|(_, started_with)| started_with.upload)
    }

    pub(super) fn in_use(&self, session: Arc<Session>) -> InUse {
        self.shared.users.fetch_add(1, Ordering::SeqCst);
        InUse {
            session,
            users: self.shared.users.clone(),
        }
    }

    /// The session, started with `settings` when there is none. One started
    /// with other settings is kept while anything uses it or has a torrent in
    /// it; otherwise it stops, and a new one starts with these.
    pub(super) async fn session(
        &self,
        scratch: PathBuf,
        settings: TorrentSettings,
    ) -> Result<InUse, String> {
        let _starting = self.shared.starting.lock().await;
        let stale = {
            let mut current = self.shared.current();
            if let Some((session, started_with)) = &current.session {
                if *started_with == settings || self.shared.busy(session) {
                    return Ok(self.in_use(session.clone()));
                }
            }
            current.take()
        };
        if let Some(stale) = stale {
            stale.stop().await;
        }
        let session =
            start_with_fallback(settings, |options| start_session(scratch.clone(), options))
                .await?;
        self.shared.current().session = Some((session.clone(), settings));
        let (shared, started) = (Arc::clone(&self.shared), Arc::downgrade(&session));
        let session = self.in_use(session);
        tauri::async_runtime::spawn(async move { shared.stop_when_idle(started).await });
        Ok(session)
    }

    /// The session, started in the app's cache folder when it is not yet
    pub(super) async fn session_for(&self, app: &tauri::AppHandle) -> Result<InUse, String> {
        let scratch = scratch_dir(app)?;
        let settings = app.state::<Transfer>().get();
        let session = self.session(scratch, settings.torrent).await?;
        apply_limits(&session, settings.limits);
        Ok(session)
    }
}

/// The client's folder, in the app's cache
pub(super) fn scratch_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| CLIENT_FAILED.to_string())?;
    Ok(cache.join("torrents"))
}

/// Starts the client with `settings`. A chosen port may be taken (another
/// client), and then any port works too. (On Windows the client shares a
/// taken port instead: librqbit binds with SO_REUSEADDR.)
pub(super) async fn start_with_fallback<F, Fut, S>(
    settings: TorrentSettings,
    start: F,
) -> Result<S, String>
where
    F: Fn(SessionOptions) -> Fut,
    Fut: std::future::Future<Output = Result<S, String>>,
{
    match start(session_options(&settings)).await {
        Ok(session) => Ok(session),
        Err(_) if settings.port.is_some() => {
            eprintln!("Retrying the torrent client on any port");
            let any_port = TorrentSettings {
                port: None,
                ..settings
            };
            start(session_options(&any_port)).await
        }
        Err(error) => Err(error),
    }
}

/// Puts the user's speed limits on the client, for every torrent in it. A
/// limit that stays the same keeps its bucket.
pub(crate) fn apply_limits(session: &Session, limits: SpeedLimits) {
    let current = &session.ratelimits;
    if current.get_download_bps() != limits.torrent {
        current.set_download_bps(limits.torrent);
    }
    if current.get_upload_bps() != limits.upload {
        current.set_upload_bps(limits.upload);
    }
}

/// The client's settings, from the user's (see download::settings)
pub(super) fn session_options(settings: &TorrentSettings) -> SessionOptions {
    SessionOptions {
        dht: settings.dht.then(|| DhtSessionConfig {
            persistence: None,
            ..Default::default()
        }),
        // Incoming connections find more peers. A port is opened on the
        // router only when the user turned UPnP on.
        listen: Some(ListenerOptions {
            listen_addr: (Ipv6Addr::UNSPECIFIED, settings.port.unwrap_or(0)).into(),
            enable_upnp_port_forwarding: settings.upnp,
            ..Default::default()
        }),
        disable_upload: !settings.upload,
        disable_local_service_discovery: true,
        client_name_and_version: Some(format!(
            "{}/{}",
            option_env!("BRAND_USER_AGENT").unwrap_or("LaunchLeg"),
            env!("CARGO_PKG_VERSION")
        )),
        ..Default::default()
    }
}

/// Starts a client in `scratch`. It restores no torrents: they come from the
/// registry each time, so what an earlier one left is removed first. It keeps
/// state only because it reads the pieces a torrent has from there (see
/// `resume`).
pub(super) async fn start_session(
    scratch: PathBuf,
    options: SessionOptions,
) -> Result<Arc<Session>, String> {
    // Trackers over https go through rustls like everything else
    steamroom::tls::ensure_crypto_provider();
    // Every torrent names its own folder; this one only has to exist
    std::fs::create_dir_all(&scratch).map_err(|_| CLIENT_FAILED.to_string())?;
    let state = session_dir(&scratch);
    let emptied = match std::fs::remove_dir_all(&state) {
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        Ok(()) => true,
    };
    let options = SessionOptions {
        // Without it, every torrent is checked whole
        persistence: emptied.then_some(SessionPersistenceConfig::Json {
            folder: Some(state),
        }),
        fastresume: emptied,
        ..options
    };
    Session::new_with_opts(scratch, options)
        .await
        .map_err(|error| {
            eprintln!("Starting the torrent client failed: {error:#}");
            CLIENT_FAILED.to_string()
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::torrent::testing::*;
    use crate::{
        files::confine::tests::scratch,
        providers::torrent::metadata::{plan_files, TorrentFile},
    };
    use librqbit::{
        create_torrent, spawn_utils::BlockingSpawner, AddTorrent, AddTorrentOptions,
        AddTorrentResponse, CreateTorrentOptions,
    };

    /// The settings users get: DHT, a listener on every interface. Starting
    /// and reading a torrent needs no peer.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_launchers_own_client_starts_and_reads_a_torrent() {
        let dir = scratch("torrent-client");
        let content = write_content(&dir);
        let torrent = create_torrent(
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
        let client = TorrentClient::default();
        let settings = TorrentSettings::default();
        let session = client.session(dir.join("session"), settings).await.unwrap();
        // Started once: the second call gets the same client
        assert!(Arc::ptr_eq(
            &session,
            &client.session(dir.join("session"), settings).await.unwrap()
        ));
        let listed = session
            .add_torrent(
                AddTorrent::TorrentFileBytes(torrent),
                Some(AddTorrentOptions {
                    list_only: true,
                    ..Default::default()
                }),
            )
            .await
            .unwrap();
        let AddTorrentResponse::ListOnly(listed) = listed else {
            panic!("not listed");
        };
        let files = plan_files(&listed.info, None).unwrap();
        let mut paths: Vec<String> = files.iter().flatten().map(TorrentFile::path).collect();
        paths.sort();
        assert_eq!(paths, ["bin/game.dll", "game.exe", "readme.txt"]);
        session.stop().await;
    }

    /// New settings start the client again, but never under a caller
    #[tokio::test(flavor = "multi_thread")]
    async fn new_settings_restart_the_client_once_it_is_idle() {
        let dir = scratch("torrent-restart");
        let client = TorrentClient::default();
        let shared = TorrentSettings::default();
        let first = client.session(dir.join("session"), shared).await.unwrap();
        let quiet = TorrentSettings {
            upload: false,
            dht: false,
            ..shared
        };
        // In use: the client stays as it was
        let held = client.session(dir.join("session"), quiet).await.unwrap();
        assert!(Arc::ptr_eq(&first, &held));
        drop(held);
        let started = Arc::clone(&first);
        drop(first);
        // Idle: a new client with the new settings
        let second = client.session(dir.join("session"), quiet).await.unwrap();
        assert!(!Arc::ptr_eq(&started, &second));
        assert!(Arc::ptr_eq(&client.running().unwrap(), &second));
        // Same settings: the same client
        let again = client.session(dir.join("session"), quiet).await.unwrap();
        assert!(Arc::ptr_eq(&second, &again));
        second.stop().await;
    }

    /// Idle, the client stops and lets go of its port; the next caller gets
    /// a new one
    #[tokio::test(flavor = "multi_thread")]
    async fn the_client_stops_once_nothing_uses_it() {
        let dir = scratch("torrent-idle");
        let client = TorrentClient::default();
        let settings = TorrentSettings {
            dht: false,
            ..TorrentSettings::default()
        };
        let session = client.session(dir.join("session"), settings).await.unwrap();
        let port = session.listen_addr().unwrap().port();
        let connects = || std::net::TcpStream::connect(("127.0.0.1", port)).is_ok();
        // In use: it stays
        tokio::time::sleep(IDLE_CHECK * 5).await;
        assert!(client.running().is_some());
        assert!(connects());

        drop(session);
        tokio::time::timeout(Duration::from_secs(20), async {
            while client.running().is_some() || connects() {
                tokio::time::sleep(IDLE_CHECK).await;
            }
        })
        .await
        .expect("the client went on");

        let again = client.session(dir.join("session"), settings).await.unwrap();
        assert!(client.running().is_some());
        again.stop().await;
    }

    /// What a stopped session transferred still counts
    #[tokio::test(flavor = "multi_thread")]
    async fn transferred_bytes_outlive_their_session() {
        let dir = scratch("torrent-transferred");
        let past = Transferred {
            fetched: 10,
            uploaded: 5,
        };
        let client = TorrentClient::default();
        client.shared.current().past = past;
        let session = client
            .session(
                dir.join("session"),
                TorrentSettings {
                    dht: false,
                    ..TorrentSettings::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(client.transferred(), past);
        let taken = client.shared.current().take().unwrap();
        assert_eq!(client.transferred(), past);
        drop(session);
        taken.stop().await;
    }

    /// A port that fails falls back to any port; other failures don't retry
    #[tokio::test]
    async fn a_port_that_fails_falls_back_to_any_port() {
        let tried = std::sync::Mutex::new(Vec::new());
        let start = |options: SessionOptions| {
            let port = options.listen.unwrap().listen_addr.port();
            tried.lock().unwrap().push(port);
            std::future::ready(if port == 0 {
                Ok(port)
            } else {
                Err("taken".to_string())
            })
        };
        let fixed = TorrentSettings {
            port: Some(51413),
            ..TorrentSettings::default()
        };
        assert_eq!(start_with_fallback(fixed, start).await, Ok(0));
        assert_eq!(*tried.lock().unwrap(), [51413, 0]);
        // Any port that fails: nothing else to try
        tried.lock().unwrap().clear();
        let failing = |_: SessionOptions| std::future::ready(Err::<u16, _>("down".to_string()));
        assert!(start_with_fallback(TorrentSettings::default(), failing)
            .await
            .is_err());
    }

    /// The client listens on the port chosen, and elsewhere when it's taken
    #[tokio::test(flavor = "multi_thread")]
    async fn the_client_listens_on_the_chosen_port() {
        let dir = scratch("torrent-port");
        let probe = std::net::TcpListener::bind((Ipv6Addr::UNSPECIFIED, 0)).unwrap();
        let port = probe.local_addr().unwrap().port();
        let settings = TorrentSettings {
            port: Some(port),
            dht: false,
            ..TorrentSettings::default()
        };
        // Taken: Windows shares it (SO_REUSEADDR), so only elsewhere
        #[cfg(not(windows))]
        {
            let client = TorrentClient::default();
            let session = client.session(dir.join("session"), settings).await.unwrap();
            let listening = session.listen_addr().unwrap().port();
            assert_ne!(listening, port, "the taken port");
            session.stop().await;
        }
        drop(probe);
        let client = TorrentClient::default();
        let session = client.session(dir.join("session"), settings).await.unwrap();
        assert_eq!(session.listen_addr().unwrap().port(), port);
        session.stop().await;
    }
}
