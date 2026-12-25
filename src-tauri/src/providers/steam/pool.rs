//! Which CDN server the next chunk comes from.
//!
//! steamroom's pool sends chunks to every server in turn, a far or busy one as
//! often as the best. This one sends them to the few that turn out fastest:
//! - Chunks go to a few servers at once (`active`, from the Steam speed
//!   setting: see download::settings), each to the one that would get
//!   through what it already has soonest, so faster servers get more.
//! - Each server's speed is measured on the chunks it sends. The fastest
//!   measured ones fill all but one place; the last goes to a server not yet
//!   measured, in the order Steam ranked them (see `servers`), until every
//!   server has been tried. Slower ones drop out as faster ones are found.
//! - A server that fails rests a while (longer each time in a row, or as long
//!   as its Retry-After asks), and the chunk is tried again elsewhere.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use steamroom::cdn::CdnServer;

/// Chunks a server sends before its speed counts
const MIN_SAMPLES: u32 = 3;
/// Weight of the newest chunk in a server's speed
const SPEED_WEIGHT: f64 = 0.3;

#[derive(Default)]
struct State {
    in_flight: u32,
    failures: u32,
    /// Since the pool's start; rests until then after a failure
    available_after: Duration,
    /// Bytes per second, a moving average
    speed: f64,
    samples: u32,
}

impl State {
    fn measured(&self) -> bool {
        self.samples >= MIN_SAMPLES
    }
}

pub struct ServerPool {
    servers: Vec<CdnServer>,
    /// Servers chunks go to at once
    active: usize,
    state: Mutex<Vec<State>>,
    epoch: Instant,
}

/// A chunk request under way on one server. Dropped without an outcome (the
/// download was cancelled), it only stops counting as under way.
pub struct Lease<'a> {
    pool: &'a ServerPool,
    pub index: usize,
    started: Instant,
    open: bool,
}

impl Lease<'_> {
    pub fn server(&self) -> &CdnServer {
        &self.pool.servers[self.index]
    }

    pub fn succeeded(mut self, bytes: usize) {
        self.open = false;
        let elapsed = self.started.elapsed();
        self.pool.succeeded(self.index, bytes, elapsed);
    }

    pub fn failed(mut self, retry_after: Option<Duration>) {
        self.open = false;
        let now = self.pool.now();
        self.pool.failed_at(self.index, retry_after, now);
    }
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        if self.open {
            let mut state = self.pool.state.lock().unwrap();
            state[self.index].in_flight -= 1;
        }
    }
}

impl ServerPool {
    /// `servers` best first, as Steam ranked them; at least one. Chunks go
    /// to `active` of them at once.
    pub fn new(servers: Vec<CdnServer>, active: usize) -> Self {
        assert!(!servers.is_empty(), "a server pool needs a server");
        assert!(active > 0, "chunks need a server to go to");
        let state = servers.iter().map(|_| State::default()).collect();
        Self {
            servers,
            active,
            state: Mutex::new(state),
            epoch: Instant::now(),
        }
    }

    fn now(&self) -> Duration {
        self.epoch.elapsed()
    }

    /// The server for the next chunk, and how long to wait first (when every
    /// server is resting)
    pub fn pick(&self) -> (Lease<'_>, Duration) {
        let (index, wait) = self.pick_at(self.now());
        let lease = Lease {
            pool: self,
            index,
            started: Instant::now() + wait,
            open: true,
        };
        (lease, wait)
    }

    fn pick_at(&self, now: Duration) -> (usize, Duration) {
        let mut state = self.state.lock().unwrap();
        let available: Vec<usize> = (0..state.len())
            .filter(|&i| state[i].available_after <= now)
            .collect();
        let (index, wait) = if available.is_empty() {
            // Every server rests: the one ready first
            let index = (0..state.len())
                .min_by_key(|&i| state[i].available_after)
                .unwrap_or(0);
            (index, state[index].available_after - now)
        } else {
            let (mut measured, unmeasured): (Vec<usize>, Vec<usize>) =
                available.into_iter().partition(|&i| state[i].measured());
            // Stable: equally fast servers keep Steam's order
            measured.sort_by(|&a, &b| state[b].speed.total_cmp(&state[a].speed));
            // The fastest, and one still to be tried; then whatever is left
            let keep = if unmeasured.is_empty() {
                self.active
            } else {
                self.active - 1
            };
            let mut active: Vec<usize> = measured.iter().take(keep).copied().collect();
            active.extend(unmeasured.iter().copied());
            active.extend(measured.iter().skip(keep).copied());
            active.truncate(self.active);
            // Not yet measured: as fast as the best one so far, so it gets
            // its chunks to be measured on
            let best = measured.first().map_or(1.0, |&i| state[i].speed);
            let speed = |i: usize| {
                let speed = if state[i].measured() {
                    state[i].speed
                } else {
                    best
                };
                speed.max(1.0)
            };
            let busy_for = |i: usize| f64::from(state[i].in_flight + 1) / speed(i);
            let index = active
                .into_iter()
                .min_by(|&a, &b| {
                    busy_for(a)
                        .total_cmp(&busy_for(b))
                        .then(state[a].samples.cmp(&state[b].samples))
                })
                .unwrap_or(0);
            (index, Duration::ZERO)
        };
        state[index].in_flight += 1;
        (index, wait)
    }

    fn succeeded(&self, index: usize, bytes: usize, elapsed: Duration) {
        let mut state = self.state.lock().unwrap();
        let server = &mut state[index];
        server.in_flight -= 1;
        server.failures = 0;
        let speed = bytes as f64 / elapsed.as_secs_f64().max(0.001);
        server.speed = if server.samples == 0 {
            speed
        } else {
            SPEED_WEIGHT * speed + (1.0 - SPEED_WEIGHT) * server.speed
        };
        server.samples += 1;
    }

