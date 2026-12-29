//! Files the player keeps: a mod's or an app's `keep` list (files::rules)
//! names files that are the player's once they are there, such as a config
//! file they edit. Before a download that could overwrite them they are put
//! aside, in a hidden folder of the instance (a rename, on the same disk),
//! and they come back after it, whatever happened to it. A put-aside that
//! was cut short (the launcher closed in between) is brought back before
//! the next one.
//!
//! Only the instance folder is walked, and links are moved as links, never
//! followed.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use crate::{error::CommandError, files::rules::Rules};

/// The folder of the instance the kept files wait in, from its root
pub const STASH: &str = ".launcher-kept";

pub const INVALID_PATTERN: &str = "errors.keep_files.invalid_pattern";
const STASH_FAILED: &str = "errors.stash_files.failed";
const RESTORE_FAILED: &str = "errors.restore_files.failed";
const FIND_FAILED: &str = "errors.find_files.failed";
const CARRY_FAILED: &str = "errors.carry_kept.failed";

/// The files (and links) of `root` the rules list, as paths from it with "/"
/// slashes, in alphabetical order. The kept files put aside are not looked at.
fn matching(root: &Path, rules: &Rules) -> io::Result<Vec<String>> {
    let mut found = Vec::new();
    collect(root, "", rules, &mut found)?;
    found.sort();
    Ok(found)
}

fn collect(dir: &Path, prefix: &str, rules: &Rules, found: &mut Vec<String>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        // A name that is not text cannot be listed by a registry
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let relative = format!("{prefix}{name}");
        if crate::files::is_launcher_path(&relative) {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_dir() {
            collect(&entry.path(), &format!("{relative}/"), rules, found)?;
        } else if rules.matches_file(&relative)
            || (kind.is_symlink() && rules.covers_folder(&relative))
        {
            found.push(relative);
        }
    }
    Ok(())
}

/// Every file under `dir`, as paths from it with "/" slashes
fn all_files(dir: &Path, prefix: &str, found: &mut Vec<String>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let relative = format!("{prefix}{name}");
        if entry.file_type()?.is_dir() {
            all_files(&entry.path(), &format!("{relative}/"), found)?;
        } else {
            found.push(relative);
        }
    }
    Ok(())
}

fn move_file(from: &Path, to: &Path) -> io::Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    // Replaces a file there; a folder there is an error
    fs::rename(from, to)
}

