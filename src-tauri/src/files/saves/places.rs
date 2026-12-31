//! Where saves may be: the folders a registry's paths start from, and the
//! files its paths name in them.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

use serde::{Deserialize, Serialize};

use super::{failed, FAILED};
use crate::{
    error::CommandError,
    files::confine::relative_segments,
    launch::{
        compat::command::prefix_dir,
        paths::{outside_protected, resolve_lenient},
    },
    system::steam_shortcuts::account_in_use,
};

const UNSAFE: &str = "errors.saves.unsafe_path";
const PROTECTED: &str = "errors.saves.protected";
const TOO_BIG: &str = "errors.saves.too_big";

/// The base of a folder the player picked
const CUSTOM: &str = "custom";
pub const INSTALL: &str = "install";
/// `userdata/<account>` in Steam's folder, with a folder per app id
pub const STEAM: &str = "steamUserData";

/// More than any game's saves: a path that takes in more is a wrong one
const MAX_FILES: usize = 50_000;
pub const MAX_BYTES: u64 = 8 * 1024 * 1024 * 1024;

/// Files or folders in one of the known folders. `*` and `?` in a name stand
/// for any characters and any one.
#[derive(Debug, Clone, Deserialize)]
pub struct SaveRule {
    pub base: String,
    pub path: String,
    /// The only files it takes of those, see `chosen`; all without any
    #[serde(skip)]
    pub only: Vec<String>,
}

impl SaveRule {
    /// The folder the player picked, or what they chose in it
    pub fn custom(only: Vec<String>) -> Self {
        Self {
            base: CUSTOM.into(),
            path: String::new(),
            only,
        }
    }

    /// The names on the way to what it lists. Refuses one that leaves its
    /// folder, or stands for the whole of it.
    fn segments(&self) -> Result<Vec<String>, CommandError> {
        if self.base == CUSTOM {
            return Ok(Vec::new());
        }
        let refused = || CommandError::new(UNSAFE).with("path", &self.path);
        let segments = relative_segments(&self.path).map_err(|_| refused())?;
        let first = segments.first().ok_or_else(refused)?;
        // The user's folders hold more than games: which one of theirs is
        // never left open
        let open = if self.base == INSTALL {
            first.chars().all(|c| matches!(c, '*' | '?' | '.'))
        } else if self.base == STEAM {
            // Only a game's folder: Steam's own settings are there too
            !first.chars().all(|c| c.is_ascii_digit())
        } else {
            first.contains(['*', '?'])
        };
        if open {
            return Err(refused());
        }
        Ok(segments)
    }
}

/// A file that is there now
#[derive(Debug, Clone)]
pub struct SaveFile {
    /// `<base>/<path in it>`, with "/" slashes: its name in a backup
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub modified: Option<SystemTime>,
}

/// Something in the folder the player picked, for them to choose from
#[derive(Debug, PartialEq, Serialize)]
pub struct FolderEntry {
    pub name: String,
    pub folder: bool,
    /// None for a folder
    pub size: Option<u64>,
}

/// The folders paths start from, on this machine and for this instance
pub struct Places {
    bases: BTreeMap<&'static str, PathBuf>,
    /// What no path may take in whole
    protected: Vec<PathBuf>,
    /// The launcher's own folders: nothing in them is a game's save
    launcher: Vec<PathBuf>,
}

/// A Windows known folder, wherever the user moved it
#[cfg(windows)]
fn known_folder(id: &windows::core::GUID) -> Option<PathBuf> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT},
    };
    // SAFETY: the string is copied before it is freed, as the call asks
    unsafe {
        let text = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let path = text.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(text.as_ptr() as *const _));
        path
    }
}

