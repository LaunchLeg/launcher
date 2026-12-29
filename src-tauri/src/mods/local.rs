//! Mods the user adds to an instance themself: a file, a folder or an archive
//! of theirs (zip, RAR or 7z), or a download.
//!
//! What they add is kept in the launcher's own folder, at
//! `<app local data>/local-mods/<app>/<instance>/<mod>/`, so turning the mod on
//! again (or after a Verify) never needs the original. The frontend only ever
//! names the ids: the folder is worked out here, and every id has to be a
//! plain name. Turning the mod on copies the kept files into the instance
//! folder (see files::confine), and its files are removed again by their
//! list (see mods::remove).

use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

use serde::Deserialize;
use tauri::Manager;

use crate::error::CommandError;
use crate::files::archive::extract_archive_into;
use crate::files::confine::{
    confined_dir, instance_root, is_plain_name, prepare_file, relative_segments, UNSAFE_PATH,
};
use crate::mods::files::{record_of, recorded, rename_record};

pub const SOURCE_MISSING: &str = "errors.local_mod.source_missing";
pub const COPY_FAILED: &str = "errors.local_mod.copy_failed";
pub const NOT_KEPT: &str = "errors.local_mod.not_kept";
const FAILED: &str = "errors.local_mod.failed";
const RENAME_FAILED: &str = "errors.rename_instance_data.failed";

/// The prefix the frontend gives these mods' ids
const ID_PREFIX: &str = "local:";

/// What the user picked
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    File,
    Folder,
    /// An archive (zip, RAR or 7z; named so for the library files that
    /// store it), unpacked: the archive itself is not kept
    Zip,
}

/// The folder a mod's files are kept in, under `base`. Ids that are not plain
/// names are refused; a mod id loses its `local:` prefix.
pub fn kept_dir(
    base: &Path,
    app_id: &str,
    instance_id: &str,
    local_id: &str,
) -> Result<PathBuf, String> {
    let local_id = local_id.strip_prefix(ID_PREFIX).unwrap_or(local_id);
    if ![app_id, instance_id, local_id]
        .iter()
        .all(|id| is_plain_name(id))
    {
        return Err(UNSAFE_PATH.into());
    }
    Ok(base
        .join("local-mods")
        .join(app_id)
        .join(instance_id)
        .join(local_id))
}

fn base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| FAILED.to_string())
}

/// Every file under `dir`, as paths from it with `/` slashes, sorted. Links
/// are left out, never followed.
pub fn list_files(dir: &Path) -> Result<Vec<String>, String> {
    fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) -> std::io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let kind = entry.file_type()?;
            let path = format!("{prefix}{name}");
            if kind.is_symlink() {
                continue;
            } else if kind.is_dir() {
                walk(&entry.path(), &format!("{path}/"), out)?;
            } else if kind.is_file() {
                out.push(path);
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    match walk(dir, "", &mut files) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return Err(NOT_KEPT.into()),
        Err(_) => return Err(FAILED.into()),
    }
    files.sort();
    Ok(files)
}

/// Copies the folder `from` into `to` (a fresh folder), links left out
fn copy_folder(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|_| COPY_FAILED.to_string())?;
    for entry in fs::read_dir(from).map_err(|_| COPY_FAILED.to_string())? {
        let entry = entry.map_err(|_| COPY_FAILED.to_string())?;
        let kind = entry.file_type().map_err(|_| COPY_FAILED.to_string())?;
        let target = to.join(entry.file_name());
        if kind.is_symlink() {
            continue;
        } else if kind.is_dir() {
            copy_folder(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &target).map_err(|_| COPY_FAILED.to_string())?;
        }
    }
    Ok(())
}

