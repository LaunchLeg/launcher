//! Running in the background: with the launcher setting on, closing the main
//! window hides it, downloads keep going and a tray icon brings it back or
//! quits. The page adds items of its own to the tray's menu (the games played
//! last, pausing downloads) and hears of a click on one. The setting lives in the preferences store the frontend writes
//! (src/lib/settings/preferences.ts); the tray is there exactly while it is on, so
//! closing hides the window only when there is a way back. Clicking one of
//! the launcher's notifications (src/lib/system/notify.ts) brings the window back
//! too.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use serde::Deserialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_store::StoreExt;

use crate::launch::process::{game_ended, GameFile};
use crate::launch::watch::GameWatcher;

const PREFERENCES: &str = "preferences.json";
const SETTING: &str = "runInBackground";
const TRAY_ID: &str = "main";
const OPEN_ID: &str = "tray-open";
const QUIT_ID: &str = "tray-quit";
/// Before the id of an item the page added
const PAGE_ID: &str = "tray-page:";
/// Tells the page that one of its items was clicked, with the item's id
const TRAY_EVENT: &str = "tray-item";

/// Shows the main window, hidden or minimized, and brings it to the front
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The saved setting; off when it was never set or cannot be read
fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.store(PREFERENCES)
        .ok()
        .and_then(|store| store.get(SETTING))
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

/// The tray's menu, in the display language
#[derive(Deserialize)]
pub struct TrayMenu {
    open: String,
    quit: String,
    /// The page's own items, in groups a line sets apart
    groups: Vec<Vec<TrayItem>>,
}

#[derive(Deserialize)]
struct TrayItem {
    id: String,
    label: String,
}

/// A name as a menu shows it: a single & would underline the letter after it
fn menu_label(name: &str) -> String {
    name.replace('&', "&&")
}

fn build_menu<R: Runtime>(app: &AppHandle<R>, texts: &TrayMenu) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;
    let add = |id: &str, label: &str| {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)
    };
    add(OPEN_ID, &texts.open)?;
    for group in texts.groups.iter().filter(|group| !group.is_empty()) {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        for item in group {
            add(&format!("{PAGE_ID}{}", item.id), &menu_label(&item.label))?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    add(QUIT_ID, &texts.quit)?;
    Ok(menu)
}

/// Whether the system can show a tray icon. On Linux the tray needs the
/// AppIndicator library, and building one without it panics; the libraries
/// are the ones it loads (libappindicator-sys).
#[cfg(target_os = "linux")]
fn tray_supported() -> bool {
    static SUPPORTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        [
            "libayatana-appindicator3.so.1",
            "libappindicator3.so.1",
            "libayatana-appindicator3.so",
            "libappindicator3.so",
        ]
        .iter()
        // SAFETY: the same libraries the tray itself loads
        .any(|name| unsafe { libloading::Library::new(name) }.is_ok())
    })
}

#[cfg(not(target_os = "linux"))]
fn tray_supported() -> bool {
    true
}

