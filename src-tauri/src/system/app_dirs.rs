//! The app's folders are named after the product name (tauri.conf.json
//! `app > appDirectoriesOverride`, written by scripts/brand.mjs) instead of
//! Tauri's default, the identifier. Builds before that kept the settings, the
//! library, the registries, the persisted folder grants and the webview's
//! data in `<base>/<identifier>`. `migrate` moves those folders to the new
//! places once, before Tauri or a plugin reads them.

use std::{
    fs, io,
    path::{Component, Path, PathBuf},
};
use tauri::utils::config::{AppDirectoriesOverride, Config};

/// The base folder a `$VARIABLE` at the start of an override path names.
fn base_dir(variable: &str) -> Option<PathBuf> {
    match variable {
        "$CONFIG" => dirs::config_dir(),
        "$DATA" => dirs::data_dir(),
        "$LOCALDATA" => dirs::data_local_dir(),
        "$CACHE" => dirs::cache_dir(),
        "$HOME" => dirs::home_dir(),
        _ => None,
    }
}

/// An override path as Tauri resolves it: `$VARIABLE/rest` or an absolute
/// path. None for anything else (a path next to the executable, a variable
/// not listed in `base_dir`), which is left alone.
fn resolve(path: &Path) -> Option<PathBuf> {
    let mut components = path.components();
    match components.next() {
        Some(Component::Normal(first)) => {
            let variable = first.to_str().filter(|s| s.starts_with('$'))?;
            Some(base_dir(variable)?.join(components.as_path()))
        }
        _ if path.is_absolute() => Some(path.to_path_buf()),
        _ => None,
    }
}

/// Moves `old` to `new` when only `old` exists. Ok(false) when there was
/// nothing to move; an error leaves `old` where it was.
fn move_dir(old: &Path, new: &Path) -> io::Result<bool> {
    if old == new || !old.is_dir() || new.exists() {
        return Ok(false);
    }
    if let Some(parent) = new.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(old, new)?;
    Ok(true)
}

/// The app's data folder, where the preferences are, without moving anything:
/// for what reads them before `migrate` ran. The one `migrate` leaves in use.
pub fn data_dir(config: &Config) -> Option<PathBuf> {
    let old = dirs::data_dir()?.join(&config.identifier);
    let Some(AppDirectoriesOverride::Directories(overrides)) =
        config.app.app_directories_override.as_ref()
    else {
        return Some(old);
    };
    match overrides.data.as_deref().and_then(resolve) {
        Some(new) => Some(current_dir(new, old)),
        None => Some(old),
    }
}

/// The app's config folder, once `migrate` ran
pub fn config_dir(config: &Config) -> Option<PathBuf> {
    match config.app.app_directories_override.as_ref() {
        Some(AppDirectoriesOverride::Directories(overrides)) => {
            overrides.config.as_deref().and_then(resolve)
        }
        _ => Some(dirs::config_dir()?.join(&config.identifier)),
    }
}

/// The folder in use: `new`, unless only `old` exists
fn current_dir(new: PathBuf, old: PathBuf) -> PathBuf {
    if !new.exists() && old.is_dir() {
        old
    } else {
        new
    }
}

/// Moves each app folder from `<base>/<identifier>` to where the override
/// puts it. Nothing to do without an override.
pub fn migrate(config: &mut Config) {
    let identifier = config.identifier.clone();
    let Some(AppDirectoriesOverride::Directories(overrides)) =
        config.app.app_directories_override.as_mut()
    else {
        return;
    };
    // Tauri's defaults; the log folder is left out, as nothing writes there
    migrate_folders(
        &identifier,
        [
            (&mut overrides.config, dirs::config_dir()),
            (&mut overrides.data, dirs::data_dir()),
            (&mut overrides.local_data, dirs::data_local_dir()),
            (&mut overrides.cache, dirs::cache_dir()),
        ],
        move_dir,
    );
}

