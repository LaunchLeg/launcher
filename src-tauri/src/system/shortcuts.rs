//! Shortcuts on the desktop, in the Start menu (the applications menu on
//! Linux) and in the Steam library (see steam_shortcuts.rs) that start an instance: they open the launcher with the instance's
//! `<scheme>://apps/{app}/instances/{instance}/launch` link
//! (src/lib/system/links.ts), as the link handler does, so a shortcut works
//! whether or not the launcher already runs.
//!
//! On Windows a shortcut is a `.lnk` named after the game, written by the
//! shell's own IShellLink. On Linux it is a `.desktop` file named after the
//! app and instance ids, with the game's name inside.
//!
//! Its picture is the app's `icon`, else its `logo`, as the page draws them
//! (src/lib/system/shortcuts.ts hands over the PNGs it drew), kept in the
//! launcher's own folder: `<local data>/shortcuts/<app>-<hash>.ico|png`. The
//! registry's kept copies are replaced when an image changes, which would
//! leave a shortcut without its picture. Named after a hash of the picture, so
//! Windows, which caches icons by path, shows a changed one. Without a picture
//! the launcher's own icon is used.
//!
//! A shortcut counts as this instance's only when it holds the instance's
//! link: a file of the same name the user made is never replaced or removed.

use std::{
    fs,
    path::{Path, PathBuf},
};

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime};

use crate::{
    download::checksum::sha256_hex, error::CommandError, files::confine::is_plain_name,
    registry::assets::write_whole, system::steam_shortcuts,
};

const FAILED: &str = "errors.shortcuts.failed";
const UNSAFE: &str = "errors.shortcuts.unsafe";
const TAKEN: &str = "errors.shortcuts.taken";
const UNSUPPORTED: &str = "errors.shortcuts.unsupported";

/// The most pictures a shortcut takes, and the biggest of them, in pixels
/// and bytes
const MAX_ICONS: usize = 6;
const MAX_ICON_SIZE: u32 = 256;
const MAX_ICON_BYTES: usize = 2 * 1024 * 1024;
/// The longest file name a shortcut gets, in characters, before `.lnk`
const MAX_NAME: usize = 80;

/// Where a shortcut goes
#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Desktop,
    /// The Start menu on Windows, the applications menu on Linux
    Menu,
    /// The Steam library
    Steam,
}

const PLACES: [Place; 3] = [Place::Desktop, Place::Menu, Place::Steam];

/// Which instance a shortcut starts, as the frontend names it
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    app_id: String,
    instance_id: String,
    /// The game's name, shown under the shortcut
    name: String,
    /// The instance's launch link
    link: String,
}

/// A shortcut to make
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortcut {
    #[serde(flatten)]
    target: Target,
    /// Square PNGs of the picture, base64-encoded, at a few sizes; none for
    /// the launcher's own icon
    icons: Vec<String>,
    /// The game's pictures in the Steam library
    #[serde(default)]
    steam_art: steam_shortcuts::Art,
}

/// The scheme of the launcher's links, as the deep-link plugin registers it
fn scheme<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let schemes = app
        .config()
        .plugins
        .0
        .get("deep-link")?
        .get("desktop")?
        .get("schemes")?;
    schemes
        .as_array()
        .and_then(|schemes| schemes.first())
        .unwrap_or(schemes)
        .as_str()
        .map(str::to_string)
}

/// Whether `link` is a launch link of the launcher's own: its scheme, and
/// nothing a command line or a desktop file would read specially
fn is_launch_link(link: &str, scheme: &str) -> bool {
    let Some(rest) = link
        .strip_prefix(scheme)
        .and_then(|rest| rest.strip_prefix("://apps/"))
    else {
        return false;
    };
    rest.ends_with("/launch")
        && rest.contains("/instances/")
        && link.len() <= 1024
        && link
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && !b"\"'`$\\<>|&^!".contains(&byte))
}

fn check<R: Runtime>(app: &AppHandle<R>, target: &Target) -> Result<(), CommandError> {
    let scheme = scheme(app).ok_or(FAILED)?;
    if !is_plain_name(&target.app_id)
        || !is_plain_name(&target.instance_id)
        || !is_launch_link(&target.link, &scheme)
    {
        return Err(UNSAFE.into());
    }
    Ok(())
}

/// The game's name as a Windows file name: without the characters Windows
/// refuses (":" in "SCP: Secret Laboratory"), trailing dots and spaces, and
/// names reserved for devices
#[cfg_attr(not(windows), allow(dead_code))]
fn file_name(name: &str) -> String {
    let kept: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                ' '
            } else {
                c
            }
        })
        .collect();
    let mut name = kept
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_NAME)
        .collect::<String>();
    while name.ends_with(['.', ' ']) {
        name.pop();
    }
    if name.is_empty() {
        return "Game".into();
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        name.insert(0, '_');
    }
    name
}

