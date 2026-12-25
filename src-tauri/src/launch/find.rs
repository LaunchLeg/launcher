//! Finding the file to start in an instance folder, for an app whose
//! registry names none.
//!
//! The walk stays inside the folder: links and junctions are never followed,
//! folders the launcher or the system keep there (the `.proton` prefix, any
//! dot-folder) are skipped, and it stops at a set depth and number of
//! entries. What it finds is ranked so the game comes first: at the top of
//! the folder before anything deeper, then named like the game, and large. Installers, redistributables,
//! crash reporters and engine helpers are left out.

use std::{
    collections::VecDeque,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

use serde::Serialize;

use crate::error::CommandError;

pub const FIND_FAILED: &str = "errors.launcher.find_executable_failed";

/// Folders below the instance folder that are looked in; files in the
/// instance folder itself are at depth 0
const MAX_DEPTH: usize = 4;
/// Entries read before the walk gives up on the rest
const MAX_ENTRIES: usize = 20_000;
/// Candidates returned, best first
const MAX_CANDIDATES: usize = 30;

/// A file that may be the game
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutableCandidate {
    /// Relative to the instance folder, with `/` between folders
    pub path: String,
    pub size: u64,
}

/// Folders that hold what a game installs along with it, the launcher's own
/// files, or an engine's tools, never the game itself (lower case)
const SKIPPED_DIRS: &[&str] = &[
    "__installer",
    "__macosx",
    "__redist",
    "__support",
    "_commonredist",
    "_redist",
    "battleye",
    "commonredist",
    "compatdata",
    "crashpad",
    "crashreporter",
    "directx",
    "dotnet",
    "dotnetfx",
    "easyanticheat",
    "engine",
    "installer",
    "installers",
    "java",
    "jre",
    "monobleedingedge",
    "pfx",
    "prereqs",
    "prerequisites",
    "redist",
    "redistributable",
    "redistributables",
    "vcredist",
];

/// Parts of a file's name (lower case, without its extension) that mark it
/// as not the game: installers, uninstallers, updaters, crash reporters,
/// browser and anti-cheat helpers
const SKIPPED_NAME_PARTS: &[&str] = &[
    "anticheat",
    "battleye",
    "beservice",
    "bugreport",
    "cefprocess",
    "crash",
    "directx",
    "dotnet",
    "errorreport",
    "install",
    "prereq",
    "qtwebengine",
    "redist",
    "setup",
    "subprocess",
    "updater",
    "uploader",
    "webhelper",
];

/// Whole names (lower case, without extension) of runtimes and tools games
/// ship next to them, Source engine ones among them
const SKIPPED_NAMES: &[&str] = &[
    "7z",
    "7za",
    "captioncompiler",
    "dmxconvert",
    "elementviewer",
    "hammer",
    "hlmv",
    "java",
    "javaw",
    "notification_helper",
    "oalinst",
    "physxupdateloader",
    "python",
    "pythonw",
    "shadercompile",
    "srcds",
    "studiomdl",
    "vbsp",
    "vconsole2",
    "vpk",
    "vrad",
    "vvis",
];

/// Whether the walk goes into a folder of this name
fn walks_into(name: &str) -> bool {
    let name = name.to_lowercase();
    // The Proton prefix and anything hidden; Unity's data folder holds
    // thousands of files and never the game
    !(name.starts_with('.') || name.ends_with("_data") || SKIPPED_DIRS.contains(&name.as_str()))
}

/// A file name split into its stem and lower-cased extension
fn split_name(name: &str) -> (&str, String) {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, ext.to_lowercase()),
        _ => (name, String::new()),
    }
}

/// Whether a file's name rules it out, whatever the system
fn skipped_name(stem: &str) -> bool {
    let stem = stem.to_lowercase();
    stem.starts_with("unins")
        || SKIPPED_NAMES.contains(&stem.as_str())
        || SKIPPED_NAME_PARTS.iter().any(|part| stem.contains(part))
}

/// Extensions a native Linux game may have; a file without one counts too
const LINUX_EXTENSIONS: &[&str] = &[
    "x86_64", "x86", "x64", "amd64", "aarch64", "arm64", "bin", "elf",
];

/// Whether a file is worth reading to see if it is an ELF program. Shared
/// libraries are ELF files too, and are left out by name.
fn linux_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    if lower.ends_with(".so") || lower.contains(".so.") {
        return false;
    }
    let (_, ext) = split_name(name);
    ext.is_empty() || LINUX_EXTENSIONS.contains(&ext.as_str())
}