/// Keeps `source` in `kept` (emptied first) and lists what it holds. A
/// failure leaves nothing kept.
pub fn keep(
    kept: &Path,
    source: &Path,
    kind: SourceKind,
    strip_root: bool,
) -> Result<Vec<String>, String> {
    let meta = fs::metadata(source).map_err(|_| SOURCE_MISSING.to_string())?;
    let fits = match kind {
        SourceKind::Folder => meta.is_dir(),
        SourceKind::File | SourceKind::Zip => meta.is_file(),
    };
    if !fits {
        return Err(SOURCE_MISSING.into());
    }
    match fs::remove_dir_all(kept) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(_) => return Err(COPY_FAILED.into()),
    }
    fs::create_dir_all(kept).map_err(|_| COPY_FAILED.to_string())?;
    let done = (|| match kind {
        SourceKind::File => {
            let name = source
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .ok_or_else(|| SOURCE_MISSING.to_string())?;
            let target = prepare_file(kept, &name)?;
            fs::copy(source, target)
                .map(|_| ())
                .map_err(|_| COPY_FAILED.to_string())
        }
        SourceKind::Folder => copy_folder(source, kept),
        SourceKind::Zip => {
            let root = fs::canonicalize(kept).map_err(|_| COPY_FAILED.to_string())?;
            extract_archive_into(source, &root, &root, strip_root, None).map(|_| ())
        }
    })();
    match done.and_then(|()| list_files(kept)) {
        Ok(files) => Ok(files),
        Err(error) => {
            let _ = fs::remove_dir_all(kept);
            Err(error)
        }
    }
}

/// Where one of the kept files goes, for a mod whose files don't all go into
/// its folder as they are
#[derive(Clone, Debug, Deserialize)]
pub struct Placed {
    /// Its path in the kept folder
    from: String,
    /// Its path from the target
    to: String,
    /// The player's once it is there, such as a config file: one that is
    /// stays, and it is not listed as the mod's
    #[serde(default)]
    once: bool,
}

/// Copies the files kept in `kept` into `target` (a folder path relative to
/// the instance folder, `""` for the folder itself) of the instance folder
/// `dir`. Every folder on the way stays inside it. Resolves with the paths
/// written, from the instance folder, with `/` slashes. With `placed`, only
/// the files it names go, where it says.
pub fn install(
    kept: &Path,
    dir: &str,
    target: &str,
    placed: Option<Vec<Placed>>,
) -> Result<Vec<String>, String> {
    let root = instance_root(dir)?;
    let base_segments = relative_segments(target)?;
    let base = confined_dir(&root, &root, &base_segments)?;
    let mut written = Vec::new();
    let there = list_files(kept)?;
    let placed = match placed {
        Some(placed) => placed
            .into_iter()
            .filter(|file| there.binary_search(&file.from).is_ok())
            .collect(),
        None => there
            .into_iter()
            .map(|file| Placed {
                to: file.clone(),
                from: file,
                once: false,
            })
            .collect::<Vec<_>>(),
    };
    for Placed { from, to, once } in placed {
        let mut segments = relative_segments(&to)?;
        let Some(name) = segments.pop() else {
            continue;
        };
        let folder = confined_dir(&root, &base, &segments)?;
        if once && fs::symlink_metadata(folder.join(&name)).is_ok() {
            continue;
        }
        let destination = prepare_file(&folder, &name)?;
        let mut source = kept.to_path_buf();
        source.extend(from.split('/'));
        fs::copy(&source, &destination).map_err(|_| COPY_FAILED.to_string())?;
        if once {
            continue;
        }
        let mut shown = base_segments.clone();
        shown.extend(segments);
        shown.push(name);
        written.push(shown.join("/"));
    }
    Ok(written)
}

/// Keeps what the user picked for a mod (see keep) and lists its files
#[tauri::command]
pub async fn keep_local_mod(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    local_id: String,
    source: String,
    kind: SourceKind,
    strip_root: Option<bool>,
) -> Result<Vec<String>, String> {
    let kept = kept_dir(&base_dir(&app)?, &app_id, &instance_id, &local_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        keep(&kept, Path::new(&source), kind, strip_root.unwrap_or(false))
    })
    .await
    .map_err(|_| FAILED.to_string())?
}

/// The folder a downloaded mod goes to, made when missing: the download
/// queue puts its files there, and list_local_mod lists them after
#[tauri::command]
pub fn local_mod_dir(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    local_id: String,
) -> Result<String, String> {
    let kept = kept_dir(&base_dir(&app)?, &app_id, &instance_id, &local_id)?;
    fs::create_dir_all(&kept).map_err(|_| COPY_FAILED.to_string())?;
    Ok(kept.to_string_lossy().into_owned())
}

/// The files kept for a mod
#[tauri::command]
pub async fn list_local_mod(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    local_id: String,
) -> Result<Vec<String>, String> {
    let kept = kept_dir(&base_dir(&app)?, &app_id, &instance_id, &local_id)?;
    tauri::async_runtime::spawn_blocking(move || list_files(&kept))
        .await
        .map_err(|_| FAILED.to_string())?
}