/// The user's own folders on this system
fn host_bases() -> BTreeMap<&'static str, PathBuf> {
    let mut bases = BTreeMap::new();
    let mut add = |name, dir: Option<PathBuf>| {
        if let Some(dir) = dir {
            bases.insert(name, dir);
        }
    };
    add("home", dirs::home_dir());
    add("documents", dirs::document_dir());
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::{
            FOLDERID_LocalAppDataLow, FOLDERID_ProgramData, FOLDERID_PublicDocuments,
            FOLDERID_SavedGames,
        };
        add("savedGames", known_folder(&FOLDERID_SavedGames));
        add("appData", dirs::config_dir());
        add("localAppData", dirs::data_local_dir());
        add("localLow", known_folder(&FOLDERID_LocalAppDataLow));
        add("publicDocuments", known_folder(&FOLDERID_PublicDocuments));
        add("programData", known_folder(&FOLDERID_ProgramData));
    }
    #[cfg(not(windows))]
    {
        add("config", dirs::config_dir());
        add("data", dirs::data_dir());
    }
    bases
}

/// The user's folders in a Proton prefix, as a Windows game sees them
fn prefix_bases(prefix: &Path) -> BTreeMap<&'static str, PathBuf> {
    let root = if prefix.join("pfx").exists() {
        prefix.join("pfx")
    } else {
        prefix.to_path_buf()
    };
    let drive = root.join("drive_c");
    let users = drive.join("users");
    let user = users.join("steamuser");
    // What older Wine versions called it
    let documents = [user.join("Documents"), user.join("My Documents")]
        .into_iter()
        .find(|dir| dir.is_dir())
        .unwrap_or_else(|| user.join("Documents"));
    let app_data = user.join("AppData");
    BTreeMap::from([
        ("documents", documents),
        ("savedGames", user.join("Saved Games")),
        ("appData", app_data.join("Roaming")),
        ("localAppData", app_data.join("Local")),
        ("localLow", app_data.join("LocalLow")),
        ("publicDocuments", users.join("Public").join("Documents")),
        ("programData", drive.join("ProgramData")),
        ("home", user),
    ])
}

impl Places {
    /// The folders for an instance: in its Proton prefix for Windows files
    /// on Linux, else the user's own
    pub fn here(
        install_dir: &Path,
        variant: &str,
        executable: &str,
        prefix: Option<&str>,
        launcher: Vec<PathBuf>,
    ) -> Self {
        let host = host_bases();
        let proton = cfg!(target_os = "linux") && variant == "windows";
        let mut bases = if proton {
            dirs::home_dir()
                .and_then(|home| prefix_dir(prefix, &install_dir.join(executable), &home))
                .map(|dir| prefix_bases(&dir))
                .unwrap_or_default()
        } else {
            host.clone()
        };
        // Steam itself runs outside of the prefix
        if let Some((_, dir)) = account_in_use() {
            bases.insert(STEAM, dir);
        }
        Self::new(install_dir, bases, host.into_values().collect(), launcher)
    }

    pub fn new(
        install_dir: &Path,
        mut bases: BTreeMap<&'static str, PathBuf>,
        mut protected: Vec<PathBuf>,
        launcher: Vec<PathBuf>,
    ) -> Self {
        bases.insert(INSTALL, install_dir.to_path_buf());
        protected.extend(bases.values().cloned());
        protected.extend(launcher.iter().cloned());
        Self {
            bases,
            protected,
            launcher,
        }
    }

    /// Adds the folder the player picked. Refuses one that is, or holds, a
    /// known folder: it would take in far more than saves.
    pub fn with_custom(mut self, folder: &Path) -> Result<Self, CommandError> {
        self.check(folder)?;
        self.bases.insert(CUSTOM, folder.to_path_buf());
        Ok(self)
    }

    /// Whether what is at `path` may be backed up and replaced whole
    pub fn check(&self, path: &Path) -> Result<(), CommandError> {
        let inside_launcher = |real: &Path| {
            self.launcher
                .iter()
                .filter_map(|dir| resolve_lenient(dir))
                .any(|dir| real.starts_with(dir))
        };
        match outside_protected(path, &self.protected) {
            Some(real) if !inside_launcher(&real) => Ok(()),
            _ => Err(CommandError::new(PROTECTED).with("path", dunce::simplified(path).display())),
        }
    }