/// A desktop file's name: the scheme, app and instance, so it is the same
/// whatever the game is called. Desktop file ids take letters, digits, `-`,
/// `_` and `.`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_id(scheme: &str, target: &Target) -> String {
    let id: String = format!("{scheme}-{}-{}", target.app_id, target.instance_id)
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_.".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{id}.desktop")
}

/// Where the shortcut for `target` goes in `place`; a file of its own
/// everywhere but in Steam
#[cfg(windows)]
fn shortcut_path<R: Runtime>(
    _app: &AppHandle<R>,
    target: &Target,
    place: Place,
) -> Option<PathBuf> {
    let dir = match place {
        Place::Desktop => dirs::desktop_dir()?,
        Place::Menu => dirs::data_dir()?
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs"),
        Place::Steam => return None,
    };
    Some(dir.join(format!("{}.lnk", file_name(&target.name))))
}

#[cfg(target_os = "linux")]
fn shortcut_path<R: Runtime>(app: &AppHandle<R>, target: &Target, place: Place) -> Option<PathBuf> {
    let dir = match place {
        Place::Desktop => dirs::desktop_dir()?,
        Place::Menu => dirs::data_dir()?.join("applications"),
        Place::Steam => return None,
    };
    Some(dir.join(desktop_id(&scheme(app)?, target)))
}

#[cfg(not(any(windows, target_os = "linux")))]
fn shortcut_path<R: Runtime>(
    _app: &AppHandle<R>,
    _target: &Target,
    _place: Place,
) -> Option<PathBuf> {
    None
}

/// Whether the file at `path` is a shortcut holding `link`. A `.lnk` keeps
/// its arguments as UTF-16, a desktop file its Exec line as text (with `%`
/// written `%%`).
fn holds_link(path: &Path, link: &str) -> bool {
    let Ok(bytes) = fs::read(path) else {
        return false;
    };
    let utf16: Vec<u8> = link.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let text = link.replace('%', "%%");
    contains(&bytes, &utf16) || contains(&bytes, text.as_bytes())
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty()
        && haystack
            .windows(needle.len())
            .any(|window| window == needle)
}

/// The width and height of a PNG, read from its header
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || !bytes.starts_with(SIGNATURE) || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((width, height))
}