/// Copies a mod's kept files into the instance folder `dir` (see install)
#[tauri::command]
pub async fn install_local_mod(
    app: tauri::AppHandle,
    dir: String,
    app_id: String,
    instance_id: String,
    local_id: String,
    target: Option<String>,
    placed: Option<Vec<Placed>>,
) -> Result<Vec<String>, String> {
    let kept = kept_dir(&base_dir(&app)?, &app_id, &instance_id, &local_id)?;
    let record = record_of(&app, &app_id, &instance_id)?;
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    tauri::async_runtime::spawn_blocking(move || {
        recorded(&record, &dir, &local_id, || {
            install(&kept, &dir, target.as_deref().unwrap_or(""), placed)
        })
    })
    .await
    .map_err(|_| FAILED.to_string())?
}

/// Forgets what was kept for a mod. Its files in the instance folder are
/// removed by their list (see mods::remove).
#[tauri::command]
pub async fn delete_local_mod(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    local_id: String,
) -> Result<(), String> {
    let kept = kept_dir(&base_dir(&app)?, &app_id, &instance_id, &local_id)?;
    tauri::async_runtime::spawn_blocking(move || match fs::remove_dir_all(&kept) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(FAILED.to_string()),
    })
    .await
    .map_err(|_| FAILED.to_string())?
}