    pub fn base(&self, name: &str) -> Option<&Path> {
        self.bases.get(name).map(PathBuf::as_path)
    }

    pub fn bases(&self) -> impl Iterator<Item = (&'static str, &Path)> {
        self.bases.iter().map(|(name, dir)| (*name, dir.as_path()))
    }

    /// What is in the folder the player picked, or in one inside it: folders
    /// first, links left out. One that isn't there has nothing.
    pub fn list_custom(&self, path: &str) -> Result<Vec<FolderEntry>, CommandError> {
        let segments =
            relative_segments(path).map_err(|_| CommandError::new(UNSAFE).with("path", path))?;
        let Some(mut dir) = self.base(CUSTOM).and_then(|dir| fs::canonicalize(dir).ok()) else {
            return Ok(Vec::new());
        };
        for segment in &segments {
            dir.push(segment);
            if !fs::symlink_metadata(&dir).is_ok_and(|meta| meta.is_dir()) {
                return Ok(Vec::new());
            }
        }
        self.check(&dir)?;
        let mut entries: Vec<FolderEntry> = fs::read_dir(&dir)
            .map_err(|err| failed(&dir, &err))?
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let meta = fs::symlink_metadata(entry.path()).ok()?;
                if !meta.is_dir() && !meta.is_file() {
                    return None;
                }
                Some(FolderEntry {
                    name: entry.file_name().into_string().ok()?,
                    folder: meta.is_dir(),
                    size: meta.is_file().then_some(meta.len()),
                })
            })
            .collect();
        entries.sort_by_key(|entry| (!entry.folder, entry.name.to_lowercase()));
        Ok(entries)
    }

    /// The files the rules name now, by their name in a backup. A base this
    /// system doesn't have has none.
    pub fn scan(&self, rules: &[SaveRule]) -> Result<Vec<SaveFile>, CommandError> {
        let mut files = BTreeMap::new();
        let mut bytes = 0u64;
        // Looked at all the same, so they count as well
        let mut left_out = 0;
        for rule in rules {
            let segments = rule.segments()?;
            let Some(root) = self
                .base(&rule.base)
                .and_then(|dir| fs::canonicalize(dir).ok())
            else {
                continue;
            };
            let mut found = vec![(root, rule.base.clone())];
            for segment in &segments {
                found = found
                    .iter()
                    .flat_map(|(dir, name)| {
                        named(dir, segment)
                            .into_iter()
                            .map(move |entry| (dir.join(&entry), format!("{name}/{entry}")))
                    })
                    .collect();
            }
            while let Some((path, name)) = found.pop() {
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if meta.is_dir() {
                    // The first of a tree is the one to check; those in it
                    // can only be further from a protected folder, and are
                    // checked all the same
                    self.check(&path)?;
                    for entry in fs::read_dir(&path).map_err(|err| failed(&path, &err))? {
                        let entry = entry.map_err(|err| failed(&path, &err))?;
                        // A name that isn't text can't go in a backup by it
                        if let Some(file) = entry.file_name().to_str() {
                            found.push((entry.path(), format!("{name}/{file}")));
                        }
                    }
                } else if meta.is_file() {
                    if !takes(&rule.only, &name) {
                        left_out += 1;
                        if files.len() + left_out > MAX_FILES {
                            return Err(CommandError::new(TOO_BIG).with("path", &rule.path));
                        }
                        continue;
                    }
                    let file = SaveFile {
                        name: name.clone(),
                        path,
                        size: meta.len(),
                        modified: meta.modified().ok(),
                    };
                    let size = file.size;
                    if files.insert(name, file).is_none() {
                        bytes += size;
                    }
                    if bytes > MAX_BYTES || files.len() + left_out > MAX_FILES {
                        return Err(CommandError::new(TOO_BIG).with("path", &rule.path));
                    }
                }
                // Links lead elsewhere and are left alone
            }
        }
        Ok(files.into_values().collect())
    }
}

