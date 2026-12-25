//! The one watcher of running games. It looks at the process list every few
//! seconds and tells everyone who asked: the page, for what each instance
//! shows (src/components/providers/running.tsx), and the backend's own
//! followers of a single game: its play time (`playtime`), the hidden window
//! (system::background) and the Discord activity (system::presence).
//!
//! It looks often while a game is followed or the main window can be seen. A
//! launcher sitting in the tray looks only now and then, to count the play
//! time of a game started outside it. Whatever is about to touch a game's
//! files does not go by this, but looks for itself (`process::running_games`,
//! `process::game_running`).

use std::collections::HashSet;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::sync::Notify;

use super::process::{scan, GameFile, GameTarget, ProcessScanner};

/// How often the watcher looks
pub(crate) const WATCH_EVERY: Duration = Duration::from_secs(2);
/// How often it does while the window is hidden and no game is followed
const REST_EVERY: Duration = Duration::from_secs(15);

/// The page's list of games, and where the keys of the running ones go
#[derive(Clone)]
struct Library {
    games: Vec<(String, GameFile)>,
    running: Channel<Vec<String>>,
}

#[derive(Clone)]
struct Follower {
    game: GameFile,
    looks: UnboundedSender<bool>,
}

#[derive(Default)]
struct Watched {
    library: Option<Library>,
    followers: Vec<Follower>,
}

#[derive(Default)]
struct Shared {
    watched: Mutex<Watched>,
    /// Has the watcher look at once
    wake: Notify,
}

#[derive(Default, Clone)]
pub struct GameWatcher(Arc<Shared>);

/// What the watcher saw of one game. Dropping it ends the following.
pub(crate) struct Looks(UnboundedReceiver<bool>);

impl Looks {
    /// Whether the game ran at the next look. One that failed is left out:
    /// it says nothing about the game.
    pub async fn next(&mut self) -> Option<bool> {
        self.0.recv().await
    }
}

/// Everyone to tell about one look. Who asks while it is under way waits for
/// the next: this one may have started before their game did.
struct Round {
    library: Option<Library>,
    followers: Vec<Follower>,
}

impl Round {
    /// The games to look for, each once
    fn games(&self) -> Vec<GameFile> {
        let mut seen = HashSet::new();
        self.followers
            .iter()
            .map(|follower| &follower.game)
            .chain(
                self.library
                    .iter()
                    .flat_map(|library| library.games.iter().map(|(_, game)| game)),
            )
            .filter(|game| seen.insert(*game))
            .cloned()
            .collect()
    }

    fn tell(self, running: &HashSet<GameFile>) {
        for follower in self.followers {
            let _ = follower.looks.send(running.contains(&follower.game));
        }
        if let Some(library) = self.library {
            let keys = library
                .games
                .into_iter()
                .filter(|(_, game)| running.contains(game))
                .map(|(key, _)| key)
                .collect();
            let _ = library.running.send(keys);
        }
    }
}

impl GameWatcher {
    fn watched(&self) -> MutexGuard<'_, Watched> {
        self.0
            .watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Follows a game, from a look right away on
    pub(crate) fn follow(&self, game: GameFile) -> Looks {
        let (looks, seen) = unbounded_channel();
        self.watched().followers.push(Follower { game, looks });
        self.0.wake.notify_one();
        Looks(seen)
    }

    /// Looks once, when there is someone to look for, and returns whether it
    /// did. A followed game is always worth a look; for the page's list alone
    /// `page_due` decides.
    pub(super) async fn look<S, F>(&self, page_due: impl FnOnce() -> bool, scan: S) -> bool
    where
        S: FnOnce(Vec<GameFile>) -> F,
        F: Future<Output = Result<HashSet<GameFile>, String>>,
    {
        let round = {
            let mut watched = self.watched();
            watched
                .followers
                .retain(|follower| !follower.looks.is_closed());
            Round {
                library: watched.library.clone(),
                followers: watched.followers.clone(),
            }
        };
        if round.followers.is_empty() && (round.library.is_none() || !page_due()) {
            return false;
        }
        // A scan that failed says nothing: the next one tries again
        if let Ok(running) = scan(round.games()).await {
            round.tell(&running);
        }
        true
    }
}

/// Whether the page's list is worth a look, `since` the last one
fn page_due(since: Duration, visible: impl FnOnce() -> bool) -> bool {
    since >= REST_EVERY || visible()
}

/// Whether the main window is on the screen: not minimized or in the tray
fn window_visible<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window("main").is_some_and(|window| {
        window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false)
    })
}

/// At startup: the watcher, which runs as long as the launcher does
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let watcher = app.state::<GameWatcher>().inner().clone();
    let scanner = app.state::<ProcessScanner>().inner().clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut looked = Instant::now();
        loop {
            let did = watcher
                .look(
                    || page_due(looked.elapsed(), || window_visible(&app)),
                    |games| scan(scanner.clone(), games),
                )
                .await;
            if did {
                looked = Instant::now();
            }
            tokio::select! {
                () = tokio::time::sleep(WATCH_EVERY) => {}
                () = watcher.0.wake.notified() => {}
            }
        }
    });
}

