//! Undoing what the AppImage runtime does to the environment, before a game
//! or script inherits it.
//!
//! An AppImage points `LD_LIBRARY_PATH`, `XDG_DATA_DIRS`, `PATH` and the GTK
//! and GIO variables into its own mounted folder (`$APPDIR`). A game started
//! from the launcher would load those libraries instead of the system's
//! (tauri-apps/tauri#10078). Outside an AppImage nothing changes.

use std::collections::BTreeMap;

/// What a child process should get instead of the inherited environment:
/// variables to set to a cleaned value, and variables to remove.
#[derive(Debug, Default, PartialEq)]
pub struct Cleaned {
    pub set: BTreeMap<String, String>,
    pub unset: Vec<String>,
}

/// Colon-separated path lists: only the entries inside the AppImage go
const PATH_LISTS: &[&str] = &[
    "PATH",
    "LD_LIBRARY_PATH",
    "XDG_DATA_DIRS",
    "XDG_CONFIG_DIRS",
    "GIO_EXTRA_MODULES",
    "GTK_PATH",
    "QT_PLUGIN_PATH",
    "PYTHONPATH",
    "PERLLIB",
];

/// Single paths: removed when they point into the AppImage
const SINGLE_PATHS: &[&str] = &[
    "GDK_PIXBUF_MODULE_FILE",
    "GDK_PIXBUF_MODULEDIR",
    "GIO_MODULE_DIR",
    "GTK_EXE_PREFIX",
    "GTK_DATA_PREFIX",
    "GTK_IM_MODULE_FILE",
    "GSETTINGS_SCHEMA_DIR",
    "PYTHONHOME",
];

/// Set by the AppImage runtime itself; meaningless to anything else
const MARKERS: &[&str] = &["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

/// Whether a path is the AppImage folder or inside it
fn inside(path: &str, appdir: &str) -> bool {
    path == appdir
        || path
            .strip_prefix(appdir)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// How to clean `vars` (the launcher's own environment)
pub fn clean(vars: &BTreeMap<String, String>) -> Cleaned {
    let mut cleaned = Cleaned::default();
    let Some(appdir) = vars
        .get("APPDIR")
        .map(|dir| dir.trim_end_matches('/'))
        .filter(|dir| !dir.is_empty())
    else {
        return cleaned;
    };
    for name in PATH_LISTS {
        let Some(value) = vars.get(*name) else {
            continue;
        };
        let kept: Vec<&str> = value
            .split(':')
            .filter(|entry| !entry.is_empty() && !inside(entry, appdir))
            .collect();
        let joined = kept.join(":");
        if joined.is_empty() {
            cleaned.unset.push(name.to_string());
        } else if joined != *value {
            cleaned.set.insert(name.to_string(), joined);
        }
    }
    for name in SINGLE_PATHS {
        if vars.get(*name).is_some_and(|value| inside(value, appdir)) {
            cleaned.unset.push(name.to_string());
        }
    }
    for name in MARKERS {
        if vars.contains_key(*name) {
            cleaned.unset.push(name.to_string());
        }
    }
    cleaned
}

/// The launcher's own environment, cleaned
pub fn clean_current() -> Cleaned {
    clean(&std::env::vars().collect())
}

/// A name `sh` can `unset`, so it can go into a script unquoted
pub fn is_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(list: &[(&str, &str)]) -> BTreeMap<String, String> {
        list.iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn nothing_changes_outside_an_appimage() {
        let env = vars(&[("PATH", "/usr/bin"), ("LD_LIBRARY_PATH", "/opt/lib")]);
        assert_eq!(clean(&env), Cleaned::default());
    }

    #[test]
    fn strips_appimage_entries_and_variables() {
        let env = vars(&[
            ("APPDIR", "/tmp/.mount_launchXYZ/"),
            ("APPIMAGE", "/home/u/Launcher.AppImage"),
            (
                "PATH",
                "/tmp/.mount_launchXYZ/usr/bin:/usr/local/bin:/usr/bin",
            ),
            ("LD_LIBRARY_PATH", "/tmp/.mount_launchXYZ/usr/lib"),
            (
                "XDG_DATA_DIRS",
                "/tmp/.mount_launchXYZ/usr/share:/usr/share",
            ),
            (
                "GDK_PIXBUF_MODULE_FILE",
                "/tmp/.mount_launchXYZ/usr/lib/loaders.cache",
            ),
            ("GTK_IM_MODULE_FILE", "/usr/lib/gtk-3.0/immodules.cache"),
            // A sibling folder that only shares the prefix stays
            ("GTK_PATH", "/tmp/.mount_launchXYZ2/lib"),
        ]);
        let cleaned = clean(&env);
        assert_eq!(
            cleaned.set,
            vars(&[
                ("PATH", "/usr/local/bin:/usr/bin"),
                ("XDG_DATA_DIRS", "/usr/share")
            ])
        );
        assert_eq!(
            cleaned.unset,
            [
                "LD_LIBRARY_PATH",
                "GDK_PIXBUF_MODULE_FILE",
                "APPDIR",
                "APPIMAGE"
            ]
        );
    }

    #[test]
    fn env_names() {
        assert!(is_env_name("LD_LIBRARY_PATH"));
        assert!(is_env_name("_x1"));
        assert!(!is_env_name("1A"));
        assert!(!is_env_name("A-B"));
        assert!(!is_env_name("A;rm"));
        assert!(!is_env_name(""));
    }
}
