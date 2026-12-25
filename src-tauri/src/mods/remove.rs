//! Removing a mod's files when it is turned off.
//!
//! A registry lists them as files::rules reads them; a folder listed is
//! removed with everything in it. Files the player keeps (a `keep` list, see
//! files::keep) stay, and so does a folder with one of them in it.
//!
//! Only the instance folder is walked, and links are removed as links, never
//! followed, so nothing outside of it can match.

use std::{collections::HashSet, fs, path::Path};

use crate::files::rules::Rules;

pub const REMOVE_FAILED: &str = "errors.remove_files.failed";
pub const INVALID_PATTERN: &str = "errors.remove_files.invalid_pattern";

/// Removes the files of the instance folder `dir` that `patterns` lists,
/// but none that `keep` lists, and returns how many went. A folder that is
/// not there has nothing to remove. Stops at nothing: every match is tried,
/// then a failure is reported.
pub fn remove_matching(dir: &Path, patterns: &[String], keep: &[String]) -> Result<u64, String> {
    remove_matching_except(dir, patterns, keep, &HashSet::new())
}

/// `remove_matching` that also leaves the files `except` names, as paths from
/// the folder in lower case with "/" slashes
pub fn remove_matching_except(
    dir: &Path,
    patterns: &[String],
    keep: &[String],
    except: &HashSet<String>,
) -> Result<u64, String> {
    let rules = Rules::parse(patterns).map_err(|_| INVALID_PATTERN.to_string())?;
    let keep = Rules::parse(keep).map_err(|_| crate::files::keep::INVALID_PATTERN.to_string())?;
    if rules.is_empty() {
        return Ok(0);
    }
    let root = match fs::canonicalize(dir) {
        Ok(root) => root,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(_) => return Err(REMOVE_FAILED.into()),
    };
    let mut outcome = Outcome::default();
    let stays = |path: &str| keep.matches_file(path) || except.contains(&path.to_lowercase());
    walk(&root, "", &rules, &stays, &mut outcome);
    if outcome.failed {
        Err(REMOVE_FAILED.into())
    } else {
        Ok(outcome.removed)
    }
}

#[derive(Default)]
struct Outcome {
    removed: u64,
    failed: bool,
}

/// Returns whether a kept file stays in `dir`, so that it stays too
fn walk(
    dir: &Path,
    prefix: &str,
    rules: &Rules,
    stays: &dyn Fn(&str) -> bool,
    outcome: &mut Outcome,
) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        outcome.failed = true;
        return false;
    };
    let mut kept = false;
    for entry in entries {
        let Ok(entry) = entry else {
            outcome.failed = true;
            continue;
        };
        // A name that is not text cannot be listed by a registry
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let relative = format!("{prefix}{name}");
        if crate::files::is_launcher_path(&relative) {
            continue;
        }
        // Not followed: a link is only ever an entry of its own
        let Ok(kind) = entry.file_type() else {
            outcome.failed = true;
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            let inside = walk(&path, &format!("{relative}/"), rules, stays, outcome);
            kept |= inside;
            if !inside && rules.covers_folder(&relative) && fs::remove_dir(&path).is_err() {
                outcome.failed = true;
            }
        } else if rules.matches_file(&relative)
            || (kind.is_symlink() && rules.covers_folder(&relative))
        {
            if stays(&relative) {
                kept = true;
                continue;
            }
            let removed = if kind.is_symlink() {
                crate::files::confine::remove_link(&path)
            } else {
                fs::remove_file(&path)
            };
            match removed {
                Ok(()) => outcome.removed += 1,
                Err(_) => outcome.failed = true,
            }
        }
    }
    kept
}