/// Sends the keys of the running games among `targets` after every look, the
/// first of them right away. Replaces the list given before, along with where
/// its answers went: the page calls it again when its games change or it
/// wants to know now.
#[tauri::command]
pub fn watch_games(
    watcher: State<'_, GameWatcher>,
    targets: Vec<GameTarget>,
    channel: Channel<Vec<String>>,
) {
    watcher.watched().library = Some(Library {
        games: targets.into_iter().map(GameTarget::split).collect(),
        running: channel,
    });
    watcher.0.wake.notify_one();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(name: &str) -> GameFile {
        GameFile {
            dir: format!("/games/{name}"),
            executable: "game.exe".into(),
            file: None,
        }
    }

    fn follow(watcher: &GameWatcher, name: &str) -> Looks {
        let game = game(name);
        watcher.follow(game)
    }

    /// Sets the page's list; what it is told ends up in the returned one
    fn library(watcher: &GameWatcher, names: &[&str]) -> Arc<Mutex<Vec<String>>> {
        let told = Arc::new(Mutex::new(Vec::new()));
        let sent = told.clone();
        watcher.watched().library = Some(Library {
            games: names
                .iter()
                .map(|name| (name.to_string(), game(name)))
                .collect(),
            running: Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                    sent.lock().unwrap().push(json);
                }
                Ok(())
            }),
        });
        told
    }

    fn told(list: &Arc<Mutex<Vec<String>>>) -> Vec<String> {
        std::mem::take(&mut *list.lock().unwrap())
    }

    /// One look that finds `running`; returns the games each scan was for
    async fn look(watcher: &GameWatcher, page_due: bool, running: &[&str]) -> Vec<Vec<GameFile>> {
        let scans = Mutex::new(Vec::new());
        let found = running.iter().map(|name| game(name)).collect();
        watcher
            .look(
                || page_due,
                |games| {
                    scans.lock().unwrap().push(games);
                    async { Ok(found) }
                },
            )
            .await;
        scans.into_inner().unwrap()
    }

    #[tokio::test]
    async fn one_scan_answers_everyone() {
        let watcher = GameWatcher::default();
        let page = library(&watcher, &["a", "b"]);
        let mut time = follow(&watcher, "a");
        let mut window = follow(&watcher, "a");
        let mut discord = follow(&watcher, "c");
        assert_eq!(
            look(&watcher, true, &["a"]).await,
            vec![vec![game("a"), game("c"), game("b")]]
        );
        assert_eq!(time.next().await, Some(true));
        assert_eq!(window.next().await, Some(true));
        assert_eq!(discord.next().await, Some(false));
        assert_eq!(told(&page), vec![r#"["a"]"#]);
    }

    #[tokio::test]
    async fn rests_with_no_game_followed_until_the_page_is_due() {
        let watcher = GameWatcher::default();
        assert!(look(&watcher, true, &[]).await.is_empty());
        let page = library(&watcher, &["a"]);
        assert!(look(&watcher, false, &["a"]).await.is_empty());
        assert!(told(&page).is_empty());

        // A followed game keeps it looking, and the page hears of it too
        let followed = follow(&watcher, "a");
        assert_eq!(look(&watcher, false, &["a"]).await.len(), 1);
        assert_eq!(told(&page), vec![r#"["a"]"#]);
        // No longer followed
        drop(followed);
        assert!(look(&watcher, false, &["a"]).await.is_empty());
    }

    #[test]
    fn a_hidden_page_is_due_now_and_then() {
        assert!(page_due(WATCH_EVERY, || true));
        assert!(!page_due(WATCH_EVERY, || false));
        assert!(page_due(REST_EVERY, || false));
    }

    #[tokio::test]
    async fn a_failed_scan_tells_nobody() {
        let watcher = GameWatcher::default();
        let page = library(&watcher, &["a"]);
        let mut looks = follow(&watcher, "a");
        watcher
            .look(|| true, |_| async { Err("failed".to_string()) })
            .await;
        assert!(looks.0.try_recv().is_err());
        assert!(told(&page).is_empty());
        // Still followed
        look(&watcher, true, &["a"]).await;
        assert_eq!(looks.next().await, Some(true));
    }

    #[tokio::test]
    async fn the_pages_list_does_not_end_a_following() {
        let watcher = GameWatcher::default();
        library(&watcher, &["a"]);
        let mut looks = follow(&watcher, "a");
        // The page reloads: its list is empty until the library is read
        let page = library(&watcher, &[]);
        look(&watcher, false, &["a"]).await;
        assert_eq!(looks.next().await, Some(true));
        assert_eq!(told(&page), vec!["[]"]);
    }

    #[tokio::test]
    async fn who_asks_during_a_look_waits_for_the_next() {
        let watcher = GameWatcher::default();
        let before = library(&watcher, &["a"]);
        let mut first = follow(&watcher, "a");
        let mut late = None;
        let mut after = None;
        watcher
            .look(
                || true,
                |_| {
                    late = Some(follow(&watcher, "a"));
                    after = Some(library(&watcher, &["a"]));
                    async { Ok(HashSet::new()) }
                },
            )
            .await;
        let (mut late, after) = (late.unwrap(), after.unwrap());
        assert_eq!(first.next().await, Some(false));
        assert!(late.0.try_recv().is_err());
        assert_eq!(told(&before), vec!["[]"]);
        assert!(told(&after).is_empty());

        look(&watcher, true, &["a"]).await;
        assert_eq!(late.next().await, Some(true));
        assert_eq!(told(&after), vec![r#"["a"]"#]);
        assert!(told(&before).is_empty());
    }
}
