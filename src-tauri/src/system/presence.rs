//! The user's Discord activity ("Rich Presence"): while a game runs, its icon
//! with the brand's logo in the corner and the time played; otherwise the
//! brand's name and logo and a "browsing apps" line. Either reads "Playing
//! <game or brand>", in place of the Discord application's name
//! (BRAND_DISCORD_CLIENT_ID, see .env.example), so brands may share one
//! application: each has its own logo asset (BRAND_DISCORD_LOGO). A build
//! without one shows nothing.
//!
//! One thread talks to Discord over its local pipe, so a command never waits
//! on it. It connects while there is something to show, sends the activity
//! when it changed, and repeats it now and then: that is how it learns that
//! Discord quit, and shows the activity again once Discord is back.
//!
//! The setting is in the preferences store the frontend writes
//! (src/lib/settings/preferences.ts), on unless turned off. The activity's
//! texts are English whatever the display language: others read them.

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_store::StoreExt;

use crate::launch::process::{game_ended, GameFile};
use crate::launch::watch::GameWatcher;
use crate::registry::assets::kept_url;

const CLIENT_ID: Option<&str> = option_env!("BRAND_DISCORD_CLIENT_ID");
const LOGO: Option<&str> = option_env!("BRAND_DISCORD_LOGO");

const PREFERENCES: &str = "preferences.json";
const SETTING: &str = "discordActivity";

/// The least time between two activities sent; a change sooner waits
const MIN_GAP: Duration = Duration::from_secs(4);
/// How often an unchanged activity is sent again, to notice Discord quitting
const KEEP_ALIVE: Duration = Duration::from_secs(30);
/// How long to wait before connecting again, at first and at most
const RETRY_FIRST: Duration = Duration::from_secs(5);
const RETRY_MOST: Duration = Duration::from_secs(60);

/// Discord's bounds for the activity's texts, in characters
const TEXT_MIN: usize = 2;
const TEXT_MAX: usize = 128;
/// The longest image address Discord takes, and the longest asset name
const IMAGE_MAX: usize = 256;
const ASSET_MAX: usize = 32;
/// The longest button address Discord takes
const BUTTON_URL_MAX: usize = 512;

/// The game watched last; an older watcher ends when a newer one starts
static WATCHED: AtomicU64 = AtomicU64::new(0);

/// What the activity says while no game runs
const IDLE: &str = "Browsing apps";
/// Under a game's name, before the brand's: "Playing via LaunchLeg"
const PLAYING_VIA: &str = "Playing via";
/// The buttons to the app's website and Discord server
const WEBSITE: &str = "Website";
const DISCORD: &str = "Discord";

/// The game being played, as the frontend launched it
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDetails {
    app_id: String,
    app_name: String,
    /// The app's `icon` and `logo` as the page has them: an https address, a
    /// kept copy's address or a path the launcher serves
    icon: Option<String>,
    logo: Option<String>,
    website: Option<String>,
    discord: Option<String>,
    /// Where the game runs from, to notice it ending
    dir: String,
    executable: String,
    /// For a game a tool opens, its file (see GameFile)
    #[serde(default)]
    file: Option<String>,
}

/// A game being shown
struct Game {
    watch: u64,
    app_name: String,
    /// An https address Discord fetches; the brand's logo without one
    image: Option<String>,
    /// For a built-in app, whose images are the launcher's own: the art asset
    /// of the Discord application named after it, tried before the brand's
    /// logo (see `app_asset`)
    asset: Option<String>,
    website: Option<String>,
    discord: Option<String>,
    /// When it was launched, in seconds since 1970, for the time played
    started: u64,
}

/// What should be shown, which the thread talking to Discord follows
#[derive(Default)]
struct Desired {
    enabled: bool,
    game: Option<Game>,
}

struct Shared {
    desired: Mutex<Desired>,
    wake: Mutex<Sender<()>>,
}

impl Shared {
    fn desired(&self) -> MutexGuard<'_, Desired> {
        self.desired
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Has the thread look at what is desired now
    fn wake(&self) {
        if let Ok(wake) = self.wake.lock() {
            let _ = wake.send(());
        }
    }
}

/// The managed state; empty in a build without a Discord application
#[derive(Default)]
pub struct Presence(Option<Arc<Shared>>);

fn client_id() -> Option<&'static str> {
    CLIENT_ID.filter(|id| !id.is_empty())
}

fn logo() -> &'static str {
    LOGO.filter(|logo| !logo.is_empty()).unwrap_or("logo")
}

