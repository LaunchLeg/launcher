//! How long games are played. The page asks for a game to be watched once it
//! started (src/components/providers/running.tsx) and adds up what comes
//! back; the backend counts, as a hidden window's page barely runs its timers.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;

use super::process::{game_ended, GameFile};
use super::watch::GameWatcher;

/// How often the time played so far is sent, so quitting the launcher during
/// a game loses a minute at most
const REPORT_EVERY: Duration = Duration::from_secs(60);
/// The most one look adds. A longer gap is the computer asleep, not a game
/// being played.
const LONGEST_STEP: Duration = Duration::from_secs(20);

/// What a watched game was played since the last report
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayReport {
    pub seconds: u64,
    /// The game is over and nothing more comes
    pub ended: bool,
}

type Reports = Arc<Mutex<HashMap<String, Channel<PlayReport>>>>;

/// The games being watched, by the key the page gives them, and where each
/// one's reports go
#[derive(Default)]
pub struct PlayWatches(Reports);

/// Adds up the time a game was seen running
#[derive(Default)]
struct Tally {
    playing: bool,
    unreported: Duration,
}

impl Tally {
    /// What a look found, `step` after the one before. Time counts between
    /// two looks that both saw the game.
    fn look(&mut self, running: bool, step: Duration) {
        if self.playing && running {
            self.unreported += step.min(LONGEST_STEP);
        }
        self.playing = running;
    }

    /// The whole seconds not reported yet; what is left of one stays
    fn take(&mut self) -> u64 {
        let seconds = self.unreported.as_secs();
        self.unreported -= Duration::from_secs(seconds);
        seconds
    }
}

/// Watches the game in `dir` until it ends and sends how long it was played,
/// every minute and at the end. A game watched already stays watched once;
/// its reports then go to the new channel (the page was reloaded).
#[tauri::command]
pub fn watch_play(
    watcher: tauri::State<'_, GameWatcher>,
    watches: tauri::State<'_, PlayWatches>,
    key: String,
    dir: String,
    executable: String,
    // For a game a tool opens, its file (see GameFile)
    file: Option<String>,
    channel: Channel<PlayReport>,
) {
    let reports = watches.0.clone();
    {
        let Ok(mut watched) = reports.lock() else {
            return;
        };
        if watched.insert(key.clone(), channel).is_some() {
            return;
        }
    }
    let mut looks = watcher.follow(GameFile::new(dir, executable, file));
    tauri::async_runtime::spawn(async move {
        let send = |report: PlayReport| {
            if let Ok(watched) = reports.lock() {
                if let Some(channel) = watched.get(&key) {
                    let _ = channel.send(report);
                }
            }
        };
        let started = Instant::now();
        let mut looked = started;
        let mut seen = false;
        let mut tally = Tally::default();
        while let Some(running) = looks.next().await {
            tally.look(running, looked.elapsed());
            looked = Instant::now();
            seen |= running;
            if game_ended(seen, running, started.elapsed()) {
                break;
            }
            if tally.unreported >= REPORT_EVERY {
                send(PlayReport {
                    seconds: tally.take(),
                    ended: false,
                });
            }
        }
        send(PlayReport {
            seconds: tally.take(),
            ended: true,
        });
        if let Ok(mut watched) = reports.lock() {
            watched.remove(&key);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::watch::WATCH_EVERY;
    use super::*;

    #[test]
    fn counts_the_time_between_looks_that_saw_the_game() {
        let step = Duration::from_millis(5_500);
        let mut tally = Tally::default();
        // Not there yet, then first seen: nothing to count
        tally.look(false, step);
        tally.look(true, step);
        assert_eq!(tally.take(), 0);
        tally.look(true, step);
        assert_eq!(tally.take(), 5);
        // The half second left over counts with the next
        tally.look(true, step);
        assert_eq!(tally.take(), 6);
        // It ended somewhere in between
        tally.look(false, step);
        assert_eq!(tally.take(), 0);
    }

    #[test]
    fn a_sleeping_computer_plays_nothing() {
        let mut tally = Tally::default();
        tally.look(true, WATCH_EVERY);
        tally.look(true, Duration::from_secs(8 * 3600));
        assert_eq!(tally.take(), LONGEST_STEP.as_secs());
    }
}
