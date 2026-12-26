//! WebKitGTK's way of drawing on Linux. With NVIDIA's own driver on Wayland
//! its DMABUF renderer can break the Wayland protocol, and GDK then ends the
//! launcher as it starts ("Error 71 (Protocol error) dispatching to Wayland
//! display"). There the launcher starts without that renderer.

use std::ffi::OsStr;
use std::path::Path;

const DISABLE_DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
/// There while NVIDIA's own driver is loaded; nouveau doesn't have it
const NVIDIA_DRIVER: &str = "/proc/driver/nvidia/version";

/// Before GTK starts and before any other thread does, as it sets an
/// environment variable. One the player set stays as it is.
pub fn avoid_wayland_crash() {
    if std::env::var_os(DISABLE_DMABUF).is_none()
        && on_wayland(
            std::env::var_os("WAYLAND_DISPLAY").as_deref(),
            std::env::var_os("XDG_SESSION_TYPE").as_deref(),
        )
        && Path::new(NVIDIA_DRIVER).exists()
    {
        std::env::set_var(DISABLE_DMABUF, "1");
    }
}

fn on_wayland(display: Option<&OsStr>, session: Option<&OsStr>) -> bool {
    display.is_some_and(|display| !display.is_empty())
        || session.is_some_and(|session| session == "wayland")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_a_wayland_session() {
        let on = |display: Option<&str>, session: Option<&str>| {
            on_wayland(display.map(OsStr::new), session.map(OsStr::new))
        };
        assert!(on(Some("wayland-0"), None));
        assert!(on(None, Some("wayland")));
        assert!(!on(Some(""), Some("x11")));
        assert!(!on(None, None));
    }
}
