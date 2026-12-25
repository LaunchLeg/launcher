//! The main window opens as it was left: its size, place and whether it was
//! maximized, kept by tauri-plugin-window-state in the config folder. The
//! very first time it opens as the build says (tauri.conf.json).

use std::fs;

use serde_json::Value;
use tauri::{plugin::TauriPlugin, utils::config::Config, Runtime};
use tauri_plugin_window_state::{Builder, StateFlags, DEFAULT_FILENAME};

use super::app_dirs;

const MAIN: &str = "main";

/// Whether the main window was maximized when it was last left, from what the
/// plugin saved. None when that has no size to go back to: a window that
/// was maximized from the start never had one.
fn left_maximized(saved: &str) -> Option<bool> {
    let saved: Value = serde_json::from_str(saved).ok()?;
    let main = saved.get(MAIN)?;
    let sized = |side: &str| main.get(side)?.as_u64().filter(|length| *length > 0);
    sized("width").and(sized("height"))?;
    main.get("maximized")?.as_bool()
}

/// Has the main window open as it was left, and returns the plugin that keeps
/// how. Before the window opens, and once the app's folders are in place.
pub fn remember<R: Runtime>(config: &mut Config) -> TauriPlugin<R> {
    let left = app_dirs::config_dir(config)
        .and_then(|dir| fs::read_to_string(dir.join(DEFAULT_FILENAME)).ok())
        .and_then(|saved| left_maximized(&saved));
    let plugin = Builder::new()
        .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
        // The windows of download pages are placed on their own
        .with_filter(|label| label == MAIN);
    let Some(maximized) = left else {
        // The plugin would take the maximized size for the window's own
        return plugin.skip_initial_state(MAIN).build();
    };
    // The plugin maximizes a window, but does not undo it everywhere
    for window in &mut config.app.windows {
        if window.label == MAIN && !maximized {
            window.maximized = false;
        }
    }
    plugin.build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_how_the_window_was_left() {
        let saved = |width: u32, maximized: bool| {
            format!(
                r#"{{"main":{{"width":{width},"height":700,"x":1,"y":2,"maximized":{maximized}}}}}"#
            )
        };
        assert_eq!(left_maximized(&saved(900, false)), Some(false));
        assert_eq!(left_maximized(&saved(900, true)), Some(true));
        // Maximized since the first start
        assert_eq!(left_maximized(&saved(0, true)), None);
        assert_eq!(left_maximized("{}"), None);
        assert_eq!(left_maximized("not json"), None);
    }
}