/// The pictures as square PNGs no bigger than a shortcut takes, biggest
/// first, with their sizes
fn decode_icons(icons: &[String]) -> Result<Vec<(u32, Vec<u8>)>, CommandError> {
    if icons.len() > MAX_ICONS {
        return Err(UNSAFE.into());
    }
    let mut decoded = icons
        .iter()
        .map(|icon| {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(icon)
                .map_err(|_| CommandError::new(UNSAFE))?;
            match png_size(&bytes) {
                Some((width, height))
                    if width == height
                        && (1..=MAX_ICON_SIZE).contains(&width)
                        && bytes.len() <= MAX_ICON_BYTES =>
                {
                    Ok((width, bytes))
                }
                _ => Err(CommandError::new(UNSAFE)),
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    decoded.sort_by_key(|icon| std::cmp::Reverse(icon.0));
    decoded.dedup_by_key(|icon| icon.0);
    Ok(decoded)
}

/// An `.ico` holding the PNGs as they are, which Windows reads since Vista
#[cfg_attr(not(windows), allow(dead_code))]
fn ico(icons: &[(u32, Vec<u8>)]) -> Vec<u8> {
    let count = icons.len() as u16;
    let mut out = Vec::new();
    out.extend_from_slice(&[0, 0, 1, 0]);
    out.extend_from_slice(&count.to_le_bytes());
    let mut offset = 6 + 16 * icons.len() as u32;
    for (size, png) in icons {
        // 0 stands for 256
        let side = if *size >= 256 { 0 } else { *size as u8 };
        out.extend_from_slice(&[side, side, 0, 0]);
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&32u16.to_le_bytes());
        out.extend_from_slice(&(png.len() as u32).to_le_bytes());
        out.extend_from_slice(&offset.to_le_bytes());
        offset += png.len() as u32;
    }
    for (_, png) in icons {
        out.extend_from_slice(png);
    }
    out
}

/// Keeps the picture in the launcher's shortcuts folder and returns where:
/// an `.ico` of every size on Windows, the biggest PNG elsewhere
fn keep_icon<R: Runtime>(
    app: &AppHandle<R>,
    app_id: &str,
    icons: &[(u32, Vec<u8>)],
) -> Result<Option<PathBuf>, CommandError> {
    if icons.is_empty() {
        return Ok(None);
    }
    let (bytes, ext) = if cfg!(windows) {
        (ico(icons), "ico")
    } else {
        (icons[0].1.clone(), "png")
    };
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let hash = sha256_hex(hasher);
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| CommandError::new(FAILED))?
        .join("shortcuts");
    fs::create_dir_all(&dir).map_err(|_| CommandError::new(FAILED))?;
    let path = dir.join(format!("{app_id}-{}.{ext}", &hash[..16]));
    if !path.is_file() {
        write_whole(&path, &bytes).map_err(|_| CommandError::new(FAILED))?;
    }
    Ok(Some(path))
}

/// What a shortcut starts, and the system at sign-in: the launcher itself, or on Linux the AppImage it
/// runs from, since the launcher's own file is in a folder that goes away
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
pub(super) fn launcher_exe<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, CommandError> {
    #[cfg(target_os = "linux")]
    if let Some(appimage) = app.env().appimage {
        return Ok(appimage.into());
    }
    own_exe()
}

/// The launcher's file as a plain path. Tauri's is canonical, which on
/// Windows is a `\\?\C:\...` path the shell refuses in a shortcut.
fn own_exe() -> Result<PathBuf, CommandError> {
    tauri::utils::platform::current_exe()
        .map(|exe| dunce::simplified(&exe).to_path_buf())
        .map_err(|_| CommandError::new(FAILED))
}

#[cfg(windows)]
fn write_shortcut(
    path: &Path,
    exe: &Path,
    target: &Target,
    icon: Option<&Path>,
) -> Result<(), CommandError> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

    let write = || -> windows::core::Result<()> {
        // SAFETY: plain COM calls on an object this thread created
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&HSTRING::from(exe.as_os_str()))?;
            link.SetArguments(&HSTRING::from(target.link.as_str()))?;
            if let Some(dir) = exe.parent() {
                link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str()))?;
            }
            link.SetDescription(&HSTRING::from(target.name.as_str()))?;
            link.SetIconLocation(&HSTRING::from(icon.unwrap_or(exe).as_os_str()), 0)?;
            link.cast::<IPersistFile>()?
                .Save(&HSTRING::from(path.as_os_str()), true)
        }
    };
    // SAFETY: each successful initialization is undone on this thread
    let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
    let written = write();
    if initialized {
        // SAFETY: balances the CoInitializeEx above
        unsafe { CoUninitialize() };
    }
    written.map_err(|err| {
        eprintln!("A shortcut could not be written: {err}");
        CommandError::new(FAILED)
    })
}

/// A value of a desktop file's string type: backslashes and line breaks
/// escaped
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn desktop_string(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect::<String>()
        .replace('\\', "\\\\")
        .replace('\n', "\\n")
        .replace('\t', "\\t")
}

/// One argument of a desktop file's Exec line: quoted, with what is special
/// inside quotes escaped, then as a string value, with `%` doubled so it is
/// not read as a field code
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn exec_arg(arg: &str) -> String {
    let mut quoted = String::from("\"");
    for c in arg.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    quoted.push('"');
    desktop_string(&quoted).replace('%', "%%")
}

/// The desktop file that starts `target`
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_entry(exe: &Path, target: &Target, icon: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nVersion=1.0\nName={}\nExec={} {}\nIcon={}\nTerminal=false\nCategories=Game;\n",
        desktop_string(&target.name),
        exec_arg(&exe.to_string_lossy()),
        exec_arg(&target.link),
        desktop_string(icon),
    )
}

