//! Backups of a game's saves: where the registry (or the player) says they
//! are is read into zip files in `<config>/saves/<app>/`, or `<folder>/<app>/`
//! in a folder the player picked for all backups, and put back from them.
//!
//! The paths come from registries, so they are untrusted: each names files
//! inside one of a few known folders (see `places`), never the whole of one,
//! and links are not followed.

mod computer;
mod guess;
mod places;
pub(crate) mod remote;
mod store;

use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::Manager;
use tauri_plugin_store::StoreExt;

use crate::{
    error::CommandError,
    files::{confine::is_plain_name, usage::taken},
    launch::{
        paths::resolve_lenient,
        process::{game_running, GameFile, ProcessScanner},
    },
    system::steam_shortcuts::account_in_use,
};
use computer::this_computer;
use guess::{guess, Guess};
use places::{FolderEntry, Places, SaveRule};
pub(crate) use store::Backup;
use store::{relocate, Found, Store};

const FAILED: &str = "errors.saves.failed";
const RUNNING: &str = "errors.launcher.already_running";
const FOLDER_MISSING: &str = "errors.saves.folder_missing";
const FOLDER_UNSAFE: &str = "errors.saves.folder_unsafe";

/// Where the frontend's settings are (src/lib/settings/preferences.ts)
const PREFERENCES: &str = "preferences.json";
/// The folder the player picked for the backups; `<config>/saves` without it
const SETTING: &str = "saveBackupsFolder";

fn failed(path: &Path, error: &std::io::Error) -> CommandError {
    CommandError::new(FAILED)
        .with("path", dunce::simplified(path).display())
        .with("reason", error)
}

/// Whose saves, and where they are
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SavesRequest {
    app_id: String,
    instance_id: String,
    install_dir: String,
    /// The system the instance's files are for
    variant: String,
    /// The file the game starts, from `install_dir`: a Proton prefix is next
    /// to it by default
    executable: String,
    /// The instance's own Proton prefix
    prefix: Option<String>,
    /// What the registry lists
    #[serde(default)]
    saves: Vec<SaveRule>,
    /// The folder the player picked, in place of the registry's list
    folder: Option<String>,
    /// The only files to take from `folder` (see `places::takes`); all of it
    /// without any
    #[serde(default)]
    files: Vec<String>,
    /// What runs while the game does
    running: Option<GameFile>,
}

impl SavesRequest {
    fn rules(&self) -> Vec<SaveRule> {
        match &self.folder {
            Some(_) => vec![SaveRule::custom(self.only())],
            None => self.saves.clone(),
        }
    }

    /// What the player chose in the folder they picked
    fn only(&self) -> Vec<String> {
        if self.folder.is_none() {
            return Vec::new();
        }
        let entries = self.files.iter().filter(|entry| !entry.trim().is_empty());
        entries.cloned().collect()
    }

    fn places(&self, app: &tauri::AppHandle) -> Result<Places, CommandError> {
        // The backups are no saves either, wherever they are kept
        let launcher = launcher_dirs(app)
            .into_iter()
            .chain(picked_folder(app))
            .collect();
        let places = Places::here(
            Path::new(&self.install_dir),
            &self.variant,
            &self.executable,
            self.prefix.as_deref(),
            launcher,
        );
        match &self.folder {
            Some(folder) => places.with_custom(Path::new(folder)),
            None => Ok(places),
        }
    }
}