/// Moves the mods in the folder `from` to `to`, where some may be already
fn move_kept(from: &Path, to: &Path) -> std::io::Result<()> {
    let mods = match fs::read_dir(from) {
        Ok(mods) => mods,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    fs::create_dir_all(to)?;
    for entry in mods {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if target.is_dir() {
            fs::remove_dir_all(&target)?;
        }
        fs::rename(entry.path(), target)?;
    }
    fs::remove_dir(from)
}

/// Gives what is kept for an instance's mods (the user's own, and which files
/// each put in its folder) to another version of the app, which takes over
/// that folder.
#[tauri::command]
pub async fn rename_instance_data(
    app: tauri::AppHandle,
    app_id: String,
    from: String,
    to: String,
) -> Result<(), CommandError> {
    let failed = || CommandError::new(RENAME_FAILED);
    if ![&app_id, &from, &to].iter().all(|id| is_plain_name(id)) {
        return Err(CommandError::new(UNSAFE_PATH));
    }
    let kept = base_dir(&app).map_err(|_| failed())?.join("local-mods");
    let kept = kept.join(&app_id);
    let records = (
        record_of(&app, &app_id, &from)?,
        record_of(&app, &app_id, &to)?,
    );
    tauri::async_runtime::spawn_blocking(move || {
        move_kept(&kept.join(from), &kept.join(to)).map_err(|_| failed())?;
        rename_record(&records.0, &records.1).map_err(|_| failed())
    })
    .await
    .map_err(|_| failed())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use std::io::Write;

    #[test]
    fn refuses_ids_that_are_not_plain_names() {
        let base = Path::new("base");
        assert_eq!(
            kept_dir(base, "app", "1", "local:abc").unwrap(),
            base.join("local-mods").join("app").join("1").join("abc")
        );
        for (app, instance, local) in [
            ("..", "1", "a"),
            ("app", "a/b", "a"),
            ("app", "1", "local:.."),
            ("app", "1", "c:x"),
            ("", "1", "a"),
        ] {
            assert_eq!(
                kept_dir(base, app, instance, local),
                Err(UNSAFE_PATH.into()),
                "{app} {instance} {local}"
            );
        }
    }

    #[test]
    fn gives_the_mods_to_another_instance() {
        let base = scratch("rename-instance-data");
        let (old, new) = (base.join("old"), base.join("new"));
        // An instance without any is fine
        move_kept(&old, &new).unwrap();
        assert!(!new.exists());

        for (dir, text) in [
            (old.join("a"), "a"),
            (old.join("b"), "b"),
            (new.join("b"), "x"),
        ] {
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("mod.txt"), text).unwrap();
        }
        move_kept(&old, &new).unwrap();
        assert!(!old.exists());
        for name in ["a", "b"] {
            let kept = fs::read_to_string(new.join(name).join("mod.txt")).unwrap();
            assert_eq!(kept, name);
        }

        let (from, to) = (base.join("old.json"), base.join("new.json"));
        rename_record(&from, &to).unwrap();
        fs::write(&from, "{}").unwrap();
        rename_record(&from, &to).unwrap();
        assert!(!from.exists() && to.exists());
    }

    #[test]
    fn keeps_a_folder_and_installs_it_under_a_target() {
        let dir = scratch("local-mod-folder");
        let source = dir.join("source");
        fs::create_dir_all(source.join("sub")).unwrap();
        fs::write(source.join("a.txt"), "a").unwrap();
        fs::write(source.join("sub").join("b.txt"), "b").unwrap();
        let kept = dir.join("kept");
        fs::create_dir_all(&kept).unwrap();
        fs::write(kept.join("old.txt"), "gone").unwrap();

        let files = keep(&kept, &source, SourceKind::Folder, false).unwrap();
        assert_eq!(files, ["a.txt", "sub/b.txt"]);
        assert!(!kept.join("old.txt").exists());

        let game = dir.join("game");
        let written = install(&kept, game.to_str().unwrap(), "Mods/x", None).unwrap();
        assert_eq!(written, ["Mods/x/a.txt", "Mods/x/sub/b.txt"]);
        assert_eq!(
            fs::read_to_string(game.join("Mods").join("x").join("sub").join("b.txt")).unwrap(),
            "b"
        );
        assert_eq!(
            install(&kept, game.to_str().unwrap(), "../out", None),
            Err(UNSAFE_PATH.into())
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn puts_files_where_it_is_told() {
        let dir = scratch("local-mod-placed");
        let kept = dir.join("kept");
        let game = dir.join("game");
        fs::create_dir_all(kept.join("plugins")).unwrap();
        fs::create_dir_all(game.join("config")).unwrap();
        for name in ["plugins/a.dll", "a.cfg", "b.cfg", "readme.md"] {
            fs::write(kept.join(name), "new").unwrap();
        }
        fs::write(game.join("config/a.cfg"), "mine").unwrap();
        let placed = |from: &str, to: &str, once| Placed {
            from: from.into(),
            to: to.into(),
            once,
        };
        let written = install(
            &kept,
            game.to_str().unwrap(),
            "",
            Some(vec![
                placed("plugins/a.dll", "BepInEx/plugins/A/a.dll", false),
                placed("a.cfg", "config/a.cfg", true),
                placed("b.cfg", "config/b.cfg", true),
                placed("missing", "missing", false),
            ]),
        )
        .unwrap();
        // The player's files are theirs, not the mod's
        assert_eq!(written, ["BepInEx/plugins/A/a.dll"]);
        let read = |name: &str| fs::read_to_string(game.join(name)).unwrap();
        assert_eq!(read("BepInEx/plugins/A/a.dll"), "new");
        assert_eq!(read("config/a.cfg"), "mine");
        assert_eq!(read("config/b.cfg"), "new");
        assert!(!game.join("readme.md").exists());
        let out = vec![placed("a.cfg", "../a.cfg", false)];
        assert_eq!(
            install(&kept, game.to_str().unwrap(), "", Some(out)),
            Err(UNSAFE_PATH.into())
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn keeps_a_file_and_unpacks_a_zip() {
        let dir = scratch("local-mod-zip");
        let file = dir.join("plugin.dll");
        fs::write(&file, "dll").unwrap();
        let kept = dir.join("kept");
        assert_eq!(
            keep(&kept, &file, SourceKind::File, false).unwrap(),
            ["plugin.dll"]
        );

        let zip_path = dir.join("mod.zip");
        {
            let mut zip = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("Mod/data/x.cfg", options).unwrap();
            zip.write_all(b"x").unwrap();
            zip.start_file("Mod/readme.txt", options).unwrap();
            zip.write_all(b"r").unwrap();
            zip.finish().unwrap();
        }
        assert_eq!(
            keep(&kept, &zip_path, SourceKind::Zip, true).unwrap(),
            ["data/x.cfg", "readme.txt"]
        );
        // The wrong kind, or nothing there, keeps nothing
        assert_eq!(
            keep(&kept, &zip_path, SourceKind::Folder, false),
            Err(SOURCE_MISSING.into())
        );
        assert_eq!(
            keep(&kept, &dir.join("missing"), SourceKind::File, false),
            Err(SOURCE_MISSING.into())
        );
        assert_eq!(list_files(&dir.join("nothing")), Err(NOT_KEPT.into()));
        fs::remove_dir_all(&dir).unwrap();
    }
}
