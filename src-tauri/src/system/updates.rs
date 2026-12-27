//! The launcher's own updates: which channel they come from, and the copy of
//! its data made before a nightly build is installed. Downloading and
//! installing is the updater plugin's (src/lib/system/updater.ts).

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::SystemTime,
};

use serde::Serialize;
use tauri::{Manager, ResourceId, Url, Webview};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::error::CommandError;

/// Where nightly builds are announced. The stable address is in Tauri's own
/// configuration (scripts/brand.mjs).
const NIGHTLY: Option<&str> = option_env!("BRAND_UPDATER_NIGHTLY_ENDPOINT");

const CHECK_FAILED: &str = "errors.updater.check_failed";
const BACKUP_FAILED: &str = "errors.backup_launcher_data.failed";

/// How many copies of the launcher's data are kept
const KEPT_BACKUPS: usize = 3;

/// What the plugin's own `check` gives the page, which makes its `Update` of it
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    rid: ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    raw_json: serde_json::Value,
}

fn check_failed(error: impl std::fmt::Display) -> CommandError {
    eprintln!("The update check failed: {error}");
    CommandError::new(CHECK_FAILED)
}

async fn check_nightly(webview: &Webview) -> Result<Option<Update>, CommandError> {
    let Some(endpoint) = NIGHTLY.filter(|endpoint| !endpoint.is_empty()) else {
        return Ok(None);
    };
    let endpoint = Url::parse(endpoint).map_err(check_failed)?;
    webview
        .updater_builder()
        .endpoints(vec![endpoint])
        .and_then(|builder| builder.build())
        .map_err(check_failed)?
        .check()
        .await
        .map_err(check_failed)
}

/// The stable release, when it is newer than this launcher and than `other`
async fn check_stable(
    webview: &Webview,
    other: Option<&Update>,
) -> Result<Option<Update>, CommandError> {
    let mut builder = webview.updater_builder();
    if let Some(other) = other {
        let other = other.version.parse().map_err(check_failed)?;
        builder = builder.version_comparator(move |current, release| {
            release.version > current && release.version > other
        });
    }
    builder
        .build()
        .map_err(check_failed)?
        .check()
        .await
        .map_err(check_failed)
}

/// The newest version there is to update to. With `nightly` that is a nightly
/// build or the stable release, whichever is newer: right after a release
/// there may be no nightly build past it.
#[tauri::command]
pub async fn check_launcher_update(
    webview: Webview,
    nightly: bool,
) -> Result<Option<UpdateMetadata>, CommandError> {
    let update = if nightly {
        let nightly = check_nightly(&webview).await;
        let stable = check_stable(&webview, nightly.as_ref().ok().and_then(Option::as_ref)).await;
        match (nightly, stable) {
            (_, Ok(Some(stable))) => Some(stable),
            (Ok(Some(nightly)), _) => Some(nightly),
            // Nothing new only when both said so
            (nightly, stable) => nightly.and(stable)?,
        }
    } else {
        check_stable(&webview, None).await?
    };
    Ok(update.map(|update| UpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}

/// Copies the settings, the library and the registries' files (not their
/// images) to `<config>/backups/<this version>`, so what a broken nightly
/// build does to them can be undone by hand.
#[tauri::command]
pub async fn backup_launcher_data(app: tauri::AppHandle) -> Result<(), CommandError> {
    let failed = |error: &dyn std::fmt::Display| {
        eprintln!("The launcher's data could not be copied: {error}");
        CommandError::new(BACKUP_FAILED)
    };
    let config = app.path().app_config_dir().map_err(|e| failed(&e))?;
    let data = app.path().app_data_dir().map_err(|e| failed(&e))?;
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || back_up(&config, &data, &version))
        .await
        .map_err(|e| failed(&e))?
        .map_err(|e| failed(&e))
}

fn back_up(config: &Path, data: &Path, version: &str) -> io::Result<()> {
    let backups = config.join("backups");
    let unfinished = backups.join(".unfinished");
    remove(&unfinished)?;
    fs::create_dir_all(&unfinished)?;

    copy_files(config, &unfinished, false, &|_| true)?;
    copy_files(
        &config.join("library"),
        &unfinished.join("library"),
        true,
        &|_| true,
    )?;
    copy_files(
        &config.join("registries"),
        &unfinished.join("registries"),
        true,
        &|file| file.extension().is_some_and(|ext| ext == "json"),
    )?;
    // The same folder on Windows
    if data != config {
        copy_files(data, &unfinished.join("data"), false, &|_| true)?;
    }

    let backup = backups.join(version);
    remove(&backup)?;
    fs::rename(&unfinished, &backup)?;
    prune(&backups, &backup)
}

fn remove(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Copies the files of `from` that `wanted` takes, with `deep` also those in
/// its folders. Links are left out; a folder that isn't there has none.
fn copy_files(
    from: &Path,
    to: &Path,
    deep: bool,
    wanted: &dyn Fn(&Path) -> bool,
) -> io::Result<()> {
    let entries = match fs::read_dir(from) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        entries => entries?,
    };
    for entry in entries {
        let entry = entry?;
        let (path, target) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type()?;
        if kind.is_dir() && deep {
            copy_files(&path, &target, deep, wanted)?;
        } else if kind.is_file() && wanted(&path) {
            fs::create_dir_all(to)?;
            fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

/// Deletes all but the newest copies; `newest` is the one just made
fn prune(backups: &Path, newest: &Path) -> io::Result<()> {
    let mut older: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in fs::read_dir(backups)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() && entry.path() != newest {
            older.push((entry.metadata()?.modified()?, entry.path()));
        }
    }
    older.sort_by(|a, b| b.cmp(a));
    for (_, path) in older.into_iter().skip(KEPT_BACKUPS - 1) {
        fs::remove_dir_all(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("launchleg-updates-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: PathBuf, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn copies_what_a_broken_build_could_damage() {
        let root = scratch("copy");
        let (config, data) = (root.join("config"), root.join("data"));
        write(config.join("library/game/settings.json"), "{}");
        write(config.join("registries/one/registry.json"), "{}");
        write(config.join("registries/one/assets/cover.png"), "image");
        write(config.join("logs/launcher.log"), "log");
        write(config.join("theme.css"), "");
        write(data.join("preferences.json"), "old");

        back_up(&config, &data, "1.0.0").unwrap();
        write(data.join("preferences.json"), "new");
        back_up(&config, &data, "1.0.0").unwrap();

        let backup = config.join("backups/1.0.0");
        assert!(backup.join("library/game/settings.json").is_file());
        assert!(backup.join("registries/one/registry.json").is_file());
        assert!(backup.join("theme.css").is_file());
        assert!(!backup.join("registries/one/assets").exists());
        assert!(!backup.join("logs").exists());
        assert!(!backup.join("backups").exists());
        assert_eq!(
            fs::read_to_string(backup.join("data/preferences.json")).unwrap(),
            "new"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn keeps_the_newest_copies() {
        let root = scratch("prune");
        write(root.join("preferences.json"), "{}");
        for version in ["1", "2", "3", "4", "5"] {
            back_up(&root, &root, version).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        let mut kept: Vec<_> = fs::read_dir(root.join("backups"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        kept.sort();
        assert_eq!(kept, ["3", "4", "5"]);
        let _ = fs::remove_dir_all(&root);
    }
}