#[cfg(target_os = "linux")]
fn write_shortcut(
    path: &Path,
    exe: &Path,
    target: &Target,
    icon: Option<&Path>,
) -> Result<(), CommandError> {
    use std::os::unix::fs::PermissionsExt;

    // Without a picture, the icon the launcher's package installs, named
    // after its program
    let icon = match icon {
        Some(icon) => icon.to_string_lossy().into_owned(),
        None => tauri::utils::platform::current_exe()
            .ok()
            .and_then(|exe| Some(exe.file_stem()?.to_string_lossy().into_owned()))
            .unwrap_or_default(),
    };
    let entry = desktop_entry(exe, target, &icon);
    write_whole(path, entry.as_bytes()).map_err(|_| CommandError::new(FAILED))?;
    // Desktops start only desktop files that may run
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))
        .map_err(|_| CommandError::new(FAILED))?;
    // GNOME's desktop also wants it marked trusted; elsewhere this does
    // nothing, or gio isn't there
    if path.parent() == dirs::desktop_dir().as_deref() {
        let _ = std::process::Command::new("gio")
            .arg("set")
            .arg(path)
            .args(["metadata::trusted", "true"])
            .output();
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn write_shortcut(
    _path: &Path,
    _exe: &Path,
    _target: &Target,
    _icon: Option<&Path>,
) -> Result<(), CommandError> {
    Err(UNSUPPORTED.into())
}

/// Makes the instance's shortcuts in `places`, or makes them again with the
/// current name and picture
#[tauri::command]
pub async fn create_shortcuts(
    app: AppHandle,
    shortcut: Shortcut,
    places: Vec<Place>,
) -> Result<(), CommandError> {
    check(&app, &shortcut.target)?;
    let icons = decode_icons(&shortcut.icons)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = &shortcut.target;
        let icon = keep_icon(&app, &target.app_id, &icons)?;
        let exe = launcher_exe(&app)?;
        for place in places {
            if place == Place::Steam {
                let entry = steam_shortcuts::Entry {
                    name: &target.name,
                    exe: &exe,
                    link: &target.link,
                    icon: icon.as_deref(),
                };
                steam_shortcuts::add(&entry, &shortcut.steam_art)?;
                continue;
            }
            let path = shortcut_path(&app, target, place).ok_or(UNSUPPORTED)?;
            if path.exists() && !holds_link(&path, &target.link) {
                return Err(CommandError::new(TAKEN).with("path", path.display()));
            }
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir).map_err(|_| CommandError::new(FAILED))?;
            }
            write_shortcut(&path, &exe, target, icon.as_deref())?;
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new(FAILED))?
}

/// Where the instance has a shortcut
#[tauri::command]
pub fn shortcut_places(app: AppHandle, target: Target) -> Result<Vec<Place>, CommandError> {
    check(&app, &target)?;
    Ok(PLACES
        .into_iter()
        .filter(|place| match place {
            Place::Steam => steam_shortcuts::has(&target.link),
            _ => shortcut_path(&app, &target, *place)
                .is_some_and(|path| holds_link(&path, &target.link)),
        })
        .collect())
}

