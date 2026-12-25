//! Download settings the user picks in the launcher settings. The frontend
//! keeps them in its preferences store (src/lib/settings/preferences.ts) and hands
//! them over with `set_transfer_settings` at startup and on every change;
//! each download reads them when it starts. Until then, and for anything
//! the frontend leaves out, the defaults are what the launcher always did.

use std::{
    num::NonZeroU32,
    sync::{LazyLock, Mutex},
};

use librqbit::limits::{Limits, LimitsConfig};
use serde::Deserialize;

use crate::providers::torrent::{seed::SeedSettings, TorrentClient};

/// How hard a Steam download pushes: how many parts of a depot download
/// side by side, how many chunks at once and from how many servers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SteamSpeed {
    /// For a slow connection or an old drive
    Low,
    #[default]
    Normal,
    /// For a fast connection and a fast drive
    High,
}

/// What a Steam download runs with
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SteamLimits {
    /// Parts of a depot downloaded side by side. steamroom downloads one file
    /// at a time (only its chunks at once), which leaves a depot of many
    /// small files with one chunk downloading at a time; each part is a job
    /// of its own.
    pub jobs: usize,
    /// Chunks downloading at once, over all the jobs of a download
    pub in_flight: usize,
    /// CDN servers chunks go to at once (see providers::steam::pool)
    pub servers: usize,
}

impl SteamLimits {
    /// What the launcher used before the setting existed
    pub const NORMAL: Self = Self {
        jobs: 4,
        in_flight: 16,
        servers: 4,
    };
}

impl SteamSpeed {
    pub fn limits(self) -> SteamLimits {
        match self {
            Self::Low => SteamLimits {
                jobs: 2,
                in_flight: 8,
                servers: 2,
            },
            Self::Normal => SteamLimits::NORMAL,
            Self::High => SteamLimits {
                jobs: 8,
                in_flight: 32,
                servers: 6,
            },
        }
    }
}

/// The torrent client's settings. They apply when the client starts: with
/// the first torrent after a change, once none is running (see
/// providers::torrent).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TorrentSettings {
    /// Share pieces with other peers while downloading
    pub upload: bool,
    /// The port other peers connect to; a random one when not set
    pub port: Option<u16>,
    /// Ask the router to forward that port (UPnP)
    pub upnp: bool,
    /// Find peers through the DHT too, not only through the trackers
    pub dht: bool,
}

impl Default for TorrentSettings {
    /// What the client always did: sharing while downloading, any port, no
    /// UPnP, the DHT on
    fn default() -> Self {
        Self {
            upload: true,
            port: None,
            upnp: false,
            dht: true,
        }
    }
}

/// Speed limits in bytes per second; none by default. Each provider has a
/// download limit of its own: Steam's and HTTP's are kept here
/// (`STEAM_LIMIT`, `HTTP_LIMIT`), the torrent client keeps its own
/// (providers::torrent). They change at once, also for downloads already
/// running.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpeedLimits {
    pub steam: Option<NonZeroU32>,
    pub torrent: Option<NonZeroU32>,
    /// Everything fetched over HTTP: a registry's addresses, what a site's
    /// page hands over and release files
    pub http: Option<NonZeroU32>,
    /// Only torrents upload
    pub upload: Option<NonZeroU32>,
}

/// The settings as the frontend sends them; a missing field keeps its default
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TransferSettings {
    pub steam_speed: SteamSpeed,
    pub torrent: TorrentSettings,
    pub limits: SpeedLimits,
    /// Seeding once a torrent finished (providers::torrent::seed); off by default
    pub seed: SeedSettings,
}

/// A token bucket for received bytes (librqbit's, over governor). Its burst
/// is one second at the limit, and asking for more than that at once fails,
/// so bytes are taken in slices of at most `SLICE`.
pub(crate) struct DownloadLimit(Limits);

const SLICE: u32 = 64 * 1024;

impl DownloadLimit {
    fn new() -> Self {
        Self(Limits::new(LimitsConfig::default()))
    }

    /// A new limit starts with a full bucket; the same one keeps its own
    fn set(&self, bps: Option<NonZeroU32>) {
        if self.0.get_download_bps() != bps {
            self.0.set_download_bps(bps);
        }
    }

    /// Waits until `bytes` more fit under the limit; at once without one
    async fn take(&self, bytes: usize) {
        let mut left = bytes as u64;
        while left > 0 {
            let Some(bps) = self.0.get_download_bps() else {
                return;
            };
            let slice = left.min(u64::from(bps.get().min(SLICE))) as u32;
            // Only fails when the limit dropped below the slice meanwhile;
            // that slice then goes through
            let _ = self
                .0
                .prepare_for_download(NonZeroU32::new(slice).expect("left > 0"))
                .await;
            left -= u64::from(slice);
        }
    }
}

static STEAM_LIMIT: LazyLock<DownloadLimit> = LazyLock::new(DownloadLimit::new);
static HTTP_LIMIT: LazyLock<DownloadLimit> = LazyLock::new(DownloadLimit::new);

/// Sets Steam's download limit without the command (for network tests)
#[cfg(test)]
pub(crate) fn set_steam_limit(bps: Option<NonZeroU32>) {
    STEAM_LIMIT.set(bps);
}

/// Holds a Steam download back until `bytes` it received fit under the
/// user's limit for Steam
pub(crate) async fn throttle_steam(bytes: usize) {
    STEAM_LIMIT.take(bytes).await;
}