/// Whether the file starts like an ELF program. HTTPS downloads lose the
/// execute permission, so that is not asked for.
fn is_elf(path: &Path) -> bool {
    let mut magic = [0u8; 4];
    fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .is_ok()
        && magic == *b"\x7fELF"
}

/// Whether a file found by the walk may be the game for `os`. A name close
/// to the game's is kept even when it looks like a helper's: Crashlands is
/// a game, not a crash reporter.
fn is_candidate(os: &str, name: &str, path: &Path, names: &[String]) -> bool {
    let (stem, ext) = split_name(name);
    if skipped_name(stem) && name_match(stem, names) < 2 {
        return false;
    }
    match os {
        "windows" => ext == "exe",
        "linux" => linux_name(name) && is_elf(path),
        _ => false,
    }
}

/// Letters and digits only, lower case: "SCP: Secret Lab" is "scpsecretlab"
fn normalize(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// How close a file's name is to one of the game's names: 3 the same,
/// 2 one holds the other, 1 it holds a word of one, 0 none of that
fn name_match(stem: &str, names: &[String]) -> i64 {
    let stem = normalize(stem);
    if stem.is_empty() {
        return 0;
    }
    names
        .iter()
        .map(|name| {
            let whole = normalize(name);
            if whole.is_empty() {
                0
            } else if whole == stem {
                3
            } else if (whole.len() >= 3 && stem.contains(&whole))
                || (stem.len() >= 3 && whole.contains(&stem))
            {
                2
            } else if name
                .split(|c: char| !c.is_alphanumeric())
                .map(normalize)
                .any(|word| word.len() >= 3 && stem.contains(&word))
            {
                1
            } else {
                0
            }
        })
        .max()
        .unwrap_or(0)
}

/// The game's own name in an Unreal shipping program's, such as `Game` in
/// `Game-Win64-Shipping`
fn unreal_game(stem: &str) -> Option<&str> {
    let lower = stem.to_lowercase();
    let cut = lower.strip_suffix("-shipping")?;
    let cut = ["-win64", "-win32", "-wingdk", "-linux", "-linuxarm64"]
        .iter()
        .find_map(|platform| cut.strip_suffix(platform))
        .unwrap_or(cut);
    // Lower-casing keeps ASCII lengths, which these suffixes are
    stem.get(..cut.len())
}

/// Folders between the instance folder and a file: 0 for one at the top
fn depth(path: &str) -> usize {
    path.matches('/').count()
}

/// How likely a file is the game among those at its depth; higher is
/// better. A name like the game's counts most (an Unreal shipping program
/// by the game's name in it), and size adds up to 10: a helper is a few
/// hundred KB, a game many MB.
fn score(path: &str, size: u64, names: &[String]) -> i64 {
    let name = path.rsplit('/').next().unwrap_or(path);
    let (stem, _) = split_name(name);
    let size_score = (size.max(1) as f64 / 65_536.0).log2().clamp(0.0, 10.0) as i64;
    name_match(unreal_game(stem).unwrap_or(stem), names) * 10 + size_score
}

/// Candidates best first. A file at the top of the instance folder comes
/// before any in a folder below it, as that is where a game keeps what
/// starts it (Unreal's small program there starts the shipping one);
/// deeper folders count only when the top has none. Within a depth the
/// score decides, then the shorter path, then the name.
pub fn rank(mut found: Vec<ExecutableCandidate>, names: &[String]) -> Vec<ExecutableCandidate> {
    found.sort_by_cached_key(|candidate| {
        (
            depth(&candidate.path),
            -score(&candidate.path, candidate.size, names),
            candidate.path.len(),
            candidate.path.to_lowercase(),
        )
    });
    found.truncate(MAX_CANDIDATES);
    found
}

/// Every file in `root` (canonical) that may be the game for `os`, in the
/// order the walk met them. `names` are the game's names (see is_candidate).
pub fn walk(root: &Path, os: &str, names: &[String]) -> Vec<ExecutableCandidate> {
    walk_files(root, walks_into, |name, path| {
        is_candidate(os, name, path, names)
    })
}

/// Every file in `root` (canonical) that `wanted` takes, by its name and
/// path, in the folders whose names `walks_into` lets it enter
pub fn walk_files(
    root: &Path,
    walks_into: impl Fn(&str) -> bool,
    wanted: impl Fn(&str, &Path) -> bool,
) -> Vec<ExecutableCandidate> {
    let mut found = Vec::new();
    let mut seen = 0usize;
    // Folders to read, with their path from the root
    let mut queue: VecDeque<(PathBuf, String, usize)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), String::new(), 0));
    while let Some((dir, relative, depth)) = queue.pop_front() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > MAX_ENTRIES {
                return found;
            }
            // Not followed: a link may lead out of the folder
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            let path = if relative.is_empty() {
                name.clone()
            } else {
                format!("{relative}/{name}")
            };
            if kind.is_dir() {
                // A junction is a folder to file_type on Windows: one that
                // resolves elsewhere is left out
                if depth < MAX_DEPTH && walks_into(&name) {
                    let full = entry.path();
                    if fs::canonicalize(&full).is_ok_and(|real| real.starts_with(root)) {
                        queue.push_back((full, path, depth + 1));
                    }
                }
            } else if kind.is_file() && wanted(&name, &entry.path()) {
                let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
                found.push(ExecutableCandidate { path, size });
            }
        }
    }
    found
}