/// The saved setting; on when it was never set
fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.store(PREFERENCES)
        .ok()
        .and_then(|store| store.get(SETTING))
        .and_then(|value| value.as_bool())
        .unwrap_or(true)
}

/// At startup: the thread talking to Discord, in a build that has a Discord
/// application. Showing the idle activity starts at once when the setting is
/// on.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let Some(client_id) = client_id() else {
        app.manage(Presence::default());
        return;
    };
    let brand = app.config().product_name.clone().unwrap_or_default();
    let (wake, woken) = mpsc::channel();
    let shared = Arc::new(Shared {
        desired: Mutex::new(Desired {
            enabled: enabled(app),
            ..Desired::default()
        }),
        wake: Mutex::new(wake),
    });
    let thread_shared = shared.clone();
    let started = std::thread::Builder::new()
        .name("discord-presence".into())
        .spawn(move || run(&thread_shared, &woken, client_id, &brand));
    if let Err(err) = started {
        eprintln!("The Discord activity could not start: {err}");
        app.manage(Presence::default());
        return;
    }
    app.manage(Presence(Some(shared)));
}

/// Called by the frontend after the setting changed
#[tauri::command]
pub fn presence_sync(presence: State<'_, Presence>, enabled: bool) {
    let Some(shared) = &presence.0 else {
        return;
    };
    shared.desired().enabled = enabled;
    shared.wake();
}

/// A game was launched: shown until it ends, or another one is launched.
/// Returns what names this launch for `presence_game_ended`.
#[tauri::command]
pub fn presence_game(
    app: AppHandle,
    presence: State<'_, Presence>,
    watcher: State<'_, GameWatcher>,
    game: GameDetails,
) -> u64 {
    let Some(shared) = &presence.0 else {
        return 0;
    };
    let watch = WATCHED.fetch_add(1, Ordering::SeqCst) + 1;
    let image = game_image(&app, &game);
    let asset = app_asset(&game);
    shared.desired().game = Some(Game {
        watch,
        app_name: game.app_name,
        image,
        asset,
        website: game.website,
        discord: game.discord,
        started: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs()),
    });
    shared.wake();

    let shared = shared.clone();
    let mut looks = watcher.follow(GameFile::new(game.dir, game.executable, game.file));
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let mut seen = false;
        while let Some(running) = looks.next().await {
            if WATCHED.load(Ordering::SeqCst) != watch {
                return;
            }
            seen |= running;
            if game_ended(seen, running, started.elapsed()) {
                break;
            }
        }
        end_game(&shared, watch);
    });
    watch
}

/// The game of launch `watch` failed: back to the idle activity now, unless
/// another game was launched since
#[tauri::command]
pub fn presence_game_ended(presence: State<'_, Presence>, watch: u64) {
    let Some(shared) = &presence.0 else {
        return;
    };
    // Its watcher ends too
    let _ = WATCHED.compare_exchange(watch, watch + 1, Ordering::SeqCst, Ordering::SeqCst);
    end_game(shared, watch);
}

/// Stops showing the game, when it is still the one `watch` was for
fn end_game(shared: &Shared, watch: u64) {
    {
        let mut desired = shared.desired();
        if desired.game.as_ref().is_none_or(|game| game.watch != watch) {
            return;
        }
        desired.game = None;
    }
    shared.wake();
}

/// The game's picture for Discord, which fetches it itself: the app's `icon`,
/// else its `logo`, when it has an https address. A kept copy stands for the
/// address it was fetched from.
fn game_image<R: Runtime>(app: &AppHandle<R>, game: &GameDetails) -> Option<String> {
    [("icon", &game.icon), ("logo", &game.logo)]
        .into_iter()
        .find_map(|(key, value)| {
            let value = value.as_deref()?;
            if is_https(value) {
                return Some(value.to_string()).filter(|url| discord_image(url));
            }
            // A path the launcher serves is not on the web
            if value.starts_with('/') {
                return None;
            }
            kept_url(app, &game.app_id, key).filter(|url| discord_image(url))
        })
}

/// The art asset a built-in app's picture is uploaded as: its id with every
/// other character than a letter or digit as `_`, like `example_game`. Only
/// for an app whose images are paths the launcher serves, which Discord can't
/// fetch; whether the asset is there shows in Discord's answer.
fn app_asset(game: &GameDetails) -> Option<String> {
    let builtin = [&game.icon, &game.logo]
        .into_iter()
        .any(|value| value.as_deref().is_some_and(|value| value.starts_with('/')));
    builtin.then(|| asset_name(&game.app_id))
}

