//! Opt-in seeding: with the setting on (see download::settings), a torrent
//! that finished downloading stays in the launcher's torrent client and
//! shares with other peers, until it shared its size times the ratio, the
//! time is up, or anything is about to change the folder it is in. Nothing
//! seeds across runs: the client keeps no state on disk.
//!
//! A seeding torrent reads its pieces from disk without checking them again,
//! so its files must not change under it. (It doesn't lock them: librqbit
//! opens them so that they can be deleted, also on Windows.) Everything that writes into an
//! instance folder calls `stop_in` first (downloads, patches, scripts, local
//! mods, file removal, uninstall); the frontend does before a game starts.
//! An unpacked torrent never seeds (its archives are gone), nor does one
//! that left out some of its files (their placeholders are removed).

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use librqbit::{api::TorrentIdOrHash, dht::Id20, ManagedTorrent, Session};
use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::providers::torrent::TorrentClient;

/// How often a seeding torrent is checked against its limits
const CHECK_EVERY: Duration = if cfg!(test) {
    Duration::from_millis(200)
} else {
    Duration::from_secs(5)
};

/// When a finished torrent stops seeding, as the user set it
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SeedSettings {
    pub enabled: bool,
    /// Stop once it shared its size times this
    pub ratio: f64,
    /// Stop after this many minutes, at the latest
    pub minutes: u32,
}

impl Default for SeedSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            ratio: 1.0,
            minutes: 60,
        }
    }
}

impl SeedSettings {
    /// Whether a seed that shared `uploaded` of `size` bytes in `elapsed` is
    /// done
    fn reached(&self, uploaded: u64, size: u64, elapsed: Duration) -> bool {
        uploaded as f64 >= size as f64 * self.ratio
            || elapsed >= Duration::from_secs(u64::from(self.minutes) * 60)
    }
}

/// A torrent seeding in the client
struct Seed {
    session: Arc<Session>,
    handle: Arc<ManagedTorrent>,
    info_hash: Id20,
    /// The instance folder, canonical
    root: PathBuf,
    name: String,
    started: Instant,
    rules: SeedSettings,
}

/// What the Downloads page shows of a seed
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SeedInfo {
    pub dir: String,
    pub name: String,
    pub size: u64,
    pub uploaded: u64,
    /// Bytes per second now
    pub upload_rate: u64,
    /// The ratio it stops at, and the seconds left until it stops anyway
    pub ratio: f64,
    pub seconds_left: u64,
}

/// The seeds, by torrent id. Whoever takes a seed out of the list (under its
/// lock) takes it out of the client too, so it is deleted exactly once, and
/// a stop returns only once its files are closed.
#[derive(Default)]
pub struct Seeds(Mutex<Vec<(usize, Seed)>>);

impl Seeds {
    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<(usize, Seed)>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn take(&self, pick: impl Fn(usize, &Seed) -> bool) -> Vec<(usize, Seed)> {
        let mut seeds = self.lock();
        let (taken, kept) = seeds.drain(..).partition(|(id, seed)| pick(*id, seed));
        *seeds = kept;
        taken
    }

    fn is_empty(&self) -> bool {
        self.lock().is_empty()
    }

    /// Stops every seed in the instance folder `dir`, in a folder inside it
    /// or holding it. Returns how many stopped.
    pub(crate) async fn stop_in(&self, dir: &Path) -> usize {
        if self.is_empty() {
            return 0;
        }
        // A folder that isn't there has nothing seeding in it
        let Ok(dir) = std::fs::canonicalize(dir) else {
            return 0;
        };
        end(self.take(|_, seed| seed.root.starts_with(&dir) || dir.starts_with(&seed.root))).await
    }

    /// Stops the seed of the torrent `info_hash`, so it can be added again
    pub(crate) async fn stop_torrent(&self, info_hash: Id20) -> usize {
        end(self.take(|_, seed| seed.info_hash == info_hash)).await
    }

    /// Stops every seed
    pub(crate) async fn stop_all(&self) -> usize {
        end(self.take(|_, _| true)).await
    }

    pub(crate) fn list(&self) -> Vec<SeedInfo> {
        self.lock()
            .iter()
            .map(|(_, seed)| {
                let stats = seed.handle.stats();
                let limit = Duration::from_secs(u64::from(seed.rules.minutes) * 60);
                SeedInfo {
                    dir: seed.root.to_string_lossy().into_owned(),
                    name: seed.name.clone(),
                    size: stats.total_bytes,
                    uploaded: stats.uploaded_bytes,
                    upload_rate: stats.live.map_or(0, |live| live.upload_speed.as_bytes()),
                    ratio: seed.rules.ratio,
                    seconds_left: limit.saturating_sub(seed.started.elapsed()).as_secs(),
                }
            })
            .collect()
    }