/// Files in `dir` that may be the game for `os` (`windows` or `linux`),
/// best first. `names` are the game's names, which a file named like one
/// of them is taken as. A folder that is not there has none.
pub fn find(dir: &str, os: &str, names: &[String]) -> Result<Vec<ExecutableCandidate>, String> {
    let root = match fs::canonicalize(dir) {
        Ok(root) => root,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(FIND_FAILED.into()),
    };
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    Ok(rank(walk(&root, os, names), names))
}

/// Tauri command: the files in an instance folder that may be the game, best
/// first. See [`find`].
#[tauri::command(async)]
pub fn find_executables(
    dir: String,
    os: String,
    names: Vec<String>,
) -> Result<Vec<ExecutableCandidate>, CommandError> {
    find(&dir, &os, &names).map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|name| name.to_string()).collect()
    }

    fn candidate(path: &str, size: u64) -> ExecutableCandidate {
        ExecutableCandidate {
            path: path.into(),
            size,
        }
    }

    fn write(root: &Path, path: &str, bytes: &[u8]) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, bytes).unwrap();
    }

    fn paths(found: &[ExecutableCandidate]) -> Vec<&str> {
        found.iter().map(|c| c.path.as_str()).collect()
    }

    #[test]
    fn leaves_out_what_is_not_the_game() {
        for name in [
            "unins000",
            "UnityCrashHandler64",
            "vc_redist.x64",
            "DXSETUP",
            "UE4PrereqSetup_x64",
            "EasyAntiCheat_EOS_Setup",
            "CrashReportClient",
            "steamerrorreporter",
            "CefSharp.BrowserSubprocess",
            "javaw",
            "Installer",
            "vconsole2",
        ] {
            assert!(skipped_name(name), "{name} was kept");
        }
        assert_eq!(unreal_game("Game-Win64-Shipping"), Some("Game"));
        assert_eq!(unreal_game("Game"), None);
        for name in ["SCPSL", "Game", "Game-Win64-Shipping", "Launcher", "hl2"] {
            assert!(!skipped_name(name), "{name} was left out");
        }
        for dir in [
            ".proton",
            ".git",
            "_CommonRedist",
            "Redist",
            "DirectX",
            "Engine",
            "Game_Data",
        ] {
            assert!(!walks_into(dir), "{dir} was walked into");
        }
        assert!(walks_into("bin"));
        assert!(walks_into("Binaries"));
    }

    #[test]
    fn linux_names_worth_reading() {
        assert!(linux_name("game.x86_64"));
        assert!(linux_name("game"));
        assert!(linux_name("Game.bin"));
        assert!(!linux_name("libsteam_api.so"));
        assert!(!linux_name("libfoo.so.6"));
        assert!(!linux_name("data.pak"));
        assert!(!linux_name("start.sh"));
    }

    #[test]
    fn names_like_the_game_count() {
        let game = names(&["SCP: Secret Laboratory", "Public"]);
        assert_eq!(name_match("scpsecretlaboratory", &game), 3);
        assert_eq!(name_match("ScpSecretLaboratory64", &game), 2);
        assert_eq!(name_match("SCPSL", &game), 1);
        assert_eq!(name_match("config", &game), 0);
    }

    #[test]
    fn the_game_ranks_first() {
        let game = names(&["Space Game"]);
        // The top of the folder comes first, however the deeper file is named
        let found = rank(
            vec![
                candidate("bin/SpaceGame.exe", 80_000_000),
                candidate("config.exe", 400_000),
            ],
            &game,
        );
        assert_eq!(paths(&found), ["config.exe", "bin/SpaceGame.exe"]);
        // Within a depth, a name like the game's beats a bigger file
        let found = rank(
            vec![
                candidate("bin/Editor.exe", 90_000_000),
                candidate("bin/SpaceGame.exe", 400_000),
            ],
            &game,
        );
        assert_eq!(paths(&found), ["bin/SpaceGame.exe", "bin/Editor.exe"]);
        // At the same depth, the bigger file
        let found = rank(
            vec![candidate("a.exe", 300_000), candidate("b.exe", 60_000_000)],
            &game,
        );
        assert_eq!(paths(&found), ["b.exe", "a.exe"]);
        // Nearer the top wins between equals
        let found = rank(
            vec![
                candidate("x/y/Game.exe", 5_000_000),
                candidate("Game.exe", 5_000_000),
            ],
            &names(&["Game"]),
        );
        assert_eq!(paths(&found), ["Game.exe", "x/y/Game.exe"]);
        // Unreal: the program at the top, which starts the shipping one
        let found = rank(
            vec![
                candidate(
                    "SpaceGame/Binaries/Win64/SpaceGame-Win64-Shipping.exe",
                    90_000_000,
                ),
                candidate("SpaceGame.exe", 300_000),
            ],
            &game,
        );
        assert_eq!(paths(&found)[0], "SpaceGame.exe");
    }

    #[test]
    fn walks_the_folder_for_windows() {
        let dir = scratch("find-windows");
        write(&dir, "Game.exe", &[0; 1000]);
        write(&dir, "unins000.exe", b"MZ");
        write(&dir, "readme.txt", b"hi");
        write(&dir, "_CommonRedist/vcredist/x.exe", b"MZ");
        write(&dir, ".proton/pfx/drive_c/windows/notepad.exe", b"MZ");
        write(&dir, "Game_Data/thing.exe", b"MZ");
        write(&dir, "bin/Tool.EXE", b"MZ");
        write(&dir, "a/b/c/d/e/deep.exe", b"MZ");
        let found = find(dir.to_str().unwrap(), "windows", &names(&["Game"])).unwrap();
        assert_eq!(paths(&found), ["Game.exe", "bin/Tool.EXE"]);
        assert_eq!(found[0].size, 1000);
        // A game named like a helper is still the game
        write(&dir, "Crashlands.exe", b"MZ");
        write(&dir, "CrashReportClient.exe", b"MZ");
        let found = find(dir.to_str().unwrap(), "windows", &names(&["Crashlands"])).unwrap();
        assert_eq!(paths(&found)[0], "Crashlands.exe");
        assert!(!paths(&found).contains(&"CrashReportClient.exe"));
        // Depth 4 is still looked in
        write(&dir, "a/b/c/d/ok.exe", b"MZ");
        let found = find(dir.to_str().unwrap(), "windows", &[]).unwrap();
        assert!(paths(&found).contains(&"a/b/c/d/ok.exe"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn walks_the_folder_for_linux() {
        let dir = scratch("find-linux");
        write(&dir, "game.x86_64", b"\x7fELF\x02\x01\x01\0");
        write(&dir, "game", b"#!/bin/sh\n");
        write(&dir, "libsteam_api.so", b"\x7fELF\x02\x01\x01\0");
        write(&dir, "Game.exe", b"MZ");
        let found = find(dir.to_str().unwrap(), "linux", &names(&["Game"])).unwrap();
        assert_eq!(paths(&found), ["game.x86_64"]);
        assert!(find(dir.to_str().unwrap(), "macos", &[])
            .unwrap()
            .is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_missing_folder_has_none() {
        let dir = scratch("find-missing").join("not-there");
        assert!(find(dir.to_str().unwrap(), "windows", &[])
            .unwrap()
            .is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn junctions_are_not_followed() {
        let outside = scratch("find-outside-junction");
        write(&outside, "Other.exe", b"MZ");
        let dir = scratch("find-junction");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dir.join("out"))
            .arg(&outside)
            .output()
            .unwrap();
        assert!(made.status.success(), "mklink failed");
        assert!(dir.join("out").join("Other.exe").exists());
        assert!(find(dir.to_str().unwrap(), "windows", &[])
            .unwrap()
            .is_empty());
        let _ = fs::remove_dir(dir.join("out"));
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(outside);
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        let outside = scratch("find-outside");
        write(&outside, "Other.exe", b"MZ");
        let dir = scratch("find-links");
        std::os::unix::fs::symlink(&outside, dir.join("out")).unwrap();
        std::os::unix::fs::symlink(outside.join("Other.exe"), dir.join("Linked.exe")).unwrap();
        assert!(find(dir.to_str().unwrap(), "windows", &[])
            .unwrap()
            .is_empty());
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(outside);
    }
}