fn asset_name(app_id: &str) -> String {
    app_id
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .take(ASSET_MAX)
        .collect()
}

fn is_https(value: &str) -> bool {
    value.starts_with("https://")
}

/// Whether Discord can show the image at `url`: an https address short
/// enough, and not an SVG, which it doesn't draw
fn discord_image(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    is_https(url) && url.len() <= IMAGE_MAX && !path.to_ascii_lowercase().ends_with(".svg")
}

/// A text as Discord takes it: too short is left out, too long is cut
fn fit(text: &str) -> Option<String> {
    let text = text.trim();
    let count = text.chars().count();
    if count < TEXT_MIN {
        return None;
    }
    if count <= TEXT_MAX {
        return Some(text.to_string());
    }
    let cut: String = text.chars().take(TEXT_MAX - 3).collect();
    Some(format!("{}...", cut.trim_end()))
}

/// The activity to show, as Discord's SET_ACTIVITY takes it; none to show
/// nothing. `missing` are the art assets Discord said it doesn't have.
fn activity(desired: &Desired, brand: &str, missing: &HashSet<String>) -> Option<Value> {
    if !desired.enabled {
        return None;
    }
    let logo = logo();
    // "Playing <name>", in the heading and the member list: the game's or the
    // brand's name rather than the application's, which brands may share.
    // Discord takes no other kind of activity from an app that would read
    // better while browsing, such as a custom status.
    let mut activity = json!({ "type": 0, "status_display_type": 0 });
    let Some(game) = &desired.game else {
        // No game: the brand's name and logo, what the user does, and no time
        if let Some(brand) = fit(brand) {
            activity["name"] = brand.as_str().into();
            activity["assets"] = json!({ "large_image": logo, "large_text": brand });
        } else {
            activity["assets"] = json!({ "large_image": logo });
        }
        activity["details"] = IDLE.into();
        return Some(activity);
    };

    if let Some(name) = fit(&game.app_name) {
        activity["name"] = name.into();
    }
    // Under the game's name: what it is played with
    if let Some(via) = fit(brand).and_then(|brand| fit(&format!("{PLAYING_VIA} {brand}"))) {
        activity["details"] = via.into();
    }
    activity["timestamps"] = json!({ "start": game.started });

    let mut assets = json!({});
    let picture = game.image.as_ref().or(game
        .asset
        .as_ref()
        .filter(|asset| !missing.contains(*asset)));
    match picture {
        Some(image) => {
            assets["large_image"] = image.as_str().into();
            assets["small_image"] = logo.into();
            if let Some(brand) = fit(brand) {
                assets["small_text"] = brand.into();
            }
        }
        // No picture of the game: the logo alone
        None => assets["large_image"] = logo.into(),
    }
    if let Some(name) = fit(&game.app_name) {
        assets["large_text"] = name.into();
    }
    activity["assets"] = assets;

    let buttons: Vec<Value> = [(WEBSITE, &game.website), (DISCORD, &game.discord)]
        .into_iter()
        .filter_map(|(label, url)| {
            let url = url
                .as_deref()
                .filter(|url| is_https(url) && url.len() <= BUTTON_URL_MAX)?;
            Some(json!({ "label": label, "url": url }))
        })
        .collect();
    if !buttons.is_empty() {
        activity["buttons"] = buttons.into();
    }
    Some(activity)
}