    /// Keeps the finished torrent `id` seeding until `rules` say it's done
    pub(crate) fn start(
        self: &Arc<Self>,
        session: Arc<Session>,
        id: usize,
        handle: Arc<ManagedTorrent>,
        root: PathBuf,
        name: String,
        rules: SeedSettings,
    ) {
        let info_hash = handle.info_hash();
        self.lock().push((
            id,
            Seed {
                session,
                handle,
                info_hash,
                root,
                name,
                started: Instant::now(),
                rules,
            },
        ));
        let seeds = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(CHECK_EVERY).await;
                let done = {
                    let list = seeds.lock();
                    let Some((_, seed)) = list.iter().find(|(seed_id, _)| *seed_id == id) else {
                        // Stopped by someone else
                        return;
                    };
                    let stats = seed.handle.stats();
                    stats.error.is_some()
                        || seed.rules.reached(
                            stats.uploaded_bytes,
                            stats.total_bytes,
                            seed.started.elapsed(),
                        )
                };
                if done {
                    end(seeds.take(|seed_id, _| seed_id == id)).await;
                    return;
                }
            }
        });
    }
}

/// Takes the seeds out of the client, which closes their files
async fn end(taken: Vec<(usize, Seed)>) -> usize {
    let count = taken.len();
    for (id, seed) in taken {
        let Seed {
            session, handle, ..
        } = seed;
        drop(handle);
        if let Err(error) = session.delete(TorrentIdOrHash::Id(id), false).await {
            eprintln!("Removing a seeding torrent failed: {error:#}");
        }
    }
    count
}

/// Stops what seeds in the instance folder `dir`, before something writes
/// there. Quick when nothing seeds.
pub(crate) async fn stop_in(app: &tauri::AppHandle, dir: &str) {
    app.state::<TorrentClient>()
        .seeds()
        .stop_in(Path::new(dir))
        .await;
}

/// Stops what seeds in the instance folder `dir`; the frontend calls it
/// before a game starts, and the Downloads page's Stop
#[tauri::command]
pub async fn stop_seeding(
    client: tauri::State<'_, TorrentClient>,
    dir: String,
) -> Result<usize, ()> {
    Ok(client.seeds().stop_in(Path::new(&dir)).await)
}

