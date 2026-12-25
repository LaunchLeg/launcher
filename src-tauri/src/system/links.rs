use std::sync::atomic::{AtomicBool, Ordering};

use tauri_plugin_deep_link::DeepLinkExt;

/// Whether the link that started the launcher was handed out already
#[derive(Default)]
pub struct StartLinkTaken(AtomicBool);

/// The `<scheme>://` link (BRAND_SCHEME) the launcher was started with, once per run.
///
/// The deep-link plugin keeps returning that link (or the latest one) for as
/// long as the launcher runs, so a page reload (in development, say) would
/// otherwise act on it again: open the page again, or start the game again.
/// Links that arrive while running come through the plugin's event instead.
#[tauri::command]
pub fn take_start_link(
    app: tauri::AppHandle,
    taken: tauri::State<'_, StartLinkTaken>,
) -> Vec<String> {
    if taken.0.swap(true, Ordering::SeqCst) {
        return Vec::new();
    }
    app.deep_link()
        .get_current()
        .ok()
        .flatten()
        .unwrap_or_default()
        .into_iter()
        .map(|url| url.to_string())
        .collect()
}