/// `migrate` for each (override, Tauri's default base folder) pair, moving
/// with `move_folder`.
///
/// Several app folders can share one old folder (config and data on
/// Windows, data and local data on Linux) while their new places nest (local
/// data and cache on Windows), so each old folder is moved once, to the first
/// app folder that used it. After a move fails (a running copy holding the
/// webview's files, say) nothing else moves this run: every app folder whose
/// old folder is still there is used from it, by pointing its override
/// there, and the move is tried again on the next start.
fn migrate_folders<'a>(
    identifier: &str,
    folders: impl IntoIterator<Item = (&'a mut Option<PathBuf>, Option<PathBuf>)>,
    mut move_folder: impl FnMut(&Path, &Path) -> io::Result<bool>,
) {
    let mut tried: Vec<PathBuf> = Vec::new();
    let mut failed = false;
    for (target, base) in folders {
        let (Some(new), Some(base)) = (target.as_deref().and_then(resolve), base) else {
            continue;
        };
        let old = base.join(identifier);
        if !failed && !tried.contains(&old) {
            tried.push(old.clone());
            if let Err(error) = move_folder(&old, &new) {
                eprintln!(
                    "Could not move {} to {}: {error}",
                    old.display(),
                    new.display()
                );
                failed = true;
            }
        }
        if failed && old.is_dir() {
            *target = Some(old);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("launchleg-dirs-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolves_variables_and_absolute_paths() {
        assert_eq!(
            resolve(Path::new("$CONFIG/LaunchLeg")),
            dirs::config_dir().map(|dir| dir.join("LaunchLeg"))
        );
        assert_eq!(
            resolve(Path::new("$LOCALDATA/LaunchLeg/Data")),
            dirs::data_local_dir().map(|dir| dir.join("LaunchLeg").join("Data"))
        );
        let absolute = std::env::temp_dir().join("LaunchLeg");
        assert_eq!(resolve(&absolute), Some(absolute.clone()));
        assert_eq!(resolve(Path::new("./app-data")), None);
        assert_eq!(resolve(Path::new("$RESOURCE/x")), None);
    }

    #[test]
    fn moves_the_old_folder_with_its_files() {
        let root = scratch("move");
        let old = root.join("app.example.launcher");
        fs::create_dir_all(old.join("library")).unwrap();
        fs::write(old.join("preferences.json"), "{}").unwrap();
        // Into a subfolder of a folder that already exists, like the install
        // folder on Windows
        let new = root.join("Example").join("Data");
        fs::create_dir_all(root.join("Example")).unwrap();

        assert!(move_dir(&old, &new).unwrap());
        assert!(!old.exists());
        assert!(new.join("library").is_dir());
        assert_eq!(
            fs::read_to_string(new.join("preferences.json")).unwrap(),
            "{}"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn leaves_both_alone_when_the_new_folder_exists() {
        let root = scratch("both");
        let old = root.join("app.example.launcher");
        let new = root.join("Example");
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&new).unwrap();
        fs::write(new.join("preferences.json"), "new").unwrap();

        assert!(!move_dir(&old, &new).unwrap());
        assert!(old.is_dir());
        assert_eq!(
            fs::read_to_string(new.join("preferences.json")).unwrap(),
            "new"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// Windows: config and data share Roaming\<id>, local data and cache
    /// share Local\<id>, and the new cache folder sits inside the new local
    /// data folder. Returns the overrides after one start.
    fn windows_start(
        roaming: &Path,
        local: &Path,
        move_folder: impl FnMut(&Path, &Path) -> io::Result<bool>,
    ) -> [Option<PathBuf>; 4] {
        let mut overrides = [
            Some(roaming.join("Example")),
            Some(roaming.join("Example")),
            Some(local.join("Example").join("Data")),
            Some(local.join("Example").join("Data").join("Cache")),
        ];
        let [config, data, local_data, cache] = &mut overrides;
        migrate_folders(
            "app.example.launcher",
            [
                (config, Some(roaming.to_path_buf())),
                (data, Some(roaming.to_path_buf())),
                (local_data, Some(local.to_path_buf())),
                (cache, Some(local.to_path_buf())),
            ],
            move_folder,
        );
        overrides
    }

    #[test]
    fn moves_each_shared_old_folder_once_and_retries_after_a_failure() {
        let root = scratch("loop");
        let (roaming, local) = (root.join("Roaming"), root.join("Local"));
        let old_roaming = roaming.join("app.example.launcher");
        let old_local = local.join("app.example.launcher");
        fs::create_dir_all(old_roaming.join("library")).unwrap();
        fs::create_dir_all(old_local.join("EBWebView")).unwrap();
        // The per-user install folder is already there
        fs::create_dir_all(local.join("Example")).unwrap();

        // The local folder is in use: its move fails
        let overrides = windows_start(&roaming, &local, |old, new| {
            if old == old_local {
                Err(io::Error::other("in use"))
            } else {
                move_dir(old, new)
            }
        });
        assert_eq!(overrides[0], Some(roaming.join("Example")));
        assert_eq!(overrides[1], Some(roaming.join("Example")));
        assert_eq!(overrides[2], Some(old_local.clone()));
        assert_eq!(overrides[3], Some(old_local.clone()));
        assert!(roaming.join("Example").join("library").is_dir());
        assert!(old_local.join("EBWebView").is_dir());
        assert!(!local.join("Example").join("Data").exists());

        // The next start moves it, into Data and not Data\Cache
        let overrides = windows_start(&roaming, &local, move_dir);
        assert_eq!(overrides[2], Some(local.join("Example").join("Data")));
        assert_eq!(
            overrides[3],
            Some(local.join("Example").join("Data").join("Cache"))
        );
        assert!(!old_local.exists());
        assert!(local
            .join("Example")
            .join("Data")
            .join("EBWebView")
            .is_dir());
        assert!(!local.join("Example").join("Data").join("Cache").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_the_folder_in_use_before_the_move() {
        let root = scratch("current");
        let (old, new) = (root.join("app.example.launcher"), root.join("Example"));
        let current = || current_dir(new.clone(), old.clone());
        assert_eq!(current(), new);
        fs::create_dir_all(&old).unwrap();
        assert_eq!(current(), old);
        fs::create_dir_all(&new).unwrap();
        assert_eq!(current(), new);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn does_nothing_without_an_old_folder() {
        let root = scratch("none");
        assert!(!move_dir(&root.join("missing"), &root.join("Example")).unwrap());
        assert!(!root.join("Example").exists());
        let _ = fs::remove_dir_all(&root);
    }
}
