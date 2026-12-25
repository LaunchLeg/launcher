//! A depot ready to download from: its key, its manifest and the servers that
//! have it. Getting there takes a sign-in and a few requests, some two
//! seconds, so it is kept for a while: mods often take their files from the
//! same manifest, and the install dialog reads it for the sizes just before
//! the download does.

use std::{
    future::Future,
    sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use steamroom::{
    cdn::{CdnClient, CdnServer, CdnServerPool},
    depot::{manifest::DepotManifest, AppId, DepotId, DepotKey, ManifestId},
};
use tokio::{sync::OnceCell, time::Instant};

use super::{
    manifest::{decompress_manifest, is_auth_error},
    servers::cdn_servers,
    session::{access_denied, steam_client},
};

/// How long a depot is kept once nothing uses it
const KEEP: Duration = Duration::from_secs(10 * 60);
/// How often the ones kept too long are dropped
const SWEEP: Duration = Duration::from_secs(60);

/// Which manifest of which depot, and who asks: an account that doesn't own
/// the game must not get what another one opened
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source {
    /// Steam is used anonymously without one
    pub account: Option<String>,
    pub app_id: u32,
    pub depot_id: u32,
    pub branch: Option<String>,
    pub manifest_id: String,
}

pub struct Depot {
    pub key: DepotKey,
    /// Best first, see `servers`
    pub servers: Vec<CdnServer>,
    /// With its file names readable
    pub manifest: DepotManifest,
}

struct Entry<T> {
    source: Source,
    // Filled by the first that asks; others asking meanwhile wait for it
    cell: Arc<OnceCell<Arc<T>>>,
    used: Instant,
}

impl<T> Entry<T> {
    fn in_use(&self) -> bool {
        // Being opened, or held by a download
        Arc::strong_count(&self.cell) > 1
            || self
                .cell
                .get()
                .is_some_and(|value| Arc::strong_count(value) > 1)
    }
}

struct Recent<T>(Mutex<Vec<Entry<T>>>);

impl<T> Recent<T> {
    const fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }

    fn entries(&self) -> MutexGuard<'_, Vec<Entry<T>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What `source` was opened as a moment ago, else what `open` gives. A
    /// failure is not kept: the next one to ask tries again.
    async fn get<F>(&self, source: &Source, open: impl FnOnce() -> F) -> Result<Arc<T>, String>
    where
        F: Future<Output = Result<T, String>>,
    {
        let cell = {
            let mut entries = self.entries();
            match entries.iter_mut().find(|entry| entry.source == *source) {
                Some(entry) => {
                    entry.used = Instant::now();
                    entry.cell.clone()
                }
                None => {
                    let cell = Arc::new(OnceCell::new());
                    entries.push(Entry {
                        source: source.clone(),
                        cell: cell.clone(),
                        used: Instant::now(),
                    });
                    cell
                }
            }
        };
        cell.get_or_try_init(|| async { open().await.map(Arc::new) })
            .await
            .cloned()
    }

    fn forget(&self, matches: impl Fn(&Source) -> bool) {
        self.entries().retain(|entry| !matches(&entry.source));
    }

    /// Drops what nothing used for `KEEP`. Whether any is left.
    fn sweep(&self) -> bool {
        let now = Instant::now();
        let mut entries = self.entries();
        entries.retain_mut(|entry| {
            if entry.in_use() {
                entry.used = now;
            }
            now.duration_since(entry.used) < KEEP
        });
        !entries.is_empty()
    }
}

static RECENT: Recent<Depot> = Recent::new();
// Held by the task that sweeps, while there is something to
static SWEEPING: LazyLock<Arc<tokio::sync::Mutex<()>>> = LazyLock::new(Arc::default);

/// Opens the depot, or gives it again when it was opened a moment ago
pub async fn open_depot(source: &Source) -> Result<Arc<Depot>, String> {
    let depot = RECENT.get(source, || fetch(source)).await?;
    if let Ok(sweeping) = SWEEPING.clone().try_lock_owned() {
        tokio::spawn(async move {
            let _sweeping = sweeping;
            loop {
                tokio::time::sleep(SWEEP).await;
                if !RECENT.sweep() {
                    break;
                }
            }
        });
    }
    Ok(depot)
}

/// Has the next download open the depot anew, after one failed: its servers
/// may be why
pub fn forget_depot(source: &Source) {
    RECENT.forget(|kept| kept == source);
}

/// Drops what an account opened, when it signs out
pub fn forget_account(account: &str) {
    RECENT.forget(|kept| kept.account.as_deref() == Some(account));
}