    fn failed_at(&self, index: usize, retry_after: Option<Duration>, now: Duration) {
        let mut state = self.state.lock().unwrap();
        let server = &mut state[index];
        server.in_flight -= 1;
        server.failures += 1;
        let rest = retry_after
            .unwrap_or_else(|| Duration::from_secs((2u64 << server.failures.min(4)).min(30)));
        server.available_after = now + rest;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::download::settings::{SteamLimits, SteamSpeed};

    const ACTIVE: usize = SteamLimits::NORMAL.servers;

    fn pool(count: usize) -> ServerPool {
        pool_of(count, ACTIVE)
    }

    fn pool_of(count: usize, active: usize) -> ServerPool {
        let servers = (0..count)
            .map(|i| {
                serde_json::from_value(serde_json::json!({
                    "host": format!("server{i}"),
                    "port": 443,
                    "https": true,
                    "vhost": "",
                }))
                .unwrap()
            })
            .collect();
        ServerPool::new(servers, active)
    }

    /// Sends `count` chunks through the pool, each taking as long as the
    /// server's entry in `seconds_per_mb`, and returns how many each server got
    fn run(pool: &ServerPool, seconds_per_mb: &[f64], count: usize) -> Vec<usize> {
        let mut used = vec![0; seconds_per_mb.len()];
        for _ in 0..count {
            let (index, wait) = pool.pick_at(Duration::from_secs(1000));
            assert_eq!(wait, Duration::ZERO);
            used[index] += 1;
            pool.succeeded(
                index,
                1_000_000,
                Duration::from_secs_f64(seconds_per_mb[index]),
            );
        }
        used
    }

    #[test]
    fn spreads_chunks_over_the_first_servers_by_how_busy_they_are() {
        let pool = pool(6);
        let picks: Vec<usize> = (0..ACTIVE * 2)
            .map(|_| pool.pick_at(Duration::ZERO).0)
            .collect();
        // Two rounds over the first ACTIVE servers, none beyond them
        assert_eq!(picks, [0, 1, 2, 3, 0, 1, 2, 3]);
    }

    #[test]
    fn uses_as_many_servers_at_once_as_the_speed_setting_asks() {
        for limits in [SteamSpeed::Low, SteamSpeed::High].map(SteamSpeed::limits) {
            let pool = pool_of(8, limits.servers);
            let picks: Vec<usize> = (0..limits.servers * 2)
                .map(|_| pool.pick_at(Duration::ZERO).0)
                .collect();
            let first: Vec<usize> = (0..limits.servers).collect();
            assert_eq!(picks, [first.clone(), first].concat());
        }
    }

    #[test]
    fn finds_the_fastest_servers_even_when_steam_ranked_them_last() {
        let pool = pool(8);
        // The first four are slow; the last two are fast
        let used = run(&pool, &[4.0, 4.0, 4.0, 4.0, 2.0, 2.0, 0.5, 0.5], 400);
        // Every server was tried
        assert!(used.iter().all(|&n| n >= MIN_SAMPLES as usize), "{used:?}");
        // The fast ones got most of the chunks
        assert!(used[6] + used[7] > 300, "{used:?}");
        assert!(used[0] + used[1] + used[2] + used[3] < 40, "{used:?}");
    }

    #[test]
    fn a_failed_server_rests_and_the_rest_take_over() {
        let pool = pool(2);
        let (first, _) = pool.pick_at(Duration::ZERO);
        pool.failed_at(first, None, Duration::ZERO);
        for _ in 0..5 {
            let (index, wait) = pool.pick_at(Duration::from_secs(1));
            assert_ne!(index, first);
            assert_eq!(wait, Duration::ZERO);
            pool.succeeded(index, 1000, Duration::from_millis(10));
        }
        // Retry-After is honoured; with every server resting, wait for the
        // first one ready
        let (second, _) = pool.pick_at(Duration::from_secs(1));
        pool.failed_at(
            second,
            Some(Duration::from_secs(60)),
            Duration::from_secs(1),
        );
        let (index, wait) = pool.pick_at(Duration::from_secs(2));
        assert_eq!(index, first);
        assert_eq!(wait, Duration::from_secs(2));
    }

    #[test]
    fn chunks_under_way_at_once_share_the_active_servers() {
        let pool = pool(8);
        // Measured: server 5 twice as fast as 0, 1 and 2; the rest slow
        run(&pool, &[1.0, 1.0, 1.0, 4.0, 4.0, 0.5, 4.0, 4.0], 200);
        let leases: Vec<_> = (0..16).map(|_| pool.pick().0).collect();
        let mut used = [0; 8];
        for lease in &leases {
            used[lease.index] += 1;
        }
        // Only the active servers, the fastest with the most
        assert_eq!(used.iter().filter(|&&n| n > 0).count(), ACTIVE, "{used:?}");
        assert!(used[5] >= 6, "{used:?}");
        assert!(used[3] + used[4] + used[6] + used[7] == 0, "{used:?}");
        drop(leases);
        let state = pool.state.lock().unwrap();
        assert!(state.iter().all(|server| server.in_flight == 0));
    }

    #[test]
    fn a_dropped_lease_stops_counting_as_busy() {
        let pool = pool(1);
        {
            let (_lease, _) = pool.pick();
        }
        assert_eq!(pool.state.lock().unwrap()[0].in_flight, 0);
    }
}