/// The thread talking to Discord. It connects only while there is something
/// to show, and ends with the app.
fn run(shared: &Shared, woken: &Receiver<()>, client_id: &str, brand: &str) {
    let mut client: Option<DiscordIpcClient> = None;
    // What Discord shows, as far as this connection knows; unknown at first
    let mut shown: Option<Option<Value>> = None;
    let mut last_sent: Option<Instant> = None;
    let mut retry_at = Instant::now();
    let mut retry_wait = RETRY_FIRST;
    // Art assets Discord said it doesn't have; the brand's logo shows instead
    let mut missing = HashSet::new();
    loop {
        let wanted = activity(&shared.desired(), brand, &missing);
        let now = Instant::now();
        let mut wait = KEEP_ALIVE;

        if client.is_none() && wanted.is_some() {
            if now >= retry_at {
                let mut connecting = DiscordIpcClient::new(client_id);
                match connecting.connect() {
                    Ok(()) => {
                        client = Some(connecting);
                        shown = None;
                    }
                    // Discord isn't running: try again later, less often
                    Err(_) => {
                        retry_at = now + retry_wait;
                        retry_wait = (retry_wait * 2).min(RETRY_MOST);
                    }
                }
            }
            if client.is_none() {
                wait = retry_at.saturating_duration_since(now);
            }
        }

        if let Some(connected) = client.as_mut() {
            let since = last_sent.map(|sent| now.duration_since(sent));
            let changed = shown.as_ref() != Some(&wanted);
            let stale = wanted.is_some() && since.is_none_or(|since| since >= KEEP_ALIVE);
            if (changed || stale) && since.is_some_and(|since| since < MIN_GAP) {
                wait = MIN_GAP - since.unwrap_or_default();
            } else if changed || stale {
                last_sent = Some(now);
                match send(connected, wanted.as_ref()) {
                    // Only an activity that got through calms the retries: a
                    // connection Discord drops at once is tried less often too
                    Ok(answer) => {
                        retry_wait = RETRY_FIRST;
                        // A built-in app's asset that isn't uploaded showed no
                        // picture: the brand's logo goes in its place at once
                        if let Some(asset) = dropped_asset(wanted.as_ref(), &answer) {
                            missing.insert(asset);
                            last_sent = None;
                            wait = Duration::ZERO;
                        }
                        shown = Some(wanted);
                    }
                    // Discord quit: connect again once there is something to show
                    Err(err) => {
                        eprintln!("The Discord activity was not shown: {err}");
                        let _ = connected.close();
                        client = None;
                        shown = None;
                        retry_at = now + retry_wait;
                        wait = retry_wait;
                        retry_wait = (retry_wait * 2).min(RETRY_MOST);
                    }
                }
            }
        }

        match woken.recv_timeout(wait.max(Duration::from_millis(50))) {
            Ok(()) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        // Many changes at once are one update
        while woken.try_recv().is_ok() {}
    }
}

/// Sends the activity, or clears it, and reads Discord's answer: the activity
/// as Discord keeps it, or null. An activity Discord refused counts as sent,
/// so it isn't sent again and again.
fn send(client: &mut DiscordIpcClient, activity: Option<&Value>) -> Result<Value, String> {
    static NONCE: AtomicU64 = AtomicU64::new(0);
    let nonce = NONCE.fetch_add(1, Ordering::Relaxed).to_string();
    let command = json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": std::process::id(), "activity": activity },
        "nonce": nonce,
    });
    client.send(command, 1).map_err(|err| err.to_string())?;
    let (opcode, answer) = client.recv().map_err(|err| err.to_string())?;
    // 2: Discord closed the connection
    if opcode == 2 {
        return Err(format!("closed by Discord: {answer}"));
    }
    if answer.get("evt").and_then(Value::as_str) == Some("ERROR") {
        eprintln!("Discord refused the activity: {}", answer["data"]);
        return Ok(Value::Null);
    }
    Ok(answer.get("data").cloned().unwrap_or(Value::Null))
}