/// Removes the instance's shortcuts from `places`; one that isn't there, or
/// isn't the instance's, is left alone
#[tauri::command]
pub fn remove_shortcuts(
    app: AppHandle,
    target: Target,
    places: Vec<Place>,
) -> Result<(), CommandError> {
    check(&app, &target)?;
    for place in places {
        if place == Place::Steam {
            steam_shortcuts::remove(&target.link)?;
            continue;
        }
        let Some(path) = shortcut_path(&app, &target, place) else {
            continue;
        };
        if holds_link(&path, &target.link) {
            fs::remove_file(&path).map_err(|_| CommandError::new(FAILED))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(name: &str) -> Target {
        Target {
            app_id: "example.game".into(),
            instance_id: "central".into(),
            name: name.into(),
            link: "launchleg://apps/example.game/instances/central/launch".into(),
        }
    }

    #[test]
    fn only_the_launchers_own_launch_links() {
        let ok = "launchleg://apps/example.game/instances/central/launch";
        assert!(is_launch_link(ok, "launchleg"));
        assert!(is_launch_link(
            "launchleg://apps/a%20b/instances/c/launch",
            "launchleg"
        ));
        assert!(!is_launch_link(ok, "acme"));
        assert!(!is_launch_link(
            "launchleg://apps/a/instances/b/settings",
            "launchleg"
        ));
        assert!(!is_launch_link(
            "launchleg://apps/a/instances/b/launch\" --x \"/launch",
            "launchleg"
        ));
        assert!(!is_launch_link(
            "launchleg://apps/a b/instances/c/launch",
            "launchleg"
        ));
        assert!(!is_launch_link(
            "launchleg://apps/$(x)/instances/c/launch",
            "launchleg"
        ));
    }

    #[test]
    fn names_windows_takes() {
        assert_eq!(file_name("SCP: Secret Laboratory"), "SCP Secret Laboratory");
        assert_eq!(file_name("🎄 Mimicry"), "🎄 Mimicry");
        assert_eq!(file_name("a/b\\c?*"), "a b c");
        assert_eq!(file_name("Trailing. . "), "Trailing");
        assert_eq!(file_name(":::"), "Game");
        assert_eq!(file_name("con"), "_con");
        assert_eq!(file_name("COM1.x"), "_COM1.x");
        assert_eq!(file_name("Console"), "Console");
        assert_eq!(file_name(&"x".repeat(200)).chars().count(), MAX_NAME);
    }

    #[test]
    fn desktop_ids_are_plain() {
        let mut t = target("x");
        t.instance_id = "a b".into();
        assert_eq!(
            desktop_id("launchleg", &t),
            "launchleg-example.game-a_b.desktop"
        );
    }

    #[test]
    fn exec_lines_are_quoted_and_escaped() {
        assert_eq!(exec_arg("/opt/Launch Leg/app"), "\"/opt/Launch Leg/app\"");
        assert_eq!(exec_arg("a%20b"), "\"a%%20b\"");
        // `$` is escaped by the quoting rule, its backslash by the string's
        assert_eq!(exec_arg("a$b"), "\"a\\\\$b\"");
        let entry = desktop_entry(
            Path::new("/usr/bin/launchleg"),
            &target("SCP: Secret Laboratory"),
            "/icons/a.png",
        );
        assert!(entry.contains("Name=SCP: Secret Laboratory\n"));
        assert!(entry.contains(
            "Exec=\"/usr/bin/launchleg\" \"launchleg://apps/example.game/instances/central/launch\"\n"
        ));
        assert!(entry.contains("Icon=/icons/a.png\n"));
    }

    fn png(size: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend_from_slice(&size.to_be_bytes());
        bytes.extend_from_slice(&size.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes
    }

    fn encoded(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn only_square_pngs_small_enough() {
        let icons =
            decode_icons(&[encoded(&png(32)), encoded(&png(256)), encoded(&png(32))]).unwrap();
        assert_eq!(
            icons.iter().map(|icon| icon.0).collect::<Vec<_>>(),
            vec![256, 32]
        );
        assert!(decode_icons(&[encoded(&png(512))]).is_err());
        assert!(decode_icons(&[encoded(b"GIF89a.....................")]).is_err());
        assert!(decode_icons(&["not base64!".into()]).is_err());
        let mut wide = png(16);
        wide[16..20].copy_from_slice(&32u32.to_be_bytes());
        assert!(decode_icons(&[encoded(&wide)]).is_err());
    }

    #[test]
    fn an_ico_holds_each_png() {
        let icons = vec![(256, png(256)), (16, png(16))];
        let ico = ico(&icons);
        assert_eq!(&ico[..6], &[0, 0, 1, 0, 2, 0]);
        // 256 is written as 0
        assert_eq!(ico[6], 0);
        assert_eq!(ico[22], 16);
        let first = u32::from_le_bytes(ico[18..22].try_into().unwrap()) as usize;
        assert_eq!(first, 6 + 32);
        assert_eq!(&ico[first..first + 8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(ico.len(), 6 + 32 + icons[0].1.len() + icons[1].1.len());
    }

    #[test]
    fn a_shortcut_is_ours_only_when_it_holds_the_link() {
        let dir = std::env::temp_dir().join(format!("launchleg-shortcuts-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let link = "launchleg://apps/a/instances/b/launch";
        let lnk = dir.join("a.lnk");
        let mut bytes = b"L\0\0\0junk".to_vec();
        bytes.extend(link.encode_utf16().flat_map(u16::to_le_bytes));
        fs::write(&lnk, bytes).unwrap();
        assert!(holds_link(&lnk, link));
        assert!(!holds_link(&lnk, "launchleg://apps/a/instances/c/launch"));
        let desktop = dir.join("a.desktop");
        fs::write(&desktop, format!("Exec=\"x\" \"{}\"\n", "l://a%%20b")).unwrap();
        assert!(holds_link(&desktop, "l://a%20b"));
        assert!(!holds_link(&dir.join("missing"), link));
        let _ = fs::remove_dir_all(&dir);
    }

    /// The shell writes the link as the shortcut's arguments, where
    /// `holds_link` finds it
    #[cfg(windows)]
    #[test]
    fn a_windows_shortcut_holds_its_link() {
        let dir = std::env::temp_dir().join(format!("launchleg-lnk-ł-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{}.lnk", file_name("SCP: Secret Laboratory")));
        // As the launcher has it
        let exe = own_exe().unwrap();
        assert!(!exe.to_string_lossy().starts_with(r"\\?\"));
        let shortcut = target("SCP: Secret Laboratory");
        write_shortcut(&path, &exe, &shortcut, None).unwrap();
        assert!(holds_link(&path, &shortcut.link));
        assert!(!holds_link(&path, "launchleg://apps/a/instances/b/launch"));
        let _ = fs::remove_dir_all(&dir);
    }
}