/// The names in `dir` that `segment` stands for, whatever their case, links
/// left out
fn named(dir: &Path, segment: &str) -> Vec<String> {
    let real = |path: &Path| fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_symlink());
    if !segment.contains(['*', '?']) && !cfg!(windows) && real(&dir.join(segment)) {
        return vec![segment.to_string()];
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| matches(segment, name) && real(&dir.join(name)))
        .collect();
    names.sort();
    names
}

/// Whether `name` fits `pattern`, whatever the case
pub fn matches(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.to_lowercase().chars().collect();
    let name: Vec<char> = name.to_lowercase().chars().collect();
    let (mut p, mut n) = (0, 0);
    // Where to go on from when what follows the last `*` doesn't fit
    let mut back: Option<(usize, usize)> = None;
    while n < name.len() {
        if p < pattern.len() && pattern[p] == '*' {
            back = Some((p, n));
            p += 1;
        } else if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if let Some((star, from)) = back {
            back = Some((star, from + 1));
            p = star + 1;
            n = from + 1;
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

/// Whether the player's choice `only` takes the file at `path` in the folder
/// they picked. An entry with a slash is a path from that folder
/// ("/slot1.sav", "/profiles"), one without a name at any depth ("*.sav");
/// a folder stands for all in it. An empty choice takes everything.
fn chosen(only: &[String], path: &[&str]) -> bool {
    only.is_empty()
        || only.iter().any(|entry| {
            let entry = entry.replace('\\', "/");
            let names: Vec<&str> = entry.split('/').filter(|name| !name.is_empty()).collect();
            match names[..] {
                [] => false,
                [name] if !entry.trim_end_matches('/').contains('/') => {
                    path.iter().any(|part| matches(name, part))
                }
                _ => {
                    names.len() <= path.len() && names.iter().zip(path).all(|(a, b)| matches(a, b))
                }
            }
        })
}

/// `chosen`, for a file by its name in a backup
pub fn takes(only: &[String], name: &str) -> bool {
    let path: Vec<&str> = name.split('/').skip(1).collect();
    chosen(only, &path)
}

/// A name in a backup as its base and the path in it, when the rules name
/// it: a backup only ever goes back where saves are looked for
pub fn restorable(name: &str, rules: &[SaveRule]) -> Option<(String, Vec<String>)> {
    let (base, path) = name.split_once('/')?;
    let segments = relative_segments(path).ok()?;
    if segments.is_empty() {
        return None;
    }
    rules
        .iter()
        .filter(|rule| rule.base == base)
        .filter_map(|rule| rule.segments().ok())
        .any(|rule| {
            rule.len() <= segments.len() && rule.iter().zip(&segments).all(|(a, b)| matches(a, b))
        })
        .then(|| (base.to_string(), segments))
}

/// The error for a base that isn't there to restore into
pub fn no_base(name: &str) -> CommandError {
    CommandError::new(FAILED)
        .with("path", name)
        .with("reason", "")
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    pub fn rule(base: &str, path: &str) -> SaveRule {
        SaveRule {
            base: base.into(),
            path: path.into(),
            only: Vec::new(),
        }
    }

    pub fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// A made-up home with its folders, an install folder and the launcher's
    pub fn made_up(home: &Path) -> Places {
        for dir in ["Documents", "AppData/Roaming/Launcher", "Games/game"] {
            fs::create_dir_all(home.join(dir)).unwrap();
        }
        let bases = BTreeMap::from([
            ("home", home.to_path_buf()),
            ("documents", home.join("Documents")),
            ("appData", home.join("AppData/Roaming")),
            (STEAM, home.join("Steam/userdata/11")),
        ]);
        Places::new(
            &home.join("Games/game"),
            bases,
            Vec::new(),
            vec![home.join("AppData/Roaming/Launcher")],
        )
    }

    fn names(files: Vec<SaveFile>) -> Vec<String> {
        files.into_iter().map(|file| file.name).collect()
    }

    #[test]
    fn finds_folders_files_and_patterns() {
        let home = scratch("saves-find");
        let places = made_up(&home);
        write(&home.join("Documents/My Games/Game/1/a.sav"), "a");
        write(&home.join("Documents/My Games/Other/b.sav"), "b");
        write(&home.join("Games/game/saves/slot1.sav"), "c");
        write(&home.join("Games/game/saves/readme.txt"), "d");
        write(&home.join("Games/game/profile.dat"), "e");
        write(
            &home.join("Steam/userdata/11/730/local/cfg/config.cfg"),
            "f",
        );
        let found = places
            .scan(&[
                rule("documents", "my games\\game/"),
                rule("install", "saves/*.sav"),
                rule("install", "profile.dat"),
                rule("install", "profile.dat"),
                rule("nowhere", "x"),
                rule("steamUserData", "730/local/cfg/*.cfg"),
                rule("appData", "Missing"),
            ])
            .unwrap();
        assert_eq!(
            names(found),
            [
                "documents/My Games/Game/1/a.sav",
                "install/profile.dat",
                "install/saves/slot1.sav",
                "steamUserData/730/local/cfg/config.cfg"
            ]
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn refuses_paths_that_leave_or_take_in_a_whole_folder() {
        let home = scratch("saves-refuse");
        let places = made_up(&home);
        let key = |base: &str, path: &str| places.scan(&[rule(base, path)]).unwrap_err().key;
        for (base, path) in [
            ("documents", ""),
            ("documents", "./"),
            ("documents", "*"),
            ("documents", "My*/Game"),
            ("documents", "../secret"),
            ("documents", "/etc"),
            ("documents", "C:\\Windows"),
            ("steamUserData", "config"),
            ("steamUserData", "*/local"),
            ("install", "*"),
            ("install", "*.*"),
            ("install", "saves/../.."),
        ] {
            assert_eq!(key(base, path), UNSAFE, "{base} {path}");
        }
        // Another known folder, one holding one, and the launcher's own
        write(&home.join("AppData/Roaming/Launcher/library/x"), "x");
        for (base, path) in [
            ("home", "Documents"),
            ("home", "AppData"),
            ("home", "Games"),
            ("appData", "Launcher"),
            ("appData", "Launcher/library"),
        ] {
            assert_eq!(key(base, path), PROTECTED, "{base} {path}");
        }
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_picked_folder_may_not_hold_a_known_one() {
        let home = scratch("saves-custom");
        let picked = home.join("Documents/Saves");
        write(&picked.join("a/b.sav"), "b");
        let refused = |dir: &Path| made_up(&home).with_custom(dir).err().map(|err| err.key);
        assert_eq!(refused(&home).as_deref(), Some(PROTECTED));
        assert_eq!(refused(&home.join("Documents")).as_deref(), Some(PROTECTED));
        assert_eq!(refused(Path::new("relative")).as_deref(), Some(PROTECTED));
        let places = made_up(&home).with_custom(&picked).unwrap();
        assert_eq!(
            names(places.scan(&[SaveRule::custom(Vec::new())]).unwrap()),
            ["custom/a/b.sav"]
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn takes_only_what_the_player_chose() {
        let home = scratch("saves-chosen");
        let picked = home.join("Documents/Game");
        for file in [
            "save.dat",
            "config.ini",
            "old/save.dat",
            "slots/1.sav",
            "slots/deep/2.SAV",
            "logs/a.log",
        ] {
            write(&picked.join(file), "x");
        }
        let places = made_up(&home).with_custom(&picked).unwrap();
        let found = |only: &[&str]| {
            let only = only.iter().map(|entry| entry.to_string()).collect();
            names(places.scan(&[SaveRule::custom(only)]).unwrap())
        };
        assert_eq!(found(&[]).len(), 6);
        assert_eq!(found(&["/save.dat"]), ["custom/save.dat"]);
        assert_eq!(
            found(&["save.dat"]),
            ["custom/old/save.dat", "custom/save.dat"]
        );
        let slots = ["custom/slots/1.sav", "custom/slots/deep/2.SAV"];
        assert_eq!(found(&["/slots"]), slots);
        assert_eq!(found(&["slots/"]), slots);
        assert_eq!(found(&["*.sav"]), slots);
        assert_eq!(found(&["slots\\*.sav"]), [slots[0]]);
        assert!(found(&["/", "/missing"]).is_empty());

        // What there is to choose from
        let listed = |path: &str| -> Vec<(String, bool)> {
            let entries = places.list_custom(path).unwrap();
            entries.into_iter().map(|e| (e.name, e.folder)).collect()
        };
        let entry = |name: &str, folder| (name.to_string(), folder);
        assert_eq!(
            listed(""),
            [
                entry("logs", true),
                entry("old", true),
                entry("slots", true),
                entry("config.ini", false),
                entry("save.dat", false),
            ]
        );
        assert_eq!(
            listed("slots"),
            [entry("deep", true), entry("1.sav", false)]
        );
        assert!(listed("missing").is_empty());
        assert_eq!(places.list_custom("../..").unwrap_err().key, UNSAFE);
        fs::remove_dir_all(home).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        use std::os::unix::fs::symlink;
        let home = scratch("saves-links");
        let places = made_up(&home);
        write(&home.join("secret/key"), "k");
        write(&home.join("Documents/Game/a.sav"), "a");
        symlink(home.join("secret"), home.join("Documents/Game/out")).unwrap();
        symlink(home.join("secret/key"), home.join("Documents/Game/key")).unwrap();
        symlink(home.join("secret"), home.join("Documents/Linked")).unwrap();
        let found = places
            .scan(&[rule("documents", "Game"), rule("documents", "Linked")])
            .unwrap();
        assert_eq!(names(found), ["documents/Game/a.sav"]);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_prefix_has_the_windows_folders() {
        let prefix = scratch("saves-prefix");
        let user = prefix.join("pfx/drive_c/users/steamuser");
        fs::create_dir_all(user.join("My Documents")).unwrap();
        let bases = prefix_bases(&prefix);
        assert_eq!(bases["documents"], user.join("My Documents"));
        assert_eq!(bases["localLow"], user.join("AppData").join("LocalLow"));
        assert_eq!(bases["home"], user);
        assert_eq!(
            bases["publicDocuments"],
            prefix.join("pfx/drive_c/users/Public/Documents")
        );
        fs::remove_dir_all(prefix).unwrap();
    }

    #[test]
    fn patterns_match_whole_names() {
        assert!(matches("save*.dat", "Save01.DAT"));
        assert!(matches("*", ""));
        assert!(matches("7656*", "76561198000000000"));
        assert!(matches("a?c", "abc"));
        assert!(matches("*a*b", "xaxbab"));
        assert!(!matches("a?c", "ac"));
        assert!(!matches("save", "saves"));
    }

    #[test]
    fn only_files_the_rules_name_go_back() {
        let rules = [rule("documents", "Game"), rule("install", "saves/*.sav")];
        assert!(restorable("documents/Game/a/b", &rules).is_some());
        assert!(restorable("install/saves/1.sav", &rules).is_some());
        for name in [
            "documents/Other/a",
            "documents/Game/../../x",
            "install/saves/1.exe",
            "home/.profile",
            "documents",
        ] {
            assert!(restorable(name, &rules).is_none(), "{name}");
        }
    }
}