async fn fetch(source: &Source) -> Result<Depot, String> {
    let account = source.account.as_deref();
    let app = AppId(source.app_id);
    let depot = DepotId(source.depot_id);
    let id = ManifestId(
        source
            .manifest_id
            .parse()
            .map_err(|_| "errors.manifest.invalid_id")?,
    );

    let client = steam_client(account).await?;
    let key = client
        .get_depot_decryption_key(depot, app)
        .await
        .map_err(|_| access_denied(account))?;
    let cdn = CdnClient::new().map_err(|_| "errors.cdn.http_client_error")?;
    let servers = cdn_servers(&client, source.app_id).await?;
    let request_code = client
        .get_manifest_request_code(app, depot, id, source.branch.as_deref(), None)
        .await
        .map_err(|_| "errors.manifest.request_code_failed")?
        .ok_or("errors.manifest.request_code_missing")?;

    // steamroom's CDN client has no timeout of its own, so a server that stops
    // answering would hold the download here forever
    let pool = CdnServerPool::new(servers.clone());
    let download = cdn.download_manifest_pooled(&pool, depot, id, request_code, None);
    let data = tokio::time::timeout(Duration::from_secs(120), download)
        .await
        .map_err(|_| "errors.manifest.fetch_timeout")?
        .map_err(|err| {
            if is_auth_error(&err.to_string()) {
                access_denied(account)
            } else {
                "errors.manifest.download_failed".into()
            }
        })?;
    let bytes = decompress_manifest(&data).map_err(|_| "errors.manifest.decompress_failed")?;
    let mut manifest = DepotManifest::parse(&bytes).map_err(|_| "errors.manifest.parse_failed")?;
    manifest
        .decrypt_filenames(&key)
        .map_err(|_| "errors.manifest.decrypt_failed")?;
    Ok(Depot {
        key,
        servers,
        manifest,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn source(account: Option<&str>, manifest_id: &str) -> Source {
        Source {
            account: account.map(str::to_string),
            app_id: 730,
            depot_id: 731,
            branch: None,
            manifest_id: manifest_id.into(),
        }
    }

    /// Opens depots that are the number of times one was opened
    #[derive(Default)]
    struct Steam(AtomicU32);

    impl Steam {
        async fn open(&self) -> Result<u32, String> {
            tokio::time::sleep(Duration::from_secs(2)).await;
            Ok(self.0.fetch_add(1, Ordering::Relaxed) + 1)
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_same_manifest_is_opened_once() {
        let (recent, steam) = (Recent::new(), Steam::default());
        let wanted = source(None, "1");
        // Side by side, then one after the other
        let (a, b) = tokio::join!(
            recent.get(&wanted, || steam.open()),
            recent.get(&wanted, || steam.open())
        );
        assert_eq!((*a.unwrap(), *b.unwrap()), (1, 1));
        assert_eq!(*recent.get(&wanted, || steam.open()).await.unwrap(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn another_manifest_or_account_is_opened_anew() {
        let (recent, steam) = (Recent::new(), Steam::default());
        for (count, wanted) in [
            source(None, "1"),
            source(None, "2"),
            source(Some("ann"), "1"),
            source(Some("ben"), "1"),
        ]
        .iter()
        .enumerate()
        {
            let opened = recent.get(wanted, || steam.open()).await.unwrap();
            assert_eq!(*opened, count as u32 + 1);
        }
        // Signing out drops only what that account opened
        recent.forget(|kept| kept.account.as_deref() == Some("ann"));
        let again = |account, id| {
            let (recent, steam) = (&recent, &steam);
            async move {
                *recent
                    .get(&source(account, id), || steam.open())
                    .await
                    .unwrap()
            }
        };
        assert_eq!(again(Some("ben"), "1").await, 4);
        assert_eq!(again(Some("ann"), "1").await, 5);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failure_is_not_kept() {
        let (recent, steam) = (Recent::new(), Steam::default());
        let wanted = source(None, "1");
        let failed = recent
            .get(&wanted, || async { Err("offline".to_string()) })
            .await;
        assert_eq!(failed, Err("offline".to_string()));
        assert_eq!(*recent.get(&wanted, || steam.open()).await.unwrap(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn is_kept_through_a_long_download_and_a_while_after() {
        let (recent, steam) = (Recent::new(), Steam::default());
        let wanted = source(None, "1");
        let downloading = recent.get(&wanted, || steam.open()).await.unwrap();
        for _ in 0..60 {
            tokio::time::advance(SWEEP).await;
            assert!(recent.sweep());
        }
        drop(downloading);
        tokio::time::advance(KEEP - SWEEP).await;
        assert!(recent.sweep());
        assert_eq!(*recent.get(&wanted, || steam.open()).await.unwrap(), 1);
        tokio::time::advance(KEEP).await;
        assert!(!recent.sweep());
    }
}