/// Adds or removes the tray icon to match the saved setting. The menu's
/// labels come from the frontend, in the display language; English until then.
fn sync<R: Runtime>(app: &AppHandle<R>, texts: &TrayMenu) -> tauri::Result<()> {
    if !enabled(app) {
        app.remove_tray_by_id(TRAY_ID);
        return Ok(());
    }
    if !tray_supported() {
        return Err(tauri::Error::Io(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "no AppIndicator library for the tray icon",
        )));
    }
    let menu = build_menu(app, texts)?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        return tray.set_menu(Some(menu));
    }
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        // The window comes back on a click; the menu is for a right click.
        // Linux sends no click events, so there it is the menu's Open.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN_ID => show_main(app),
            QUIT_ID if !ask_to_quit(app) => app.exit(0),
            id => {
                if let Some(id) = id.strip_prefix(PAGE_ID) {
                    let _ = app.emit_to("main", TRAY_EVENT, id);
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    // The brand's name, so a dev build reads apart from an installed one
    if let Some(name) = &app.config().product_name {
        tray = tray.tooltip(name);
    }
    tray.build(app)?;
    Ok(())
}

/// At startup: the tray icon from the setting as saved, and a click on a
/// notification showing the window. Windows reports that click only while the
/// toast is on screen, not from the Action Center. True when the icon is there.
pub fn init<R: Runtime>(app: &AppHandle<R>) -> bool {
    let texts = TrayMenu {
        open: "Open".into(),
        quit: "Quit".into(),
        groups: Vec::new(),
    };
    if let Err(err) = sync(app, &texts) {
        eprintln!("The tray icon could not be shown: {err}");
    }
    let handle = app.clone();
    let _ = app.notification().on_action(move |_| show_main(&handle));
    app.tray_by_id(TRAY_ID).is_some()
}

/// The latest hide; an older watcher ends when a newer one starts
static HIDDEN: AtomicU64 = AtomicU64::new(0);

/// Gets the main window out of the way while the game in `dir` runs (the
/// "when a game starts" setting, see src/lib/launch/window.ts): hidden when
/// `to_tray` asks for it and the tray icon is there to bring it back,
/// minimized otherwise. It comes back once the game ended. The backend
/// watches, as a hidden window's page barely runs its timers.
#[tauri::command]
pub fn hide_main(
    app: AppHandle,
    watcher: tauri::State<'_, GameWatcher>,
    to_tray: bool,
    dir: String,
    executable: String,
    // For a game a tool opens, its file (see GameFile)
    file: Option<String>,
) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if to_tray && app.tray_by_id(TRAY_ID).is_some() {
        let _ = window.hide();
    } else {
        let _ = window.minimize();
    }
    let hide = HIDDEN.fetch_add(1, Ordering::SeqCst) + 1;
    let mut looks = watcher.follow(GameFile::new(dir, executable, file));
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let mut seen = false;
        while let Some(running) = looks.next().await {
            if HIDDEN.load(Ordering::SeqCst) != hide {
                return;
            }
            seen |= running;
            if game_ended(seen, running, started.elapsed()) {
                break;
            }
        }
        if HIDDEN.load(Ordering::SeqCst) == hide {
            show_main(&app);
        }
    });
}

/// Brings the window back now: the game failed or ended before the watcher
/// would see it. Ends that watcher.
#[tauri::command]
pub fn restore_main(app: AppHandle) {
    HIDDEN.fetch_add(1, Ordering::SeqCst);
    show_main(&app);
}

/// What to ask before quitting, in the display language
#[derive(Clone, Deserialize)]
pub struct QuitQuestion {
    title: String,
    text: String,
    quit: String,
    stay: String,
}

/// Set while quitting would stop downloads or changes to a game's files
static QUIT_QUESTION: Mutex<Option<QuitQuestion>> = Mutex::new(None);
static ASKING: AtomicBool = AtomicBool::new(false);

/// Called by the frontend when the work quitting would stop starts and ends
#[tauri::command]
pub fn set_quit_question(question: Option<QuitQuestion>) {
    if let Ok(mut current) = QUIT_QUESTION.lock() {
        *current = question;
    }
}

/// Asks before quitting while that would stop something, and quits on a yes.
/// False when there is nothing to ask. A system window, as the main one may
/// be hidden.
fn ask_to_quit<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(question) = QUIT_QUESTION.lock().ok().and_then(|now| now.clone()) else {
        return false;
    };
    if ASKING.swap(true, Ordering::SeqCst) {
        return true;
    }
    let handle = app.clone();
    app.dialog()
        .message(question.text)
        .title(question.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            question.quit,
            question.stay,
        ))
        .show(move |quit| {
            ASKING.store(false, Ordering::SeqCst);
            if quit {
                handle.exit(0);
            }
        });
    true
}

/// Called by the frontend after the setting, the display language or its own
/// items changed
#[tauri::command]
pub fn sync_tray(app: AppHandle, menu: TrayMenu) -> Result<(), String> {
    sync(&app, &menu).map_err(|err| err.to_string())
}

/// Closing the main window hides it while the tray icon is there to bring it
/// back; without one (the setting is off, or the system has no tray) it closes
/// and the launcher quits, once the user agreed to stop what still runs
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        let app = window.app_handle();
        if window.label() != "main" {
            return;
        }
        if app.tray_by_id(TRAY_ID).is_some() && enabled(app) {
            api.prevent_close();
            let _ = window.hide();
        } else if ask_to_quit(app) {
            api.prevent_close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_keeps_its_ampersand() {
        assert_eq!(menu_label("Ratchet & Clank"), "Ratchet && Clank");
    }
}