/// The art asset the activity sent as its picture when Discord's answer has
/// no picture: Discord leaves out an asset the application doesn't have.
/// Addresses and the brand's logo don't count, as nothing replaces them.
fn dropped_asset(sent: Option<&Value>, answer: &Value) -> Option<String> {
    let image = sent?.get("assets")?.get("large_image")?.as_str()?;
    if is_https(image) || image == logo() || !answer.is_object() {
        return None;
    }
    let kept = answer
        .get("assets")
        .and_then(|assets| assets.get("large_image"));
    kept.is_none_or(Value::is_null).then(|| image.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(image: Option<&str>) -> Game {
        Game {
            watch: 1,
            app_name: "SCP: Secret Laboratory".into(),
            image: image.map(Into::into),
            asset: None,
            website: Some("https://example.com".into()),
            discord: Some("https://discord.gg/example".into()),
            started: 1_700_000_000,
        }
    }

    fn desired(game: Option<Game>) -> Desired {
        Desired {
            enabled: true,
            game,
        }
    }

    #[test]
    fn nothing_is_shown_when_turned_off() {
        let mut off = desired(Some(game(None)));
        off.enabled = false;
        assert_eq!(activity(&off, "LaunchLeg", &HashSet::new()), None);
    }

    #[test]
    fn idle_shows_the_logo_without_a_timer() {
        let shown = activity(&desired(None), "LaunchLeg", &HashSet::new()).unwrap();
        assert_eq!(shown["type"], 0);
        assert_eq!(shown["name"], "LaunchLeg");
        assert_eq!(shown["status_display_type"], 0);
        assert_eq!(shown["details"], "Browsing apps");
        assert_eq!(shown["assets"]["large_image"], logo());
        assert_eq!(shown["assets"]["large_text"], "LaunchLeg");
        assert!(shown.get("timestamps").is_none());
        assert!(shown["assets"].get("small_image").is_none());
    }

    #[test]
    fn a_game_shows_its_icon_with_the_logo_and_the_time_played() {
        let shown = activity(
            &desired(Some(game(Some("https://cdn.example/icon.png")))),
            "LaunchLeg",
            &HashSet::new(),
        )
        .unwrap();
        assert_eq!(shown["name"], "SCP: Secret Laboratory");
        assert_eq!(shown["details"], "Playing via LaunchLeg");
        assert!(shown.get("state").is_none());
        assert_eq!(shown["status_display_type"], 0);
        assert_eq!(shown["timestamps"]["start"], 1_700_000_000);
        assert_eq!(
            shown["assets"]["large_image"],
            "https://cdn.example/icon.png"
        );
        assert_eq!(shown["assets"]["small_image"], logo());
        assert_eq!(shown["assets"]["small_text"], "LaunchLeg");
        assert_eq!(shown["buttons"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn a_game_without_an_icon_shows_the_logo_alone() {
        let shown = activity(&desired(Some(game(None))), "LaunchLeg", &HashSet::new()).unwrap();
        assert_eq!(shown["assets"]["large_image"], logo());
        assert!(shown["assets"].get("small_image").is_none());
        assert_eq!(shown["timestamps"]["start"], 1_700_000_000);
    }

    #[test]
    fn buttons_need_an_https_address() {
        let mut playing = game(None);
        playing.website = Some("http://example.com".into());
        let shown = activity(&desired(Some(playing)), "LaunchLeg", &HashSet::new()).unwrap();
        let buttons = shown["buttons"].as_array().unwrap();
        assert_eq!(buttons.len(), 1);
        assert_eq!(buttons[0]["label"], DISCORD);
    }

    #[test]
    fn a_builtin_app_shows_its_asset_until_discord_says_it_has_none() {
        let mut playing = game(None);
        playing.asset = Some("example_game".into());
        let wanted = desired(Some(playing));
        let shown = activity(&wanted, "LaunchLeg", &HashSet::new()).unwrap();
        assert_eq!(shown["assets"]["large_image"], "example_game");
        assert_eq!(shown["assets"]["small_image"], logo());

        // Discord's answer leaves out an asset it doesn't have
        let answer = json!({ "assets": { "large_text": "Counter Strike" } });
        let dropped = dropped_asset(Some(&shown), &answer);
        assert_eq!(dropped.as_deref(), Some("example_game"));
        let missing = HashSet::from(["example_game".to_string()]);
        let shown = activity(&wanted, "LaunchLeg", &missing).unwrap();
        assert_eq!(shown["assets"]["large_image"], logo());
        assert!(shown["assets"].get("small_image").is_none());

        // One it has comes back as its id
        let kept = json!({ "assets": { "large_image": "1580250079044833432" } });
        let shown = activity(&wanted, "LaunchLeg", &HashSet::new()).unwrap();
        assert_eq!(dropped_asset(Some(&shown), &kept), None);
        // A refusal says nothing about the asset
        assert_eq!(dropped_asset(Some(&shown), &Value::Null), None);
    }

    #[test]
    fn assets_are_named_after_the_app_id() {
        assert_eq!(asset_name("example.game"), "example_game");
        assert_eq!(asset_name("Example.Game.server"), "example_game_server");
        assert_eq!(asset_name(&"x".repeat(40)).len(), ASSET_MAX);
    }

    #[test]
    fn discord_gets_only_images_it_can_show() {
        assert!(discord_image("https://cdn.example/icon.png"));
        assert!(discord_image("https://cdn.example/icon.webp?v=2"));
        assert!(!discord_image("http://cdn.example/icon.png"));
        assert!(!discord_image("https://cdn.example/logo.SVG"));
        assert!(!discord_image("https://cdn.example/logo.svg?v=2"));
        let long = format!("https://cdn.example/{}.png", "x".repeat(IMAGE_MAX));
        assert!(!discord_image(&long));
    }

    #[test]
    fn texts_fit_discords_bounds() {
        assert_eq!(fit("A"), None);
        assert_eq!(fit("  AB "), Some("AB".into()));
        let long = "x".repeat(200);
        let cut = fit(&long).unwrap();
        assert_eq!(cut.chars().count(), TEXT_MAX);
        assert!(cut.ends_with("..."));
    }
}
