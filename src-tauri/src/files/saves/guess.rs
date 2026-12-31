//! Where a game may keep its saves when neither the registry nor the player
//! says: folders named after it where games usually save, and folders for
//! saves in its own. Only ever a proposal, which the player accepts.

use std::{
    collections::{HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use serde::Serialize;

use super::places::{Places, INSTALL, STEAM};

/// What games call the folder with only their saves
const SAVE_NAMES: [&str; 7] = [
    "save",
    "saves",
    "savegame",
    "savegames",
    "savedgames",
    "savedata",
    "saveddata",
];
/// Folders of other programs, too big to look through
const SKIPPED: [&str; 8] = [
    "microsoft",
    "packages",
    "temp",
    "programs",
    "google",
    "mozilla",
    "nvidia",
    "npmcache",
];
/// How deep a folder for saves is looked for
const DEPTH: usize = 4;
/// The folders looked at for one, at most
const MAX_DIRS: usize = 3000;
/// More than this is not only saves
const MAX_FILES: usize = 5000;
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_FOUND: usize = 5;
/// A shorter name is only taken when it is the whole of the folder's
const MIN_START: usize = 5;

/// A folder that may be the one
#[derive(Debug, Serialize)]
pub struct Guess {
    folder: PathBuf,
    files: usize,
    bytes: u64,
    /// When a file in it last changed, in milliseconds since 1970
    modified: u64,
    /// Named as the game is, not only much like it
    #[serde(skip)]
    exact: bool,
}

/// Letters and digits only, in lower case: "The Game: II" is "thegameii"
fn plain(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// "Grand Theft Auto VI" as "gtavi": its words' first letters, with numbers
/// whole. None for fewer than three words.
fn initials(name: &str) -> Option<String> {
    let words: Vec<&str> = name
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect();
    let number = |word: &str| {
        word.chars().all(|c| c.is_ascii_digit()) || word.chars().all(|c| "IVX".contains(c))
    };
    (words.len() >= 3).then(|| {
        words
            .iter()
            .map(|word| {
                if number(word) {
                    plain(word)
                } else {
                    plain(word).chars().take(1).collect()
                }
            })
            .collect()
    })
}

/// What the game's folder may be called
struct Names {
    whole: HashSet<String>,
    starts: Vec<String>,
}

impl Names {
    fn of(names: &[String]) -> Self {
        let starts: Vec<String> = names
            .iter()
            .map(|name| plain(name))
            .filter(|name| !name.is_empty())
            .collect();
        let whole = starts
            .iter()
            .cloned()
            .chain(names.iter().filter_map(|name| initials(name)))
            .collect();
        Self { whole, starts }
    }

    /// Some(true) when it is the game's name, Some(false) when only the
    /// start of one is the other
    fn fits(&self, folder: &str) -> Option<bool> {
        let folder = plain(folder);
        if self.whole.contains(&folder) {
            return Some(true);
        }
        self.starts
            .iter()
            .any(|name| {
                (name.len() >= MIN_START && folder.starts_with(name.as_str()))
                    || (folder.len() >= MIN_START && name.starts_with(&folder))
            })
            .then_some(false)
    }
}

/// The folders in `dir`, links left out
fn folders(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path())))
        .collect()
}

/// The nearest folder in `dir` that is called what games call their saves'
fn saves_in(dir: &Path) -> Option<PathBuf> {
    let mut left = MAX_DIRS;
    let mut queue = VecDeque::from([(dir.to_path_buf(), 0)]);
    while let Some((dir, depth)) = queue.pop_front() {
        for (name, path) in folders(&dir) {
            if SAVE_NAMES.contains(&plain(&name).as_str()) {
                return Some(path);
            }
            left = left.checked_sub(1)?;
            if depth + 1 < DEPTH {
                queue.push_back((path, depth + 1));
            }
        }
    }
    None
}

/// What is in a folder; None for an empty one, or one with too much in it
fn look_at(folder: PathBuf, exact: bool) -> Option<Guess> {
    let mut guess = Guess {
        folder: PathBuf::new(),
        files: 0,
        bytes: 0,
        modified: 0,
        exact,
    };
    let mut left = vec![folder.clone()];
    while let Some(dir) = left.pop() {
        for entry in fs::read_dir(&dir).ok()?.filter_map(Result::ok) {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                left.push(entry.path());
            } else if meta.is_file() {
                guess.files += 1;
                guess.bytes += meta.len();
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |since| since.as_millis() as u64);
                guess.modified = guess.modified.max(modified);
            }
            if guess.files > MAX_FILES || left.len() > MAX_DIRS || guess.bytes > MAX_BYTES {
                return None;
            }
        }
    }
    guess.folder = dunce::simplified(&folder).to_path_buf();
    (guess.files > 0).then_some(guess)
}

