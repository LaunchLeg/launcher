//! Removing a mod's files by its record, in real temporary folders.

use super::*;
use crate::files::confine::{confined_dir, prepare_file, tests::scratch};

/// An instance folder with its record, and the launcher's own calls on it
struct Game {
    base: PathBuf,
    root: PathBuf,
    file: PathBuf,
}

impl Game {
    /// A folder the game was installed into by the launcher
    fn new(name: &str) -> Self {
        let game = Self::empty(name);
        game.base_download(&[("game.exe", "game"), ("Data/a.pak", "pak")]);
        game
    }

    fn empty(name: &str) -> Self {
        let base = scratch(&format!("mod-files-{name}"));
        fs::create_dir_all(base.join("game")).unwrap();
        let root = fs::canonicalize(base.join("game")).unwrap();
        let file = base.join("records").join("game").join("1.json");
        Self { base, root, file }
    }

    /// A folder from before there were records
    fn old(name: &str, files: &[(&str, &str)]) -> Self {
        let game = Self::empty(name);
        for (path, text) in files {
            game.put(path, text);
        }
        game
    }

    fn dir(&self) -> &str {
        self.root.to_str().unwrap()
    }

    fn put(&self, path: &str, text: &str) {
        let target = self.root.join(path);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(target, text).unwrap();
    }

    fn read(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.root.join(path)).ok()
    }

    // Writes the way every download does, through files::confine
    fn write(&self, path: &str, text: &str) {
        let mut segments = relative_segments(path).unwrap();
        let name = segments.pop().unwrap();
        let folder = confined_dir(&self.root, &self.root, &segments).unwrap();
        fs::write(prepare_file(&folder, &name).unwrap(), text).unwrap();
    }

    fn download(&self, mod_id: Option<&str>, key: &str, files: &[(&str, &str)], complete: bool) {
        let session = begin_download(
            &self.file,
            self.dir(),
            mod_id.map(String::from),
            key.to_string(),
        )
        .unwrap();
        for (path, text) in files {
            self.write(path, text);
        }
        if let Some(session) = session {
            finish(session, complete, &[]).unwrap();
        }
    }

    fn base_download(&self, files: &[(&str, &str)]) {
        self.download(None, "base", files, true);
    }

    fn install(&self, mod_id: &str, files: &[(&str, &str)]) {
        self.download(Some(mod_id), "dl", files, true);
    }

    fn start(&self, mods: &[&str]) {
        let mods = mods.iter().map(|id| id.to_string()).collect();
        change(&self.file, &self.root, Change::Start { mods }).unwrap();
    }

    fn remove_with(&self, mod_id: &str, options: RemoveOptions) -> Removal {
        remove(&self.file, &self.root, mod_id, &options).unwrap()
    }

    fn remove(&self, mod_id: &str) -> Removal {
        self.remove_with(mod_id, RemoveOptions::default())
    }

    fn patch(&self, path: &str, text: &str) {
        if let Some(session) = begin_patch(&self.file, self.dir(), None).unwrap() {
            self.put(path, text);
            finish(session, true, &[]).unwrap();
        }
    }
}

