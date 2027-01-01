//! Folders the launcher deletes on the user's say-so: an instance's folder on
//! Uninstall, a Proton prefix on Reset. Both are paths the user picked, and
//! the delete is recursive, so where they are is checked first.

use std::{
    fs,
    path::{Component, Path, PathBuf},
};

use tauri::Manager;

pub const UNINSTALL_PROTECTED: &str = "errors.launcher.uninstall_protected";
pub const UNINSTALL_NOT_GAME: &str = "errors.launcher.uninstall_not_game";
pub const UNINSTALL_FAILED: &str = "errors.launcher.uninstall_failed";

/// Where a path really is, even one that does not exist yet: its nearest
/// existing folder resolved, with the rest added. None for a relative path
/// or one with `..`.
pub fn resolve_lenient(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return None;
    }
    let mut existing = path;
    let mut rest = Vec::new();
    loop {
        if let Ok(real) = fs::canonicalize(existing) {
            let mut real = real;
            real.extend(rest.iter().rev());
            return Some(real);
        }
        rest.push(existing.file_name()?);
        existing = existing.parent()?;
    }
}

/// Where `path` really is, when deleting it would take none of `protected`
/// with it: it is not the root, not one of them, and holds none of them.
/// None otherwise, and for a relative path or one with `..`.
pub fn outside_protected(path: &Path, protected: &[PathBuf]) -> Option<PathBuf> {
    let real = resolve_lenient(path)?;
    // The root
    real.parent()?;
    let holds_protected = protected
        .iter()
        .map(|dir| resolve_lenient(dir).unwrap_or_else(|| dir.clone()))
        .any(|dir| dir.starts_with(&real));
    (!holds_protected).then_some(real)
}

/// Folders no game has for itself: the launcher's own, the home folder with
/// the user's folders in it (documents, desktop, downloads...) and the
/// system's. A game put right into one must not take the rest with it.
pub fn shared_dirs(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let paths = app.path();
    let launcher = [
        paths.app_local_data_dir(),
        paths.app_data_dir(),
        paths.app_config_dir(),
    ];
    let system = [
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "PUBLIC",
    ];
    launcher
        .into_iter()
        .flatten()
        .chain(user_dirs())
        .chain(
            system
                .into_iter()
                .filter(|_| cfg!(windows))
                .filter_map(std::env::var_os)
                .map(PathBuf::from),
        )
        .collect()
}

