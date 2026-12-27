//! What the launcher and its games take on the disk, for the page that shows
//! it (src/pages/settings/storage.tsx), and the folders an install left there
//! without the library knowing of them.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use tauri::Manager;

use crate::{
    files::saves,
    launch::paths::{outside_protected, resolve_lenient, shared_dirs},
    mods::files::bytes_in,
};

/// In bytes
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    /// The mods' files in the games' folders
    installed_mods: u64,
    /// The copies kept of the mods the user added
    kept_mods: u64,
    save_backups: u64,
    /// The launcher's own data: the webview's, the registries' copies and
    /// what downloads keep to go on from
    cache: u64,
    logs: u64,
}

/// A folder of a game no library entry has
#[derive(Debug, PartialEq, Serialize)]
pub struct Leftover {
    path: String,
    bytes: u64,
}

/// What the files in `dir` take, without those that can't be read. Links
/// count as nothing and are not followed.
pub(crate) fn taken(dir: &Path) -> u64 {
    let mut bytes = 0;
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(entry.path()),
                Ok(kind) if kind.is_file() => {
                    bytes += entry.metadata().map_or(0, |meta| meta.len());
                }
                _ => {}
            }
        }
    }
    bytes
}

/// `dirs`: the games' folders. `apps`: the ids of the games whose save
/// backups count.
#[tauri::command]
pub async fn disk_usage(app: tauri::AppHandle, dirs: Vec<PathBuf>, apps: Vec<String>) -> Usage {
    tauri::async_runtime::spawn_blocking(move || {
        let paths = app.path();
        let (Ok(data), Ok(config)) = (paths.app_local_data_dir(), paths.app_config_dir()) else {
            return Usage::default();
        };
        let kept_mods = taken(&data.join("local-mods"));
        let mut cache = taken(&data).saturating_sub(kept_mods) + taken(&config.join("registries"));
        if let Ok(own) = paths.app_cache_dir() {
            if !own.starts_with(&data) {
                cache += taken(&own);
            }
        }
        Usage {
            installed_mods: bytes_in(&data, &dirs),
            kept_mods,
            save_backups: saves::bytes(&app, &apps),
            cache,
            logs: taken(&config.join("logs")),
        }
    })
    .await
    .unwrap_or_default()
}

/// Those of `candidates` that are there and hold something, without one that
/// is, holds or is in a folder of `keep`, or is not a game's to have
fn leftovers(candidates: &[PathBuf], keep: &[PathBuf], shared: &[PathBuf]) -> Vec<Leftover> {
    let kept: Vec<PathBuf> = keep.iter().filter_map(|dir| resolve_lenient(dir)).collect();
    let mut found: Vec<(PathBuf, Leftover)> = Vec::new();
    for candidate in candidates {
        let is_folder = fs::symlink_metadata(candidate).is_ok_and(|meta| meta.is_dir());
        let is_empty = fs::read_dir(candidate).map_or(true, |mut dir| dir.next().is_none());
        if !is_folder || is_empty {
            continue;
        }
        let Some(real) = outside_protected(candidate, shared) else {
            continue;
        };
        if kept
            .iter()
            .any(|dir| dir.starts_with(&real) || real.starts_with(dir))
            || found.iter().any(|(listed, _)| listed == &real)
        {
            continue;
        }
        let leftover = Leftover {
            path: candidate.to_string_lossy().into_owned(),
            bytes: taken(&real),
        };
        found.push((real, leftover));
    }
    found.into_iter().map(|(_, leftover)| leftover).collect()
}

/// The folders games would be in (`candidates`) that no library entry or
/// download has (`keep`)
#[tauri::command]
pub async fn find_leftovers(
    app: tauri::AppHandle,
    candidates: Vec<PathBuf>,
    keep: Vec<PathBuf>,
) -> Vec<Leftover> {
    let shared = shared_dirs(&app);
    tauri::async_runtime::spawn_blocking(move || leftovers(&candidates, &keep, &shared))
        .await
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    #[test]
    fn finds_only_folders_nothing_has() {
        let dir = scratch("usage-leftovers");
        for path in [
            "left/data/a",
            "used/a",
            "outer/inner/a",
            "held/sub/a",
            "shared/x/a",
        ] {
            let file = dir.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, [0; 5]).unwrap();
        }
        fs::create_dir(dir.join("empty")).unwrap();
        let at = |names: &[&str]| -> Vec<PathBuf> { names.iter().map(|n| dir.join(n)).collect() };
        let found = leftovers(
            &at(&[
                "left",
                "left",
                "used",
                "outer",
                "held/sub",
                "shared",
                "empty",
                "missing",
                "left/data/a",
            ]),
            &at(&["used", "outer/inner", "held", "gone"]),
            &at(&["shared/x"]),
        );
        let expected = Leftover {
            path: dir.join("left").to_string_lossy().into_owned(),
            bytes: 5,
        };
        assert_eq!(found, [expected]);
        assert_eq!(taken(&dir), 25);
        assert_eq!(taken(&dir.join("missing")), 0);
        fs::remove_dir_all(dir).unwrap();
    }
}