/// The instance folder, or `None` when it isn't there
fn root_of(dir: &Path) -> io::Result<Option<PathBuf>> {
    match fs::canonicalize(dir) {
        Ok(root) => Ok(Some(root)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Brings the kept files put aside back to their places, over whatever is
/// there now, and returns how many came. Nothing put aside: nothing to do.
pub fn restore(dir: &Path) -> Result<u64, String> {
    let fail = |_| RESTORE_FAILED.to_string();
    let Some(root) = root_of(dir).map_err(fail)? else {
        return Ok(0);
    };
    let stash = root.join(STASH);
    if !stash.is_dir() {
        return Ok(0);
    }
    let mut files = Vec::new();
    all_files(&stash, "", &mut files).map_err(fail)?;
    let mut failed = false;
    let mut restored = 0;
    for file in &files {
        match move_file(&stash.join(file), &root.join(file)) {
            Ok(()) => restored += 1,
            Err(_) => failed = true,
        }
    }
    // What could not come back waits there for the next time
    if failed {
        return Err(RESTORE_FAILED.into());
    }
    fs::remove_dir_all(&stash).map_err(fail)?;
    Ok(restored)
}

/// Puts the files of the instance folder `patterns` lists aside (see the
/// module), after bringing back any left from before, and returns them.
/// When one can't be moved, the ones moved come back and nothing is aside.
pub fn stash(dir: &Path, patterns: &[String]) -> Result<Vec<String>, String> {
    let rules = Rules::parse(patterns).map_err(|_| INVALID_PATTERN.to_string())?;
    restore(dir)?;
    let fail = |_| STASH_FAILED.to_string();
    let Some(root) = root_of(dir).map_err(fail)? else {
        return Ok(Vec::new());
    };
    if rules.is_empty() {
        return Ok(Vec::new());
    }
    let files = matching(&root, &rules).map_err(fail)?;
    let stash = root.join(STASH);
    for file in &files {
        if move_file(&root.join(file), &stash.join(file)).is_err() {
            let _ = restore(dir);
            return Err(STASH_FAILED.into());
        }
    }
    Ok(files)
}

/// Copies the files of the instance folder `from` that `patterns` lists into
/// the files put aside in the folder `to`, where the next download into it
/// brings them back over its own (see the module), and returns them, as
/// paths from the folder with "/" slashes. Links are left out. Nothing changes in `from` but the files put
/// aside there coming back; on a failure, nothing is left in `to` either.
pub fn carry(from: &Path, to: &Path, patterns: &[String]) -> Result<Vec<String>, String> {
    carry_with(from, to, patterns, |file, target| fs::copy(file, target))
}

/// `carry` with what copies one file, which a test makes fail
fn carry_with(
    from: &Path,
    to: &Path,
    patterns: &[String],
    copy: impl Fn(&Path, &Path) -> std::io::Result<u64>,
) -> Result<Vec<String>, String> {
    let rules = Rules::parse(patterns).map_err(|_| INVALID_PATTERN.to_string())?;
    restore(from)?;
    let fail = |_| CARRY_FAILED.to_string();
    let Some(root) = root_of(from).map_err(fail)? else {
        return Ok(Vec::new());
    };
    if rules.is_empty() {
        return Ok(Vec::new());
    }
    let files: Vec<String> = matching(&root, &rules)
        .map_err(fail)?
        .into_iter()
        .filter(|file| {
            fs::symlink_metadata(root.join(file)).is_ok_and(|meta| meta.file_type().is_file())
        })
        .collect();
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let stash = to.join(STASH);
    let mut copied = Vec::new();
    for file in &files {
        let target = stash.join(file);
        let done = target
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| copy(&root.join(file), &target));
        // One that failed halfway may have left a part, which would come back
        // as the player's file
        copied.push(target);
        if done.is_err() {
            for target in &copied {
                let _ = fs::remove_file(target);
            }
            return Err(CARRY_FAILED.into());
        }
    }
    Ok(files)
}

/// The files of the instance folder `patterns` lists, as paths from it with
/// "/" slashes, in alphabetical order. None when the folder isn't there.
pub fn find(dir: &Path, patterns: &[String]) -> Result<Vec<String>, String> {
    let rules = Rules::parse(patterns).map_err(|_| INVALID_PATTERN.to_string())?;
    let fail = |_| FIND_FAILED.to_string();
    let Some(root) = root_of(dir).map_err(fail)? else {
        return Ok(Vec::new());
    };
    if rules.is_empty() {
        return Ok(Vec::new());
    }
    matching(&root, &rules).map_err(fail)
}

/// The paths of `paths` (from the instance folder, either slash) that
/// `patterns` lists, as given. Nothing is looked up on disk.
pub fn matching_paths(paths: &[String], patterns: &[String]) -> Result<Vec<String>, String> {
    let rules = Rules::parse(patterns).map_err(|_| INVALID_PATTERN.to_string())?;
    Ok(paths
        .iter()
        .filter(|path| {
            let path = path.replace('\\', "/");
            rules.matches_file(path.trim_start_matches("./"))
        })
        .cloned()
        .collect())
}

#[tauri::command]
pub async fn stash_files(
    app: tauri::AppHandle,
    dir: String,
    patterns: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    tokio::task::spawn_blocking(move || stash(Path::new(&dir), &patterns))
        .await
        .map_err(|_| CommandError::new(STASH_FAILED))?
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn restore_files(app: tauri::AppHandle, dir: String) -> Result<u64, CommandError> {
    // Nothing put aside, as nearly always: a seeding torrent goes on
    if !Path::new(&dir).join(STASH).is_dir() {
        return Ok(0);
    }
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    tokio::task::spawn_blocking(move || restore(Path::new(&dir)))
        .await
        .map_err(|_| CommandError::new(RESTORE_FAILED))?
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn carry_kept(
    app: tauri::AppHandle,
    from: String,
    to: String,
    patterns: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    crate::providers::torrent::seed::stop_in(&app, &from).await;
    crate::providers::torrent::seed::stop_in(&app, &to).await;
    tokio::task::spawn_blocking(move || carry(Path::new(&from), Path::new(&to), &patterns))
        .await
        .map_err(|_| CommandError::new(CARRY_FAILED))?
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn find_files(dir: String, patterns: Vec<String>) -> Result<Vec<String>, CommandError> {
    tokio::task::spawn_blocking(move || find(Path::new(&dir), &patterns))
        .await
        .map_err(|_| CommandError::new(FIND_FAILED))?
        .map_err(CommandError::from)
}

#[tauri::command]
pub fn match_files(paths: Vec<String>, patterns: Vec<String>) -> Result<Vec<String>, CommandError> {
    matching_paths(&paths, &patterns).map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn lines(list: &[&str]) -> Vec<String> {
        list.iter().map(|line| line.to_string()).collect()
    }

    fn write(root: &Path, path: &str, text: &str) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn read(root: &Path, path: &str) -> String {
        fs::read_to_string(root.join(path)).unwrap()
    }

    #[test]
    fn puts_files_aside_and_brings_them_back_over_new_ones() {
        let dir = scratch("keep-roundtrip");
        write(&dir, "BepInEx/config/mod.cfg", "mine");
        write(&dir, "BepInEx/plugins/Mod.dll", "dll");
        write(&dir, "game.ini", "mine too");
        let kept = stash(&dir, &lines(&["BepInEx/config/", "Game.ini"])).unwrap();
        assert_eq!(kept, ["BepInEx/config/mod.cfg", "game.ini"]);
        assert!(!dir.join("game.ini").exists());
        // A download brings its own copies meanwhile
        write(&dir, "BepInEx/config/mod.cfg", "theirs");
        write(&dir, "game.ini", "theirs");
        assert_eq!(restore(&dir).unwrap(), 2);
        assert_eq!(read(&dir, "BepInEx/config/mod.cfg"), "mine");
        assert_eq!(read(&dir, "game.ini"), "mine too");
        assert_eq!(read(&dir, "BepInEx/plugins/Mod.dll"), "dll");
        assert!(!dir.join(STASH).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn brings_back_what_was_left_aside_before_putting_aside_again() {
        let dir = scratch("keep-leftover");
        write(&dir, "game.ini", "mine");
        stash(&dir, &lines(&["game.ini"])).unwrap();
        // The launcher closed before the files came back
        write(&dir, "game.ini", "theirs");
        let kept = stash(&dir, &lines(&["game.ini"])).unwrap();
        assert_eq!(kept, ["game.ini"]);
        restore(&dir).unwrap();
        assert_eq!(read(&dir, "game.ini"), "mine");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn carries_kept_files_to_another_folder() {
        let dir = scratch("keep-carry");
        let old = dir.join("1.0");
        let new = dir.join("2.0");
        write(&old, "saves/1.sav", "progress");
        write(&old, "game.exe", "x");
        // One a download of the old version left aside comes along too
        write(&old, &format!("{STASH}/cfg/game.ini"), "mine");
        let carried = carry(&old, &new, &lines(&["saves/", "cfg/game.ini"])).unwrap();
        assert_eq!(carried, ["cfg/game.ini", "saves/1.sav"]);
        assert_eq!(read(&new, &format!("{STASH}/saves/1.sav")), "progress");
        assert_eq!(read(&new, &format!("{STASH}/cfg/game.ini")), "mine");
        // The old folder keeps its own, in place
        assert_eq!(read(&old, "saves/1.sav"), "progress");
        assert_eq!(read(&old, "cfg/game.ini"), "mine");
        // The next download into the new folder brings them back
        write(&new, "cfg/game.ini", "theirs");
        restore(&new).unwrap();
        assert_eq!(read(&new, "cfg/game.ini"), "mine");
        assert_eq!(read(&new, "saves/1.sav"), "progress");
        assert!(carry(&dir.join("missing"), &new, &lines(&["a"]))
            .unwrap()
            .is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn leaves_no_part_of_a_file_it_could_not_copy() {
        let dir = scratch("keep-carry-part");
        let old = dir.join("1.0");
        let new = dir.join("2.0");
        write(&old, "a.sav", "whole");
        write(&old, "b.sav", "whole");
        // As on a disk that fills up during the second file
        let copy = |file: &Path, target: &Path| {
            if file.ends_with("b.sav") {
                fs::write(target, "wh")?;
                return Err(std::io::ErrorKind::StorageFull.into());
            }
            fs::copy(file, target)
        };
        assert!(carry_with(&old, &new, &lines(&["a.sav", "b.sav"]), copy).is_err());
        assert_eq!(fs::read_dir(new.join(STASH)).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn has_nothing_to_do_without_files_or_folder() {
        let dir = scratch("keep-nothing");
        assert!(stash(&dir, &lines(&["game.ini"])).unwrap().is_empty());
        assert!(stash(&dir, &[]).unwrap().is_empty());
        assert_eq!(restore(&dir).unwrap(), 0);
        assert!(stash(&dir.join("missing"), &lines(&["a"]))
            .unwrap()
            .is_empty());
        assert!(stash(&dir, &lines(&["regex:("])).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finds_listed_files_in_order() {
        let dir = scratch("keep-find");
        write(&dir, "BASE/b.nsp", "");
        write(&dir, "BASE/a.xci", "");
        write(&dir, "BASE/readme.txt", "");
        write(&dir, &format!("{STASH}/BASE/c.nsp"), "");
        let found = find(&dir, &lines(&[r"regex:^BASE/.*[.](nsp|xci)$"])).unwrap();
        assert_eq!(found, ["BASE/a.xci", "BASE/b.nsp"]);
        assert!(find(&dir.join("missing"), &lines(&["a"]))
            .unwrap()
            .is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn matches_paths_without_looking_on_disk() {
        let matched = matching_paths(
            &lines(&[
                "cfg\\Game.ini",
                "./BepInEx/config/a.cfg",
                "bin/game.dll",
                "saves/1.sav",
            ]),
            &lines(&["cfg/game.ini", "BepInEx/config/", r"regex:^saves/"]),
        )
        .unwrap();
        assert_eq!(
            matched,
            ["cfg\\Game.ini", "./BepInEx/config/a.cfg", "saves/1.sav"]
        );
        assert!(matching_paths(&lines(&["a"]), &lines(&["regex:("])).is_err());
    }

    #[test]
    fn never_leaves_the_folder() {
        let dir = scratch("keep-outside");
        write(&dir, "instance/game.ini", "x");
        write(&dir, "neighbour/game.ini", "x");
        let kept = stash(
            &dir.join("instance"),
            &lines(&["../neighbour/game.ini", "regex:.*neighbour.*"]),
        )
        .unwrap();
        assert!(kept.is_empty());
        assert!(dir.join("neighbour/game.ini").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