/// The folders that may have the saves of the game of these names, the
/// likeliest first
pub fn guess(places: &Places, names: &[String]) -> Vec<Guess> {
    let names = Names::of(names);
    let mut found: Vec<(PathBuf, bool)> = Vec::new();
    for (base, dir) in places.bases() {
        // Its folders are app ids, not names
        if base == STEAM {
            continue;
        }
        if base == INSTALL {
            found.extend(saves_in(dir).map(|dir| (dir, true)));
            continue;
        }
        for (name, path) in folders(dir) {
            // The home folder has everything else in it: only ".game"
            if base == "home" && !name.starts_with('.') {
                continue;
            }
            if let Some(exact) = names.fits(&name) {
                found.push((path, exact));
            } else if base != "home" && !SKIPPED.contains(&plain(&name).as_str()) {
                // "<developer>/<game>", and "My Games/<game>"
                found.extend(
                    folders(&path)
                        .into_iter()
                        .filter_map(|(name, path)| Some((path, names.fits(&name)?))),
                );
            }
        }
    }
    let mut seen = HashSet::new();
    let mut guesses: Vec<Guess> = found
        .into_iter()
        .map(|(dir, exact)| (saves_in(&dir).unwrap_or(dir), exact))
        .filter(|(dir, _)| seen.insert(dir.clone()) && places.check(dir).is_ok())
        .filter_map(|(dir, exact)| look_at(dir, exact))
        .collect();
    guesses.sort_by(|a, b| {
        b.exact
            .cmp(&a.exact)
            .then(b.modified.cmp(&a.modified))
            .then(a.folder.cmp(&b.folder))
    });
    guesses.truncate(MAX_FOUND);
    guesses
}

#[cfg(test)]
mod tests {
    use super::super::places::tests::{made_up, write};
    use super::*;
    use crate::files::confine::tests::scratch;

    #[test]
    fn knows_a_games_names() {
        let names = Names::of(&["Grand Theft Auto VI".into(), "Pong".into()]);
        for (folder, fits) in [
            ("grand theft auto vi", Some(true)),
            ("GTA VI", Some(true)),
            ("Grand Theft Auto", Some(false)),
            ("Grand Theft Auto VI Enhanced", Some(false)),
            ("Pong", Some(true)),
            ("Pongolia", None),
            ("Grand", Some(false)),
            ("GTA V", None),
            ("Other", None),
        ] {
            assert_eq!(names.fits(folder), fits, "{folder}");
        }
    }

    #[test]
    fn finds_folders_named_after_the_game() {
        let home = scratch("saves-guess");
        let places = made_up(&home);
        write(&home.join("Documents/My Games/The Game/Saves/1.sav"), "a");
        write(&home.join("Documents/My Games/The Game/config.ini"), "b");
        write(&home.join("AppData/Roaming/Studio/TheGame/p.dat"), "c");
        write(&home.join("AppData/Roaming/The Game Launcher/x"), "d");
        write(&home.join("AppData/Roaming/Other/save.dat"), "e");
        write(&home.join("The Game/film.mp4"), "f");
        write(&home.join("Games/game/Proj/Saved/SaveGames/s.sav"), "g");
        // Nothing in it, and the launcher's own
        fs::create_dir_all(home.join("Documents/The Game")).unwrap();
        write(&home.join("AppData/Roaming/Launcher/The Game/x"), "h");

        let found = guess(&places, &["The Game".into()]);
        let mut exact: Vec<_> = found
            .iter()
            .filter(|guess| guess.exact)
            .map(|guess| guess.folder.strip_prefix(&home).unwrap().to_path_buf())
            .collect();
        exact.sort();
        assert_eq!(
            exact,
            [
                "AppData/Roaming/Studio/TheGame",
                "Documents/My Games/The Game/Saves",
                "Games/game/Proj/Saved/SaveGames",
            ]
            .map(PathBuf::from)
        );
        let last = found.last().unwrap();
        assert!(last.folder.ends_with("The Game Launcher") && !last.exact);
        assert_eq!(found.len(), 4);
        fs::remove_dir_all(home).unwrap();
    }
}