/// Holds an HTTP download back until `bytes` it received fit under the
/// user's limit for HTTP
pub(crate) async fn throttle_http(bytes: usize) {
    HTTP_LIMIT.take(bytes).await;
}

/// The settings downloads start with
#[derive(Default)]
pub struct Transfer(Mutex<TransferSettings>);

impl Transfer {
    pub fn get(&self) -> TransferSettings {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn set(&self, settings: TransferSettings) {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = settings;
    }
}

/// Takes the download settings the user picked. Downloads already running
/// keep what they started with, but for the speed limits, which change at
/// once.
#[tauri::command]
pub fn set_transfer_settings(
    state: tauri::State<'_, Transfer>,
    client: tauri::State<'_, TorrentClient>,
    settings: TransferSettings,
) {
    state.set(settings);
    STEAM_LIMIT.set(settings.limits.steam);
    HTTP_LIMIT.set(settings.limits.http);
    if let Some(session) = client.running() {
        crate::providers::torrent::apply_limits(&session, settings.limits);
    }
    // Seeding turned off, or sharing: what seeds stops now
    if !(settings.seed.enabled && settings.torrent.upload) {
        let seeds = std::sync::Arc::clone(client.seeds());
        tauri::async_runtime::spawn(async move { seeds.stop_all().await });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_what_the_launcher_always_did() {
        let transfer = Transfer::default();
        assert_eq!(transfer.get(), TransferSettings::default());
        assert_eq!(transfer.get().steam_speed.limits(), SteamLimits::NORMAL);
        let torrent = transfer.get().torrent;
        assert!(torrent.upload && torrent.dht && !torrent.upnp);
        assert_eq!(torrent.port, None);
        assert_eq!(
            SteamLimits::NORMAL,
            SteamLimits {
                jobs: 4,
                in_flight: 16,
                servers: 4
            }
        );
    }

    #[test]
    fn reads_what_the_frontend_sends() {
        let settings: TransferSettings =
            serde_json::from_str(r#"{ "steamSpeed": "high" }"#).unwrap();
        assert_eq!(settings.steam_speed, SteamSpeed::High);
        let torrent: TransferSettings = serde_json::from_str(
            r#"{ "torrent": { "upload": false, "port": 6881, "upnp": true, "dht": false } }"#,
        )
        .unwrap();
        assert_eq!(
            torrent.torrent,
            TorrentSettings {
                upload: false,
                port: Some(6881),
                upnp: true,
                dht: false
            }
        );
        // Fields the frontend leaves out keep their default
        let partial: TransferSettings =
            serde_json::from_str(r#"{ "torrent": { "port": null } }"#).unwrap();
        assert_eq!(partial.torrent, TorrentSettings::default());
        let empty: TransferSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, TransferSettings::default());
        assert!(serde_json::from_str::<TransferSettings>(r#"{ "steamSpeed": "max" }"#).is_err());
    }

    #[test]
    fn faster_presets_never_ask_less_of_anything() {
        let [low, normal, high] =
            [SteamSpeed::Low, SteamSpeed::Normal, SteamSpeed::High].map(SteamSpeed::limits);
        for (slower, faster) in [(low, normal), (normal, high)] {
            assert!(slower.jobs < faster.jobs);
            assert!(slower.in_flight < faster.in_flight);
            assert!(slower.servers < faster.servers);
        }
        // Every part can have a chunk under way, and every server one
        for limits in [low, normal, high] {
            assert!(limits.in_flight >= limits.jobs);
            assert!(limits.in_flight >= limits.servers);
            assert!(limits.servers >= 2, "one measured, one to try");
        }
    }

    #[test]
    fn a_new_setting_reaches_the_next_download() {
        let transfer = Transfer::default();
        transfer.set(TransferSettings {
            steam_speed: SteamSpeed::Low,
            ..Default::default()
        });
        assert_eq!(transfer.get().steam_speed.limits().jobs, 2);
    }

    /// The bucket holds a download to the limit, and only with one
    #[tokio::test]
    async fn the_download_limit_holds_received_bytes_back() {
        let limit = DownloadLimit::new();
        let start = std::time::Instant::now();
        limit.take(4 * 1024 * 1024).await;
        assert!(start.elapsed().as_millis() < 100, "no limit, no wait");

        // A full second's worth at once, then two more seconds for the rest
        limit.set(NonZeroU32::new(256 * 1024));
        let start = std::time::Instant::now();
        limit.take(3 * 256 * 1024).await;
        let waited = start.elapsed().as_secs_f64();
        assert!((1.8..3.5).contains(&waited), "waited {waited} s");

        // Below one slice, the slices get smaller instead of failing
        limit.set(NonZeroU32::new(20 * 1024));
        let start = std::time::Instant::now();
        limit.take(40 * 1024).await;
        let waited = start.elapsed().as_secs_f64();
        assert!((0.8..2.5).contains(&waited), "waited {waited} s");
    }

    #[test]
    fn speed_limits_are_off_until_set() {
        let none: TransferSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(none.limits, SpeedLimits::default());
        let set: TransferSettings =
            serde_json::from_str(r#"{ "limits": { "steam": 1048576, "upload": 524288 } }"#)
                .unwrap();
        assert_eq!(set.limits.steam, NonZeroU32::new(1_048_576));
        assert_eq!(set.limits.upload, NonZeroU32::new(524_288));
        // Each provider's is its own
        assert_eq!((set.limits.torrent, set.limits.http), (None, None));
        // 0 is no limit to the frontend, which leaves it out instead
        assert!(serde_json::from_str::<SpeedLimits>(r#"{ "http": 0 }"#).is_err());
    }
}