/// What seeds now, for the Downloads page
#[tauri::command]
pub fn list_seeding(client: tauri::State<'_, TorrentClient>) -> Vec<SeedInfo> {
    client.seeds().list()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::torrent::testing::*;
    use crate::{
        files::confine::{instance_root, tests::scratch},
        providers::torrent::Request,
    };
    use tokio::sync::watch;

    #[test]
    fn a_seed_stops_at_its_ratio_or_its_time() {
        let rules = SeedSettings {
            enabled: true,
            ratio: 1.5,
            minutes: 10,
        };
        let minute = Duration::from_secs(60);
        assert!(!rules.reached(0, 100, minute));
        assert!(!rules.reached(149, 100, minute));
        assert!(rules.reached(150, 100, minute));
        assert!(rules.reached(0, 100, minute * 10));
        // Off by default, at a ratio of 1 or an hour
        let default = SeedSettings::default();
        assert!(!default.enabled);
        assert!(default.reached(100, 100, minute));
        assert!(default.reached(0, 100, minute * 60));
    }

    fn seeding(root: &Path, files: Option<Vec<String>>, seeds: &Arc<Seeds>) -> Request {
        Request {
            seeds: Arc::clone(seeds),
            seed: Some(SeedSettings {
                enabled: true,
                ..SeedSettings::default()
            }),
            ..request(root, files)
        }
    }

    fn torrents_in(session: &Session) -> usize {
        session.with_torrents(|torrents| torrents.count())
    }

    /// With seeding on, a finished torrent stays in the client until stopped,
    /// and then lets go of its files
    #[tokio::test(flavor = "multi_thread")]
    async fn a_finished_torrent_seeds_until_stopped() {
        let dir = scratch("torrent-seeding");
        let content = write_content(&dir);
        let (_seeder, torrent, peer) = seed(&dir, &content).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let seeds = Arc::new(Seeds::default());

        let (_cancel_tx, mut cancel) = watch::channel(false);
        let request = seeding(&root, None, &seeds);
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(&leecher, torrent, peer, request, &mut cancel),
        )
        .await
        .expect("download timed out")
        .unwrap();

        let listed = seeds.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].size, 4 * 1024 * 1024 + 3 + 6);
        assert_eq!(torrents_in(&leecher), 1);
        // Another folder: it keeps seeding
        assert_eq!(seeds.stop_in(&dir.join("leecher")).await, 0);
        assert_eq!(seeds.list().len(), 1);

        // Stopped from a folder inside the instance, as a patch would
        assert_eq!(seeds.stop_in(&root.join("bin")).await, 1);
        assert!(seeds.list().is_empty());
        assert_eq!(torrents_in(&leecher), 0);
        // Its files are free again
        std::fs::remove_dir_all(&root).unwrap();
        leecher.stop().await;
    }

    /// The client holds one copy of a torrent: one seeding elsewhere stops
    /// when it downloads again, instead of failing as busy
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_downloads_again_while_it_seeds_elsewhere() {
        let dir = scratch("torrent-seed-again");
        let content = write_content(&dir);
        let (_seeder, torrent, peer) = seed(&dir, &content).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let first = instance_root(dir.join("first").to_str().unwrap()).unwrap();
        let second = instance_root(dir.join("second").to_str().unwrap()).unwrap();
        let seeds = Arc::new(Seeds::default());

        let (_cancel_tx, mut cancel) = watch::channel(false);
        for root in [&first, &second] {
            let request = seeding(root, None, &seeds);
            tokio::time::timeout(
                Duration::from_secs(60),
                leech(&leecher, torrent.clone(), peer, request, &mut cancel),
            )
            .await
            .expect("download timed out")
            .unwrap();
        }
        let listed = seeds.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(Path::new(&listed[0].dir), second);
        assert_eq!(torrents_in(&leecher), 1);
        // The first copy is free
        std::fs::remove_dir_all(&first).unwrap();
        assert_eq!(seeds.stop_all().await, 1);
        leecher.stop().await;
    }

    /// One that left files out never seeds: their placeholders are removed
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_with_files_left_out_does_not_seed() {
        let dir = scratch("torrent-seed-some");
        let content = write_content(&dir);
        let (_seeder, torrent, peer) = seed(&dir, &content).await;
        let leecher = local_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let seeds = Arc::new(Seeds::default());

        let (_cancel_tx, mut cancel) = watch::channel(false);
        let request = seeding(&root, Some(vec!["game.exe".to_string()]), &seeds);
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(&leecher, torrent, peer, request, &mut cancel),
        )
        .await
        .expect("download timed out")
        .unwrap();
        assert!(seeds.list().is_empty());
        assert_eq!(torrents_in(&leecher), 0);
        leecher.stop().await;
    }

    /// A seed shares with other peers, and leaves the client by itself once
    /// it shared enough
    #[tokio::test(flavor = "multi_thread")]
    async fn a_seed_shares_and_stops_at_its_ratio() {
        let dir = scratch("torrent-seed-shares");
        let content = write_content(&dir);
        let (seeder, torrent, peer) = seed(&dir, &content).await;
        let (leecher, from_seed) = listening_session(&dir.join("leecher")).await;
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let seeds = Arc::new(Seeds::default());

        let (_cancel_tx, mut cancel) = watch::channel(false);
        // More than one copy: the seed stops the moment it gets there, which
        // cuts off whoever still downloads from it, so the peer that is to
        // get all of it must not be the one to reach it
        let seeding_request = Request {
            seed: Some(SeedSettings {
                enabled: true,
                ratio: 1.5,
                minutes: 60,
            }),
            ..seeding(&root, None, &seeds)
        };
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(
                &leecher,
                torrent.clone(),
                peer,
                seeding_request,
                &mut cancel,
            ),
        )
        .await
        .expect("download timed out")
        .unwrap();
        assert_eq!(seeds.list().len(), 1);
        // Only the launcher's copy is left to download from
        seeder.stop().await;

        let other = local_session(&dir.join("other")).await;
        let elsewhere = instance_root(dir.join("elsewhere").to_str().unwrap()).unwrap();
        tokio::time::timeout(
            Duration::from_secs(60),
            leech(
                &other,
                torrent.clone(),
                from_seed,
                request(&elsewhere, None),
                &mut cancel,
            ),
        )
        .await
        .expect("download from the seed timed out")
        .unwrap();
        assert_eq!(
            std::fs::read(elsewhere.join("bin/game.dll")).unwrap(),
            std::fs::read(content.join("bin/game.dll")).unwrap()
        );
        // One copy shared: not there yet
        assert_eq!(seeds.list().len(), 1);

        // Halfway through the next one it stops by itself, so that download
        // may never finish
        let last = local_session(&dir.join("last")).await;
        let cut_off = instance_root(dir.join("cut-off").to_str().unwrap()).unwrap();
        let stopped = async {
            while !seeds.list().is_empty() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        let download = async {
            let _ = leech(
                &last,
                torrent,
                from_seed,
                request(&cut_off, None),
                &mut cancel,
            )
            .await;
            std::future::pending::<()>().await;
        };
        tokio::time::timeout(Duration::from_secs(60), async {
            tokio::select! {
                () = stopped => {}
                () = download => {}
            }
        })
        .await
        .expect("still seeding");
        // Off the list a moment before it is out of the client
        let start = Instant::now();
        while torrents_in(&leecher) > 0 {
            assert!(start.elapsed() < Duration::from_secs(10), "still there");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        last.stop().await;
        other.stop().await;
        leecher.stop().await;
    }
}