fn launcher_dirs(app: &tauri::AppHandle) -> Vec<PathBuf> {
    [
        app.path().app_local_data_dir(),
        app.path().app_data_dir(),
        app.path().app_config_dir(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn picked_folder(app: &tauri::AppHandle) -> Option<PathBuf> {
    let saved = app.store(PREFERENCES).ok()?.get(SETTING)?;
    let folder = saved.as_str()?.trim();
    (!folder.is_empty()).then(|| PathBuf::from(folder))
}

fn own_folder(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    let config = app.path().app_config_dir().map_err(|_| {
        CommandError::new(FAILED)
            .with("path", "")
            .with("reason", "")
    })?;
    Ok(config.join("saves"))
}

/// The folder has to be there: making it could fill the mount point of a
/// drive that isn't connected
fn reachable(folder: PathBuf) -> Result<PathBuf, CommandError> {
    if folder.is_absolute() && folder.is_dir() {
        return Ok(folder);
    }
    Err(CommandError::new(FOLDER_MISSING).with("path", folder.display()))
}

/// Refuses a folder in one of `dirs`, which are the launcher's to change
fn outside(folder: &Path, dirs: &[PathBuf]) -> Result<(), CommandError> {
    let unsafe_folder = || CommandError::new(FOLDER_UNSAFE).with("path", folder.display());
    let real = resolve_lenient(folder).ok_or_else(unsafe_folder)?;
    if dirs
        .iter()
        .filter_map(|dir| resolve_lenient(dir))
        .any(|dir| real.starts_with(dir))
    {
        return Err(unsafe_folder());
    }
    Ok(())
}

fn store(app: &tauri::AppHandle, app_id: &str) -> Result<Store, CommandError> {
    let unknown = || {
        CommandError::new(FAILED)
            .with("path", app_id)
            .with("reason", "")
    };
    if !is_plain_name(app_id) {
        return Err(unknown());
    }
    let root = match picked_folder(app) {
        Some(folder) => reachable(folder)?,
        None => own_folder(app)?,
    };
    let computer = app
        .path()
        .app_local_data_dir()
        .ok()
        .and_then(|dir| this_computer(&dir));
    let account = account_in_use().map(|(account, _)| account);
    Ok(Store::new(root.join(app_id)).on(computer).of(account))
}

/// What the backups take: all in the launcher's own folder, but only those of
/// `apps` in one the user picked, which may hold other files
pub(crate) fn bytes(app: &tauri::AppHandle, apps: &[String]) -> u64 {
    match picked_folder(app) {
        Some(folder) => apps
            .iter()
            .filter(|id| is_plain_name(id))
            .map(|id| taken(&folder.join(id)))
            .sum(),
        None => own_folder(app).map_or(0, |folder| taken(&folder)),
    }
}

/// Runs file work on a thread of its own, off the async runtime's
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| {
            CommandError::new(FAILED)
                .with("path", "")
                .with("reason", "")
        })?
}

/// Refuses while the game runs: it may be writing its saves
async fn refuse_running(
    scanner: &tauri::State<'_, ProcessScanner>,
    request: &SavesRequest,
) -> Result<(), CommandError> {
    let Some(game) = request.running.clone() else {
        return Ok(());
    };
    if !game.executable.is_empty() && game_running(scanner.inner().clone(), game).await == Ok(true)
    {
        return Err(RUNNING.into());
    }
    Ok(())
}

/// The saves there are now: the files, their size and the folders they are in
#[tauri::command]
pub async fn find_saves(
    app: tauri::AppHandle,
    request: SavesRequest,
) -> Result<Found, CommandError> {
    blocking(move || {
        let files = request.places(&app)?.scan(&request.rules())?;
        Ok(Found::of(&files))
    })
    .await
}

/// What is in the folder the player picked, or at `path` in it, to choose the
/// files to back up
#[tauri::command]
pub async fn list_save_folder(
    app: tauri::AppHandle,
    request: SavesRequest,
    path: String,
) -> Result<Vec<FolderEntry>, CommandError> {
    blocking(move || request.places(&app)?.list_custom(&path)).await
}

/// Folders the saves of a game nothing is known of may be in, by the names
/// it goes by, the likeliest first
#[tauri::command]
pub async fn guess_saves(
    app: tauri::AppHandle,
    request: SavesRequest,
    names: Vec<String>,
) -> Result<Vec<Guess>, CommandError> {
    blocking(move || Ok(guess(&request.places(&app)?, &names))).await
}

/// The newest backup another computer made, when it has newer saves than
/// there are here. Only a folder the player picked can be shared, and only a
/// connected cloud brings another's to the launcher's own.
#[tauri::command]
pub async fn newer_save_backup(
    app: tauri::AppHandle,
    request: SavesRequest,
) -> Result<Option<Backup>, CommandError> {
    blocking(move || {
        if picked_folder(&app).is_none() && !crate::cloud::is_connected() {
            return Ok(None);
        }
        let files = request.places(&app)?.scan(&request.rules())?;
        store(&app, &request.app_id)?.newer_elsewhere(&files, &request.instance_id)
    })
    .await
}

/// Backs the saves up, keeping the newest `keep` backups of the instance.
/// Resolves with the backup, the newest one there is when nothing changed
/// since, or nothing when the game has no saves yet.
#[tauri::command]
pub async fn backup_saves(
    app: tauri::AppHandle,
    scanner: tauri::State<'_, ProcessScanner>,
    request: SavesRequest,
    reason: String,
    keep: usize,
) -> Result<Option<Backup>, CommandError> {
    refuse_running(&scanner, &request).await?;
    blocking(move || {
        let files = request.places(&app)?.scan(&request.rules())?;
        store(&app, &request.app_id)?.only(request.only()).backup(
            &files,
            &request.instance_id,
            &reason,
            keep,
            None,
        )
    })
    .await
}

/// The backups of a game, of all its versions, the newest first
#[tauri::command]
pub async fn list_save_backups(
    app: tauri::AppHandle,
    app_id: String,
) -> Result<Vec<Backup>, CommandError> {
    blocking(move || Ok(store(&app, &app_id)?.list())).await
}

/// Puts the saves of a backup in place of the ones there are, which are
/// backed up first
#[tauri::command]
pub async fn restore_saves(
    app: tauri::AppHandle,
    scanner: tauri::State<'_, ProcessScanner>,
    request: SavesRequest,
    file: String,
    keep: usize,
) -> Result<(), CommandError> {
    refuse_running(&scanner, &request).await?;
    crate::providers::torrent::seed::stop_in(&app, &request.install_dir).await;
    blocking(move || {
        store(&app, &request.app_id)?.only(request.only()).restore(
            &file,
            &request.places(&app)?,
            &request.rules(),
            &request.instance_id,
            keep,
        )
    })
    .await
}

#[tauri::command]
pub async fn delete_save_backup(
    app: tauri::AppHandle,
    app_id: String,
    file: String,
) -> Result<(), CommandError> {
    blocking(move || store(&app, &app_id)?.delete(&file)).await
}

/// Names a backup ("" for no name), and locks it, so it is only deleted by hand
#[tauri::command]
pub async fn label_save_backup(
    app: tauri::AppHandle,
    app_id: String,
    file: String,
    name: String,
    locked: bool,
) -> Result<(), CommandError> {
    blocking(move || store(&app, &app_id)?.label(&file, &name, locked)).await
}

/// The folder a game's backups are in, made when missing, to open it
#[tauri::command]
pub async fn save_backups_dir(
    app: tauri::AppHandle,
    app_id: String,
) -> Result<PathBuf, CommandError> {
    blocking(move || store(&app, &app_id)?.folder()).await
}

/// Keeps every game's backups in `folder` from now on, or in the launcher's
/// own without one, and moves those there are. Backups already in it, such as
/// another computer's in a synced folder, are kept beside them. `installed`:
/// the games' folders, which it can't be in, as uninstalling deletes them.
#[tauri::command]
pub async fn set_save_backups_dir(
    app: tauri::AppHandle,
    folder: Option<String>,
    installed: Vec<PathBuf>,
) -> Result<(), CommandError> {
    blocking(move || {
        let own = own_folder(&app)?;
        let to = match &folder {
            Some(folder) => {
                let folder = reachable(PathBuf::from(folder))?;
                let mut dirs = launcher_dirs(&app);
                dirs.extend(installed);
                outside(&folder, &dirs)?;
                folder
            }
            None => own.clone(),
        };
        let from = picked_folder(&app).unwrap_or(own);
        relocate(&from, &to, || {
            let not_saved = |error: tauri_plugin_store::Error| {
                CommandError::new(FAILED)
                    .with("path", PREFERENCES)
                    .with("reason", error)
            };
            let preferences = app.store(PREFERENCES).map_err(not_saved)?;
            match folder {
                Some(folder) => preferences.set(SETTING, folder),
                None => {
                    preferences.delete(SETTING);
                }
            }
            preferences.save().map_err(not_saved)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    #[test]
    fn backups_stay_out_of_folders_that_get_deleted() {
        let home = scratch("saves-folder");
        let game = home.join("Games/One");
        std::fs::create_dir_all(game.join("backups")).unwrap();
        let picked = home.join("Cloud");
        std::fs::create_dir_all(&picked).unwrap();
        let dirs = [game.clone()];
        assert!(outside(&picked, &dirs).is_ok());
        assert_eq!(outside(&game, &dirs).unwrap_err().key, FOLDER_UNSAFE);
        assert_eq!(
            outside(&game.join("backups"), &dirs).unwrap_err().key,
            FOLDER_UNSAFE
        );
        assert_eq!(
            reachable(home.join("unplugged")).unwrap_err().key,
            FOLDER_MISSING
        );
        std::fs::remove_dir_all(home).unwrap();
    }
}