/// The home folder and the folders the system keeps for the user, wherever
/// they were moved to
fn user_dirs() -> Vec<PathBuf> {
    [
        dirs::home_dir(),
        dirs::document_dir(),
        dirs::desktop_dir(),
        dirs::download_dir(),
        dirs::picture_dir(),
        dirs::audio_dir(),
        dirs::video_dir(),
        dirs::data_dir(),
        dirs::data_local_dir(),
        dirs::config_dir(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Deletes an instance's folder. Refuses one that is, or holds, a protected
/// folder, and (unless `force`) one without the game's executable, which
/// may be a folder the user picked by mistake. Returns false when there
/// was nothing to delete.
pub fn uninstall(
    dir: &Path,
    executable: &str,
    force: bool,
    protected: &[PathBuf],
) -> Result<bool, String> {
    let real = outside_protected(dir, protected).ok_or(UNINSTALL_PROTECTED)?;
    if fs::symlink_metadata(&real).is_err() {
        return Ok(false);
    }
    if !real.is_dir() {
        return Err(UNINSTALL_PROTECTED.into());
    }
    let has_game = Path::new(executable)
        .components()
        .all(|c| matches!(c, Component::Normal(_)))
        && real.join(executable).is_file();
    if !force && !has_game {
        return Err(UNINSTALL_NOT_GAME.into());
    }
    fs::remove_dir_all(&real).map_err(|_| UNINSTALL_FAILED)?;
    Ok(true)
}

/// Removes the folder the launcher made for an app's instances
/// (`<games>/<app id>`) once the last one in it, `dir`, is gone. Only an empty one
/// with the app's name: any other is a folder the user picked. One that holds
/// a protected folder stays, even when that folder isn't there yet.
pub fn remove_empty_app_dir(dir: &Path, app_id: &str, protected: &[PathBuf]) {
    let app_dir = resolve_lenient(dir)
        .and_then(|real| outside_protected(real.parent()?, protected))
        .filter(|parent| parent.file_name().is_some_and(|name| name == app_id));
    if let Some(app_dir) = app_dir {
        // Fails when something is in it, which is then left alone
        let _ = fs::remove_dir(app_dir);
    }
}

/// Deletes an instance's folder (see `uninstall`), and with `app_id` also the
/// app's folder it leaves empty. `keep` lists the other instances' folders,
/// which neither may hold.
#[tauri::command]
pub async fn uninstall_instance(
    app: tauri::AppHandle,
    install_dir: String,
    executable: String,
    force: bool,
    keep: Vec<String>,
    app_id: Option<String>,
) -> Result<bool, String> {
    // Nothing seeds from a folder that's going (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &install_dir).await;
    let mut protected = shared_dirs(&app);
    let dir = PathBuf::from(&install_dir);
    // Another instance in the same folder is this one's folder too: only
    // folders inside this one count
    protected.extend(
        keep.into_iter()
            .map(PathBuf::from)
            .filter(|other| other != &dir),
    );
    tauri::async_runtime::spawn_blocking(move || {
        let deleted = uninstall(&dir, &executable, force, &protected)?;
        if let Some(app_id) = app_id {
            remove_empty_app_dir(&dir, &app_id, &protected);
        }
        Ok(deleted)
    })
    .await
    .map_err(|_| UNINSTALL_FAILED.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A fresh folder, removed again when the test ends
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "launcher-paths-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn touch(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
    }

    #[test]
    fn uninstall_never_deletes_the_users_own_folders() {
        for dir in user_dirs().into_iter().filter(|dir| dir.is_dir()) {
            assert!(outside_protected(&dir, &user_dirs()).is_none(), "{dir:?}");
        }
        // A game's folder in one of them is fine
        let games = user_dirs().remove(0).join("a-game-of-its-own");
        assert!(outside_protected(&games, &user_dirs()).is_some());
    }

    #[test]
    fn uninstall_deletes_only_a_game_folder_outside_protected_ones() {
        let temp = TempDir::new();
        let home = temp.0.join("home");
        let data = home.join(".local").join("share").join("launcher");
        let games = home.join("Games");
        let game = games.join("app");
        touch(&game.join("bin").join("game.exe"));
        touch(&games.join("other").join("other.exe"));
        fs::create_dir_all(&data).unwrap();
        let protected = vec![home.clone(), data.clone(), games.join("other")];
        let refused = |dir: &Path, force: bool| uninstall(dir, "bin/game.exe", force, &protected);

        // Home, the launcher's folders, the root, and folders holding them
        // or another instance: refused even when forced
        for dir in [
            home.clone(),
            data.clone(),
            games.clone(),
            temp.0.clone(),
            temp.0.ancestors().last().unwrap().to_path_buf(),
            PathBuf::from("relative"),
            game.join("..").join("other"),
        ] {
            assert_eq!(
                refused(&dir, true),
                Err(UNINSTALL_PROTECTED.into()),
                "{dir:?}"
            );
        }
        // A folder without the game: only when the user confirms
        let picked = home.join("Documents");
        touch(&picked.join("notes.txt"));
        assert_eq!(refused(&picked, false), Err(UNINSTALL_NOT_GAME.into()));
        // An executable path that leaves the folder does not count
        assert_eq!(
            uninstall(&picked, "../Games/app/bin/game.exe", false, &protected),
            Err(UNINSTALL_NOT_GAME.into())
        );
        assert!(picked.join("notes.txt").is_file());
        assert_eq!(refused(&picked, true), Ok(true));
        assert!(!picked.exists());

        // The game's own folder
        assert_eq!(refused(&game, false), Ok(true));
        assert!(!game.exists());
        assert!(games.join("other").join("other.exe").is_file());
        // Gone already: nothing to do
        assert_eq!(refused(&game, false), Ok(false));
    }

    #[test]
    fn only_an_empty_folder_named_after_the_app_goes_with_its_last_instance() {
        let temp = TempDir::new();
        let app = temp.0.join("Games").join("app");
        let instance = app.join("1.0");
        fs::create_dir_all(&app).unwrap();

        // Another version, or a file of the user's, is still in it
        touch(&app.join("2.0").join("game.exe"));
        remove_empty_app_dir(&instance, "app", &[]);
        assert!(app.join("2.0").join("game.exe").is_file());
        fs::remove_dir_all(app.join("2.0")).unwrap();

        // A folder the user picked, and one a version is about to go into
        remove_empty_app_dir(&instance, "other", &[]);
        assert!(app.is_dir());
        remove_empty_app_dir(&instance, "app", &[app.join("2.0")]);
        assert!(app.is_dir());

        remove_empty_app_dir(&instance, "app", &[]);
        assert!(!app.exists());
        assert!(temp.0.join("Games").is_dir());
    }
}