#[tauri::command]
pub async fn remove_files(
    app: tauri::AppHandle,
    dir: String,
    patterns: Vec<String>,
    keep: Option<Vec<String>>,
) -> Result<u64, String> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    let keep = keep.unwrap_or_default();
    tokio::task::spawn_blocking(move || remove_matching(Path::new(&dir), &patterns, &keep))
        .await
        .map_err(|_| REMOVE_FAILED.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn remove(dir: &Path, patterns: &[String]) -> Result<u64, String> {
        remove_matching(dir, patterns, &[])
    }

    fn lines(list: &[&str]) -> Vec<String> {
        list.iter().map(|line| line.to_string()).collect()
    }

    fn touch(root: &Path, path: &str) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "x").unwrap();
    }

    fn instance(name: &str) -> std::path::PathBuf {
        let dir = scratch(name);
        for file in [
            "game.exe",
            "BepInEx/plugins/Mod.dll",
            "BepInEx/plugins/Other.dll",
            "BepInEx/config/mod.cfg",
            "doorstop_config.ini",
        ] {
            touch(&dir, file);
        }
        dir
    }

    #[test]
    fn blank_list_removes_nothing() {
        let dir = instance("remove-blank");
        assert_eq!(remove(&dir, &[]).unwrap(), 0);
        assert_eq!(remove(&dir, &lines(&["", "  "])).unwrap(), 0);
        assert!(dir.join("game.exe").exists());
        assert!(dir.join("BepInEx/plugins/Mod.dll").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn literal_paths_match_whole_in_any_case() {
        let dir = instance("remove-literal");
        let removed = remove(
            &dir,
            &lines(&["bepinex\\plugins\\mod.dll", "Plugins/Other.dll"]),
        )
        .unwrap();
        assert_eq!(removed, 1);
        assert!(!dir.join("BepInEx/plugins/Mod.dll").exists());
        // Not a path from the instance folder, so not matched
        assert!(dir.join("BepInEx/plugins/Other.dll").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn patterns_match_nested_paths() {
        let dir = instance("remove-regex");
        let removed = remove(&dir, &lines(&[r"regex:^BepInEx/plugins/.*\.dll$"])).unwrap();
        assert_eq!(removed, 2);
        assert!(dir.join("BepInEx/config/mod.cfg").exists());
        assert!(dir.join("BepInEx/plugins").is_dir());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn folders_go_whole() {
        let dir = instance("remove-folder");
        let removed = remove(&dir, &lines(&["BepInEx/", "doorstop_config.ini"])).unwrap();
        assert_eq!(removed, 4);
        assert!(!dir.join("BepInEx").exists());
        assert!(dir.join("game.exe").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn keeps_what_the_player_keeps() {
        let dir = instance("remove-keep");
        let removed = remove_matching(
            &dir,
            &lines(&["BepInEx/", "doorstop_config.ini"]),
            &lines(&["BepInEx/config/", "regex:^doorstop"]),
        )
        .unwrap();
        assert_eq!(removed, 2);
        assert!(!dir.join("BepInEx/plugins").exists());
        // The folder stays around what stays in it
        assert!(dir.join("BepInEx/config/mod.cfg").exists());
        assert!(dir.join("doorstop_config.ini").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn never_removes_the_kept_files_put_aside() {
        let dir = instance("remove-stash");
        touch(
            &dir,
            &format!("{}/BepInEx/config/mod.cfg", crate::files::keep::STASH),
        );
        remove(&dir, &lines(&["regex:.*"])).unwrap();
        assert!(dir
            .join(crate::files::keep::STASH)
            .join("BepInEx/config/mod.cfg")
            .exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn invalid_pattern_removes_nothing() {
        let dir = instance("remove-invalid");
        assert!(remove(&dir, &lines(&["game.exe", "regex:("])).is_err());
        assert!(dir.join("game.exe").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn never_leaves_the_folder() {
        let dir = scratch("remove-outside");
        touch(&dir, "instance/game.exe");
        touch(&dir, "neighbour/game.exe");
        let removed = remove(
            &dir.join("instance"),
            &lines(&["../neighbour/game.exe", "regex:.*neighbour.*"]),
        )
        .unwrap();
        assert_eq!(removed, 0);
        assert!(dir.join("neighbour/game.exe").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn removes_junctions_without_following_them() {
        let dir = scratch("remove-junction");
        touch(&dir, "outside/keep.txt");
        fs::create_dir_all(dir.join("instance")).unwrap();
        crate::files::confine::tests::junction(&dir.join("instance/linked"), &dir.join("outside"));
        let removed = remove(&dir.join("instance"), &lines(&["regex:.*"])).unwrap();
        assert_eq!(removed, 1);
        assert!(!dir.join("instance/linked").exists());
        assert!(dir.join("outside/keep.txt").exists());
        // A folder rule over it takes the junction, not what it points to
        crate::files::confine::tests::junction(&dir.join("instance/linked"), &dir.join("outside"));
        remove(&dir.join("instance"), &lines(&["linked/"])).unwrap();
        assert!(dir.join("outside/keep.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn removes_links_without_following_them() {
        let dir = scratch("remove-link");
        touch(&dir, "outside/keep.txt");
        fs::create_dir_all(dir.join("instance")).unwrap();
        std::os::unix::fs::symlink(dir.join("outside"), dir.join("instance/linked")).unwrap();
        let removed = remove(&dir.join("instance"), &lines(&["regex:.*"])).unwrap();
        assert_eq!(removed, 1);
        assert!(dir.join("outside/keep.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