impl Drop for Game {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

fn list(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

fn on(mods: &[&str]) -> RemoveOptions {
    RemoveOptions {
        enabled: list(mods),
        ..RemoveOptions::default()
    }
}

#[test]
fn removes_only_what_the_mod_added_and_its_empty_folders() {
    let game = Game::new("added");
    game.install("m", &[("Mods/m/a.dll", "a"), ("Data/m.pak", "m")]);
    // Written by the game meanwhile, or later
    game.put("Mods/m/log.txt", "log");
    game.put("saves/1.sav", "save");
    let removal = game.remove("m");
    assert_eq!(removal.removed, 2);
    assert!(removal.replaced.is_empty() && removal.changed.is_empty());
    assert_eq!(game.read("Mods/m/a.dll"), None);
    assert_eq!(game.read("Mods/m/log.txt").as_deref(), Some("log"));
    assert_eq!(game.read("saves/1.sav").as_deref(), Some("save"));
    assert_eq!(game.read("Data/a.pak").as_deref(), Some("pak"));
    fs::remove_file(game.root.join("Mods/m/log.txt")).unwrap();

    game.install("m", &[("Mods/m/a.dll", "a")]);
    game.remove("m");
    assert!(!game.root.join("Mods").exists());
    // Nothing is left to remove again
    assert_eq!(game.remove("m"), Removal::default());
    assert_eq!(game.read("game.exe").as_deref(), Some("game"));
}

#[test]
fn files_that_appear_during_a_download_are_not_the_mods() {
    let game = Game::new("during");
    let session = begin_download(&game.file, game.dir(), Some("m".into()), "dl".into())
        .unwrap()
        .unwrap();
    game.put("saves/2.sav", "save");
    game.write("m.dll", "m");
    finish(session, true, &[]).unwrap();
    assert_eq!(game.remove("m").removed, 1);
    assert_eq!(game.read("saves/2.sav").as_deref(), Some("save"));
}

#[test]
fn never_deletes_a_file_of_the_game_it_replaced() {
    let game = Game::new("replaced");
    game.install("m", &[("DATA/A.PAK", "modded"), ("m.dll", "m")]);
    // Again, over its own: still the game's file under it
    game.install("m", &[("Data/a.pak", "modded 2"), ("m.dll", "m")]);
    let removal = game.remove_with(
        "m",
        RemoveOptions {
            // Even when the registry's list names it
            patterns: list(&["Data/", "m.dll"]),
            ..RemoveOptions::default()
        },
    );
    assert_eq!(removal.removed, 1);
    assert_eq!(removal.replaced.len(), 1);
    assert_eq!(game.read("Data/a.pak").as_deref(), Some("modded 2"));
}

#[test]
fn never_deletes_a_file_the_games_downloads_bring() {
    let game = Game::new("game-list");
    game.install("m", &[("Data/b.pak", "m"), ("m.dll", "m")]);
    let removal = game.remove_with(
        "m",
        RemoveOptions {
            game_files: list(&["data\\B.pak"]),
            patterns: list(&["Data/b.pak"]),
            ..RemoveOptions::default()
        },
    );
    assert_eq!(removal.replaced, ["Data/b.pak"]);
    assert_eq!(game.read("Data/b.pak").as_deref(), Some("m"));

    // The game's update brings a file the mod added
    let game = Game::new("game-update");
    game.install("m", &[("Data/b.pak", "m")]);
    game.base_download(&[("Data/b.pak", "the game's own")]);
    assert_eq!(game.remove("m"), Removal::default());
    assert_eq!(game.read("Data/b.pak").as_deref(), Some("the game's own"));
}

#[test]
fn keeps_and_names_files_changed_since() {
    let game = Game::new("changed");
    game.install("m", &[("m.cfg", "x=1"), ("m.ini", "x=1"), ("m.dll", "m")]);
    game.put("m.cfg", "x=1234");
    // The same size, another content
    game.put("m.ini", "x=2");
    let later = fs::metadata(game.root.join("m.ini"))
        .unwrap()
        .modified()
        .unwrap()
        + std::time::Duration::from_secs(5);
    let ini = fs::File::options()
        .write(true)
        .open(game.root.join("m.ini"))
        .unwrap();
    ini.set_modified(later).unwrap();
    // Only touched: still the mod's
    let dll = fs::File::options()
        .write(true)
        .open(game.root.join("m.dll"))
        .unwrap();
    dll.set_modified(later).unwrap();
    drop((ini, dll));
    let removal = game.remove_with(
        "m",
        RemoveOptions {
            patterns: list(&["regex:^m"]),
            ..RemoveOptions::default()
        },
    );
    assert_eq!(removal.changed, ["m.cfg", "m.ini"]);
    assert_eq!(removal.removed, 1);
    assert_eq!(game.read("m.cfg").as_deref(), Some("x=1234"));
    assert_eq!(game.read("m.ini").as_deref(), Some("x=2"));
    assert_eq!(game.read("m.dll"), None);
}

#[test]
fn a_patch_of_the_launcher_is_not_a_change_of_the_players() {
    let game = Game::new("patched");
    game.install("m", &[("m.cfg", "x=1"), ("n.cfg", "y=1"), ("o.cfg", "z=1")]);
    game.patch("m.cfg", "x=patched");
    game.patch("n.cfg", "y=patched");
    // Undone since, without the launcher's record of it
    game.put("n.cfg", "y=1");
    // The player's edit stays theirs through a patch
    game.put("o.cfg", "z=mine");
    game.patch("o.cfg", "z=mine, patched");
    let removal = game.remove("m");
    assert_eq!(removal.changed, ["o.cfg"]);
    assert_eq!(removal.removed, 2);
    assert_eq!(game.read("m.cfg"), None);
    assert_eq!(game.read("n.cfg"), None);
}

#[test]
fn keeps_what_the_player_keeps() {
    let game = Game::new("kept");
    let session = begin_download(&game.file, game.dir(), Some("m".into()), "dl".into())
        .unwrap()
        .unwrap();
    game.write("cfg/m.cfg", "x");
    game.write("cfg/n.cfg", "x");
    game.write("m.dll", "m");
    finish(session, true, &list(&["cfg/m.cfg"])).unwrap();
    let removal = game.remove_with(
        "m",
        RemoveOptions {
            keep: list(&["cfg/"]),
            patterns: list(&["regex:.*cfg$"]),
            ..RemoveOptions::default()
        },
    );
    assert_eq!(removal.removed, 1);
    assert!(removal.changed.is_empty());
    assert!(game.read("cfg/m.cfg").is_some());
    assert!(game.read("cfg/n.cfg").is_some());
    // A list that can't be read removes nothing
    game.install("m", &[("m.dll", "m")]);
    for options in [
        RemoveOptions {
            keep: list(&["regex:("]),
            ..RemoveOptions::default()
        },
        RemoveOptions {
            patterns: list(&["regex:("]),
            ..RemoveOptions::default()
        },
    ] {
        assert!(remove(&game.file, &game.root, "m", &options).is_err());
        assert!(game.read("m.dll").is_some());
    }
}

#[test]
fn keeps_what_another_mod_that_is_on_has() {
    let game = Game::new("shared");
    game.install("a", &[("lib.dll", "from a"), ("a.dll", "a")]);
    game.install("b", &[("lib.dll", "from b"), ("b.dll", "b")]);
    let both = shared(&game.file, &game.root);
    assert_eq!(
        both,
        [SharedFile {
            path: "lib.dll".into(),
            mods: list(&["a", "b"]),
            holder: Some("b".into()),
        }]
    );
    // The list names b's file too
    let removal = game.remove_with(
        "a",
        RemoveOptions {
            patterns: list(&["regex:dll$"]),
            ..on(&["b"])
        },
    );
    assert_eq!(removal.removed, 1);
    assert_eq!(game.read("lib.dll").as_deref(), Some("from b"));
    assert!(game.read("b.dll").is_some());
    assert!(shared(&game.file, &game.root).is_empty());
    game.remove("b");
    assert_eq!(game.read("lib.dll"), None);
}

#[test]
fn removing_the_winner_leaves_its_file_until_the_other_comes_again() {
    let game = Game::new("winner");
    game.install("a", &[("lib.dll", "from a")]);
    game.install("b", &[("lib.dll", "from b")]);
    game.remove_with("b", on(&["a"]));
    assert_eq!(game.read("lib.dll").as_deref(), Some("from b"));
    let open = shared(&game.file, &game.root);
    assert_eq!((open.len(), &open[0].holder), (1, &None));

    game.install("a", &[("lib.dll", "from a")]);
    assert!(shared(&game.file, &game.root).is_empty());

    // Turned off before it came again: b's version goes with it
    game.install("b", &[("lib.dll", "from b")]);
    game.remove_with("b", on(&["a"]));
    assert_eq!(game.remove("a").removed, 1);
    assert_eq!(game.read("lib.dll"), None);
}

#[test]
fn the_games_file_stays_the_games_under_several_mods() {
    let game = Game::new("under");
    game.install("a", &[("Data/a.pak", "from a")]);
    game.install("b", &[("Data/a.pak", "from b")]);
    game.remove_with("a", on(&["b"]));
    let removal = game.remove("b");
    assert_eq!(removal.replaced, ["Data/a.pak"]);
    assert!(game.read("Data/a.pak").is_some());
}

#[test]
fn a_file_no_mod_brings_any_more_stops_counting() {
    let game = Game::new("settled");
    game.install("a", &[("lib.dll", "from a"), ("old.dll", "a")]);
    game.install("b", &[("lib.dll", "from b"), ("old.dll", "b")]);
    game.remove_with("b", on(&["a"]));
    game.base_download(&[("Data/a.pak", "pak")]);
    // a's new version has no old.dll
    game.install("a", &[("lib.dll", "from a")]);
    let settled = Change::Settled { mods: list(&["a"]) };
    change(&game.file, &game.root, settled).unwrap();
    assert!(shared(&game.file, &game.root).is_empty());
    // Still removed with it
    assert_eq!(game.remove("a").removed, 2);
    assert_eq!(game.read("old.dll"), None);
}

#[test]
fn another_option_takes_only_the_old_ones_files() {
    let game = Game::new("option");
    game.download(Some("m"), "shared", &[("m/core.dll", "core")], true);
    game.download(Some("m"), "english", &[("m/en/text.txt", "en")], true);
    let removal = game.remove_with(
        "m",
        RemoveOptions {
            still: Some(list(&["shared", "polish"])),
            ..RemoveOptions::default()
        },
    );
    assert_eq!(removal.removed, 1);
    assert!(game.read("m/core.dll").is_some());
    assert!(!game.root.join("m/en").exists());
    game.download(Some("m"), "polish", &[("m/pl/text.txt", "pl")], true);
    assert_eq!(game.remove("m").removed, 2);
    assert!(!game.root.join("m").exists());
}

#[test]
fn a_switch_remembers_the_files_it_left() {
    let game = Game::new("switch");
    let old = [("Data/a.pak", "modded"), ("m.cfg", "x=1"), ("m.dll", "m")];
    game.download(Some("m"), "v1", &old, true);
    game.put("m.cfg", "x=mine");
    let removal = game.remove_with(
        "m",
        RemoveOptions {
            still: Some(list(&["v2"])),
            ..RemoveOptions::default()
        },
    );
    assert_eq!(removal.removed, 1);
    game.download(Some("m"), "v2", &[("m2.dll", "m")], true);
    // Neither is in the new version; turning it off still names them
    let removal = game.remove("m");
    assert_eq!(removal.replaced, ["Data/a.pak"]);
    assert_eq!(removal.changed, ["m.cfg"]);
    assert_eq!(game.read("m.cfg").as_deref(), Some("x=mine"));
}

#[test]
fn a_stopped_download_counts_only_what_it_wrote() {
    let game = Game::new("stopped");
    let session = begin_download(&game.file, game.dir(), Some("m".into()), "dl".into())
        .unwrap()
        .unwrap();
    // Named by the download, but never reached
    note_all(&game.root, ["Data/a.pak", "m2.dll", "../outside.txt"]);
    game.write("m1.dll", "half");
    finish(session, false, &[]).unwrap();
    let removal = game.remove("m");
    assert_eq!(removal.removed, 1);
    assert!(removal.replaced.is_empty());
    assert_eq!(game.read("Data/a.pak").as_deref(), Some("pak"));
}

#[test]
fn a_download_cut_short_by_closing_goes_on_as_the_mods() {
    let game = Game::new("crash");
    let first = begin_download(&game.file, game.dir(), Some("m".into()), "dl".into())
        .unwrap()
        .unwrap();
    game.write("m1.dll", "half");
    // Closed: the session is lost, nothing was recorded
    lock(&SESSIONS).retain(|session| session.id != first);
    game.install("m", &[("m1.dll", "whole"), ("Data/a.pak", "modded")]);
    let removal = game.remove("m");
    assert_eq!(removal.removed, 1);
    assert_eq!(removal.replaced, ["Data/a.pak"]);
    assert_eq!(game.read("m1.dll"), None);
    assert!(!journal_path(&game.file).exists());
}

#[test]
fn installs_from_before_records_go_by_the_registrys_list() {
    let old = [("game.exe", "game"), ("m.dll", "old"), ("n.dll", "old")];
    let game = Game::old("old", &old);
    // No record at all: the list, as before
    let options = |patterns: &[&str]| RemoveOptions {
        patterns: list(patterns),
        ..RemoveOptions::default()
    };
    assert_eq!(game.remove("m"), Removal::default());
    assert_eq!(game.remove_with("m", options(&["n.dll"])).removed, 1);
    game.put("n.dll", "old");

    // An update of it finds its own files there: they may be the game's, so
    // only the list removes them
    game.install("m", &[("m.dll", "new"), ("n.dll", "new"), ("o.dll", "new")]);
    let removal = game.remove_with("m", options(&["m.dll"]));
    assert_eq!(removal.removed, 2);
    assert_eq!(removal.replaced, ["n.dll"]);
    assert_eq!(game.read("m.dll"), None);
    assert_eq!(game.read("n.dll").as_deref(), Some("new"));

    // A mod turned on since finds what isn't its own
    game.start(&["fresh"]);
    game.install("fresh", &[("game.exe", "modded")]);
    let removal = game.remove_with("fresh", options(&["game.exe"]));
    assert_eq!(removal.replaced, ["game.exe"]);
    assert!(game.read("game.exe").is_some());
}

#[test]
fn a_record_is_only_good_for_its_folder() {
    let game = Game::new("moved");
    game.install("m", &[("m.dll", "m")]);
    let to = game.base.join("elsewhere");
    fs::create_dir_all(&to).unwrap();
    for name in ["m.dll", "game.exe"] {
        fs::copy(game.root.join(name), to.join(name)).unwrap();
    }
    // Another folder the entry points to now: nothing is known of it
    let removal = remove(&game.file, &to, "m", &RemoveOptions::default()).unwrap();
    assert_eq!(removal, Removal::default());
    assert!(to.join("m.dll").exists());

    change(&game.file, &to, Change::Moved).unwrap();
    let removal = remove(&game.file, &to, "m", &RemoveOptions::default()).unwrap();
    assert_eq!(removal.removed, 1);
    assert!(to.join("game.exe").exists());
    change(&game.file, &to, Change::Forget).unwrap();
    assert!(!game.file.exists());
    change(&game.file, &to, Change::Forget).unwrap();
}

#[test]
fn a_new_install_in_the_same_folder_starts_a_new_record() {
    let game = Game::new("again");
    game.install("m", &[("m.dll", "m")]);
    for name in ["m.dll", "game.exe"] {
        fs::remove_file(game.root.join(name)).unwrap();
    }
    fs::remove_dir_all(game.root.join("Data")).unwrap();
    game.base_download(&[("game.exe", "game"), ("m.dll", "the game's now")]);
    assert_eq!(game.remove("m"), Removal::default());
    assert!(game.read("m.dll").is_some());
}

#[test]
fn a_record_that_names_paths_outside_deletes_nothing_there() {
    let game = Game::new("outside");
    fs::write(game.base.join("neighbour.txt"), "x").unwrap();
    game.install("m", &[("m.dll", "m")]);
    let mut record = load(&game.file, &game.root).unwrap();
    let files = record.mods.get_mut("m").unwrap();
    let mut entry = files["m.dll"].clone();
    let (size, time) = quick(&game.base.join("neighbour.txt")).unwrap();
    entry.path = "../neighbour.txt".into();
    entry.print = Print {
        size,
        time,
        hash: None,
    };
    files.insert("../neighbour.txt".into(), entry);
    save(&game.file, &record).unwrap();
    game.remove("m");
    assert!(game.base.join("neighbour.txt").exists());
    assert!(game.read("m.dll").is_none());
}

#[cfg(windows)]
#[test]
fn never_deletes_through_a_junction() {
    let game = Game::new("junction");
    game.install("m", &[("Mods/m.dll", "m")]);
    // The player moved the folder elsewhere and linked it
    let outside = game.base.join("outside");
    fs::rename(game.root.join("Mods"), &outside).unwrap();
    crate::files::confine::tests::junction(&game.root.join("Mods"), &outside);
    let removal = game.remove("m");
    assert_eq!(removal.changed, ["Mods/m.dll"]);
    assert!(outside.join("m.dll").exists());
    assert!(game.root.join("Mods").exists());
}

#[test]
fn an_archive_is_recorded_by_what_it_unpacks() {
    let game = Game::new("archive");
    let input = game.base.join("m.zip");
    let mut zip = zip::ZipWriter::new(fs::File::create(&input).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    for (name, text) in [("BepInEx/core/x.dll", "x"), ("Data/a.pak", "modded")] {
        zip.start_file(name, options).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    recorded(&game.file, game.dir(), "local:1", || {
        crate::files::archive::extract_archive_into(&input, &game.root, &game.root, false, None)
    })
    .unwrap();
    let removal = game.remove("local:1");
    assert_eq!(removal.removed, 1);
    assert_eq!(removal.replaced, ["Data/a.pak"]);
    assert!(!game.root.join("BepInEx").exists());
}

#[cfg(windows)]
#[test]
fn a_file_in_use_stays_recorded_for_the_next_try() {
    use std::os::windows::fs::OpenOptionsExt;
    let game = Game::new("in-use");
    game.install("m", &[("a.dll", "a"), ("b.dll", "b")]);
    let open = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(game.root.join("a.dll"))
        .unwrap();
    assert!(remove(&game.file, &game.root, "m", &RemoveOptions::default()).is_err());
    drop(open);
    assert_eq!(game.remove("m").removed, 1);
    assert_eq!(game.read("a.dll"), None);
}
