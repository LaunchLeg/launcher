//! Which files each mod put in an instance's folder, so that turning one off
//! (or picking another version or option of it) removes exactly those.
//!
//! The record is the launcher's own file, one per instance, at
//! `<app local data>/mod-files/<app>/<instance>.json`: never in the instance
//! folder, where an archive could bring one. While a download of a mod runs,
//! a session listens for the files it writes: `note` is called wherever a
//! download is about to write one (files::confine::prepare_file, and the
//! Steam and checksum checks), so nothing else that changes in the folder
//! meanwhile, such as a save or a log, counts as the mod's.
//!
//! What a removal never deletes:
//!   - a file that was there before the mod wrote it (the game's own), or that
//!     the game's downloads bring: it has to be restored by verifying
//!   - a file another mod that is on has too
//!   - a file the player keeps (files::keep)
//!   - a file that changed since the launcher last wrote it
//!
//! A mod installed before there were records has none, and is removed by its
//! registry's list alone (mods::remove).

use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, MutexGuard,
    },
    time::UNIX_EPOCH,
};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::{
    download::checksum::sha256_file,
    error::CommandError,
    files::{
        confine::{instance_root, is_plain_name, relative_segments, UNSAFE_PATH},
        is_launcher_path,
        rules::Rules,
    },
    mods::remove::{remove_matching_except, INVALID_PATTERN, REMOVE_FAILED},
};

const RECORD_FAILED: &str = "errors.mod_files.failed";

// A larger file is told apart by its size and time only
const HASH_FILE: u64 = 64 * 1024 * 1024;
// The most one download's files are read through to hash them, smallest first
const HASH_ALL: u64 = 2 * 1024 * 1024 * 1024;
// How many earlier contents of a file are remembered
const EARLIER: usize = 8;

/// Where a mod's file came from
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Origin {
    /// It was not there before the mod
    Added,
    /// Something was there: the game's own file
    Replaced,
    /// The mod was in place before there were records: it may be either
    Unknown,
}

/// A file's content as the launcher wrote it
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Print {
    size: u64,
    // Milliseconds since 1970
    time: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hash: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Entry {
    // From the instance folder, with "/" slashes
    path: String,
    #[serde(flatten)]
    print: Print,
    // Hashes it had before a patch of the launcher's changed it: undoing the
    // patch brings one back
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    earlier: Vec<String>,
    origin: Origin,
    // The download that brought it
    download: String,
    // What is on disk is this mod's: false once another mod, or the game's
    // own download, wrote over it
    held: bool,
    // What is on disk is that of a mod removed since (`print` is its), and
    // stays until this mod's comes again
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    leftover: bool,
}

type Files = BTreeMap<String, Entry>;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Record {
    // The instance folder the paths are in: a record of another one is void
    dir: String,
    // It was empty when the first download into it began, so a file that is
    // there and not recorded is the game's
    #[serde(default)]
    whole: bool,
    // By mod, then by path in lower case
    #[serde(default)]
    mods: BTreeMap<String, Files>,
}

/* On disk */

fn record_file(app: &tauri::AppHandle, app_id: &str, instance_id: &str) -> Result<PathBuf, String> {
    if !is_plain_name(app_id) || !is_plain_name(instance_id) {
        return Err(UNSAFE_PATH.into());
    }
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| RECORD_FAILED.to_string())?
        .join("mod-files")
        .join(app_id)
        .join(format!("{instance_id}.json")))
}

// One reader or writer of records at a time
static STORE: Mutex<()> = Mutex::new(());

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn dir_name(root: &Path) -> String {
    root.to_string_lossy().into_owned()
}

/// The record of the instance in `root`. One that can't be read, or of
/// another folder, is none.
fn load(file: &Path, root: &Path) -> Option<Record> {
    let record: Record = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    (record.dir == dir_name(root)).then_some(record)
}

/// What the mods' files take in the instance folders `dirs`, by the records
/// kept in `data`, the launcher's folder
pub(crate) fn bytes_in(data: &Path, dirs: &[PathBuf]) -> u64 {
    let roots: Vec<PathBuf> = dirs
        .iter()
        .filter_map(|dir| fs::canonicalize(dir).ok())
        .collect();
    let inside = |dir: &Path| fs::read_dir(dir).into_iter().flatten().flatten();
    inside(&data.join("mod-files"))
        .flat_map(|app| inside(&app.path()))
        .filter_map(|file| serde_json::from_slice::<Record>(&fs::read(file.path()).ok()?).ok())
        .filter_map(|record| {
            let root = fs::canonicalize(&record.dir).ok()?;
            roots.contains(&root).then_some((root, record))
        })
        .flat_map(|(root, record)| {
            let files = record.mods.into_values().flat_map(Files::into_values);
            files
                .filter(|entry| entry.held)
                .filter_map(move |entry| Some(quick(&root.join(&entry.path))?.0))
        })
        .sum()
}

fn save(file: &Path, record: &Record) -> Result<(), String> {
    let fail = |_| RECORD_FAILED.to_string();
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(fail)?;
    }
    let text = serde_json::to_vec(record).map_err(|_| RECORD_FAILED.to_string())?;
    let temp = file.with_extension("tmp");
    fs::write(&temp, text).map_err(fail)?;
    fs::rename(&temp, file).map_err(fail)
}

/* A file's content */

/// A plain file's size and time; `None` for anything else, links included
fn quick(path: &Path) -> Option<(u64, u64)> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let time = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |time| time.as_millis() as u64);
    Some((meta.len(), time))
}

fn hash_small(path: &Path, size: u64) -> Option<String> {
    (size <= HASH_FILE).then(|| sha256_file(path)).flatten()
}

/// Whether the file at `path` is as the launcher left it
fn intact(path: &Path, entry: &Entry) -> bool {
    let Some((size, time)) = quick(path) else {
        return false;
    };
    let print = &entry.print;
    if (size, time) == (print.size, print.time) {
        return true;
    }
    if entry.earlier.is_empty() && (size != print.size || print.hash.is_none()) {
        return false;
    }
    hash_small(path, size)
        .is_some_and(|hash| print.hash.as_ref() == Some(&hash) || entry.earlier.contains(&hash))
}

/* Sessions */

struct Seen {
    path: String,
    // Its size and time before the download, when it was there
    before: Option<(u64, u64)>,
}

enum Watching {
    Download {
        mod_id: Option<String>,
        download: String,
        seen: BTreeMap<String, Seen>,
        // Files this mod's download created that was cut short, by the
        // launcher closing: they are the mod's, though they are there
        started: HashSet<String>,
        journal: Option<fs::File>,
    },
    // The mods' files that were as the launcher left them before a patch
    Patch(Vec<(String, String)>),
}

struct Session {
    id: u64,
    file: PathBuf,
    root: PathBuf,
    watching: Watching,
}

static SESSIONS: Mutex<Vec<Session>> = Mutex::new(Vec::new());
static SESSION: AtomicU64 = AtomicU64::new(1);

fn open_session(file: &Path, root: PathBuf, watching: Watching) -> u64 {
    let id = SESSION.fetch_add(1, Ordering::Relaxed);
    let mut sessions = lock(&SESSIONS);
    // One a page that was reloaded left open
    sessions.retain(|session| session.root != root);
    sessions.push(Session {
        id,
        file: file.to_path_buf(),
        root,
        watching,
    });
    id
}

/// Tells the session of a running download, if there is one, that it is
/// about to write the file at `path` (absolute, in a canonical folder), or
/// that it left it as it is because it's right already.
pub fn note(path: &Path) {
    for session in lock(&SESSIONS).iter_mut() {
        let Watching::Download {
            mod_id,
            seen,
            journal,
            ..
        } = &mut session.watching
        else {
            continue;
        };
        let Some(relative) = path.strip_prefix(&session.root).ok().and_then(Path::to_str) else {
            continue;
        };
        let relative = relative.replace('\\', "/");
        let key = relative.to_lowercase();
        if key.is_empty() || is_launcher_path(&key) || seen.contains_key(&key) {
            continue;
        }
        let before = quick(path);
        if let (None, Some(mod_id), Some(journal)) = (&before, mod_id, journal) {
            let _ = writeln!(journal, "{mod_id}\t{key}");
        }
        seen.insert(
            key,
            Seen {
                path: relative,
                before,
            },
        );
    }
}

/// `note` for the files `names` (from `folder`, either slash) of a download
/// that writes many
pub fn note_all<'a>(folder: &Path, names: impl IntoIterator<Item = &'a str>) {
    if lock(&SESSIONS).is_empty() {
        return;
    }
    let Ok(folder) = fs::canonicalize(folder) else {
        return;
    };
    for name in names {
        if let Ok(segments) = relative_segments(name) {
            let mut path = folder.clone();
            path.extend(segments);
            note(&path);
        }
    }
}

/// Takes back a `note`: the download leaves the file alone after all
pub fn forget_note(path: &Path) {
    for session in lock(&SESSIONS).iter_mut() {
        if let (Watching::Download { seen, .. }, Ok(relative)) =
            (&mut session.watching, path.strip_prefix(&session.root))
        {
            seen.remove(&relative.to_string_lossy().replace('\\', "/").to_lowercase());
        }
    }
}

fn is_empty_folder(root: &Path) -> bool {
    fs::read_dir(root).is_ok_and(|entries| {
        entries
            .flatten()
            .all(|entry| entry.file_name().to_str().is_some_and(is_launcher_path))
    })
}

fn journal_path(file: &Path) -> PathBuf {
    file.with_extension("journal")
}

/// The files `mod_id`'s unfinished download created, and the lines of others
fn read_journal(file: &Path, mod_id: &str) -> (HashSet<String>, Vec<String>) {
    let text = fs::read_to_string(journal_path(file)).unwrap_or_default();
    let mut own = HashSet::new();
    let mut others = Vec::new();
    for line in text.lines() {
        match line.split_once('\t') {
            Some((id, path)) if id == mod_id => {
                own.insert(path.to_string());
            }
            _ => others.push(line.to_string()),
        }
    }
    (own, others)
}

/// Starts watching a download into the instance folder `dir`: a mod's, or
/// (`mod_id` not set) one of the instance's own. `None` when there is
/// nothing to watch for.
fn begin_download(
    file: &Path,
    dir: &str,
    mod_id: Option<String>,
    download: String,
) -> Result<Option<u64>, String> {
    let root = instance_root(dir)?;
    let _store = lock(&STORE);
    let empty = is_empty_folder(&root);
    if empty {
        let record = Record {
            dir: dir_name(&root),
            whole: true,
            mods: BTreeMap::new(),
        };
        save(file, &record)?;
        let _ = fs::remove_file(journal_path(file));
    }
    let (started, journal) = match &mod_id {
        Some(id) => {
            if let Some(parent) = file.parent() {
                fs::create_dir_all(parent).map_err(|_| RECORD_FAILED.to_string())?;
            }
            let journal = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(journal_path(file))
                .ok();
            (read_journal(file, id).0, journal)
        }
        // The instance's own files only matter to the mods recorded
        None => {
            if load(file, &root).is_none_or(|record| record.mods.is_empty()) {
                return Ok(None);
            }
            (HashSet::new(), None)
        }
    };
    Ok(Some(open_session(
        file,
        root,
        Watching::Download {
            mod_id,
            download,
            seen: BTreeMap::new(),
            started,
            journal,
        },
    )))
}

/// Starts watching a patch of the launcher's: the mods' files it changes are
/// still theirs after it. `files` are the ones it can change, any when not set.
fn begin_patch(file: &Path, dir: &str, files: Option<Vec<String>>) -> Result<Option<u64>, String> {
    let Ok(root) = fs::canonicalize(dir) else {
        return Ok(None);
    };
    let _store = lock(&STORE);
    let Some(record) = load(file, &root) else {
        return Ok(None);
    };
    let files: Option<HashSet<String>> = files.map(|files| files.iter().map(|f| key(f)).collect());
    let mut before = Vec::new();
    for (mod_id, entries) in &record.mods {
        for (key, entry) in entries {
            if entry.held
                && files.as_ref().is_none_or(|files| files.contains(key))
                && intact(&root.join(&entry.path), entry)
            {
                before.push((mod_id.clone(), key.clone()));
            }
        }
    }
    if before.is_empty() {
        return Ok(None);
    }
    Ok(Some(open_session(file, root, Watching::Patch(before))))
}

/// A path as the record's keys have it
fn key(path: &str) -> String {
    path.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_lowercase()
}

/// Ends a session and records what it saw. `complete`: the download came
/// whole; else only the files that changed count. Files `keep` lists are the
/// player's, never a mod's.
fn finish(id: u64, complete: bool, keep: &[String]) -> Result<(), String> {
    let session = {
        let mut sessions = lock(&SESSIONS);
        let Some(at) = sessions.iter().position(|session| session.id == id) else {
            return Ok(());
        };
        sessions.remove(at)
    };
    let Session {
        file,
        root,
        watching,
        ..
    } = session;
    let _store = lock(&STORE);
    let loaded = load(&file, &root);
    match watching {
        Watching::Patch(before) => {
            let Some(mut record) = loaded else {
                return Ok(());
            };
            let mut changed = false;
            for (mod_id, key) in before {
                let Some(entry) = record
                    .mods
                    .get_mut(&mod_id)
                    .and_then(|entries| entries.get_mut(&key))
                else {
                    continue;
                };
                let path = root.join(&entry.path);
                let Some((size, time)) = quick(&path) else {
                    continue;
                };
                if (size, time) == (entry.print.size, entry.print.time) {
                    continue;
                }
                let next = Print {
                    size,
                    time,
                    hash: hash_small(&path, size),
                };
                if let Some(hash) = entry.print.hash.take() {
                    if next.hash.as_ref() != Some(&hash) && !entry.earlier.contains(&hash) {
                        entry.earlier.push(hash);
                        let extra = entry.earlier.len().saturating_sub(EARLIER);
                        // The first is the file as it was downloaded
                        entry.earlier.drain(1..1 + extra);
                    }
                }
                entry.print = next;
                changed = true;
            }
            if changed {
                save(&file, &record)?;
            }
            Ok(())
        }
        Watching::Download {
            mod_id,
            download,
            seen,
            started,
            journal,
        } => {
            drop(journal);
            let mut record = loaded.unwrap_or_else(|| Record {
                dir: dir_name(&root),
                ..Record::default()
            });
            let keep = Rules::parse(keep).unwrap_or_else(|_| Rules::none());
            // What is there now, and what the download did to it
            let mut written: Vec<(String, Seen, (u64, u64))> = seen
                .into_iter()
                .filter_map(|(key, seen)| {
                    let now = quick(&root.join(&seen.path))?;
                    let counts = complete || seen.before != Some(now);
                    (counts && !keep.matches_file(&seen.path)).then_some((key, seen, now))
                })
                .collect();
            // Smallest first, as long as hashing them is quick
            written.sort_by_key(|(_, _, (size, _))| *size);
            match mod_id {
                None => {
                    for (key, ..) in &written {
                        for entries in record.mods.values_mut() {
                            if let Some(entry) = entries.get_mut(key) {
                                entry.origin = Origin::Replaced;
                                entry.held = false;
                                entry.leftover = false;
                            }
                        }
                    }
                }
                Some(mod_id) => {
                    record_written(&mut record, &root, &mod_id, &download, written, &started);
                    let (_, others) = read_journal(&file, &mod_id);
                    let journal = journal_path(&file);
                    let _ = if others.is_empty() {
                        fs::remove_file(journal)
                    } else {
                        fs::write(journal, others.join("\n") + "\n")
                    };
                }
            }
            save(&file, &record)
        }
    }
}

/// Whether two spellings of a path are two files, as they can be on Linux
fn is_another_file(root: &Path, a: &str, b: &str) -> bool {
    a != b
        && match (
            fs::canonicalize(root.join(a)),
            fs::canonicalize(root.join(b)),
        ) {
            (Ok(a), Ok(b)) => a != b,
            _ => false,
        }
}

fn record_written(
    record: &mut Record,
    root: &Path,
    mod_id: &str,
    download: &str,
    written: Vec<(String, Seen, (u64, u64))>,
    started: &HashSet<String>,
) {
    // A mod without a record in a folder from before records was there
    // before (Change::Start gives a new one its record)
    let unrecorded = !record.whole && !record.mods.contains_key(mod_id);
    let mut own = record.mods.remove(mod_id).unwrap_or_default();
    let mut hashed = 0;
    for (key, seen, (size, time)) in written {
        let mut origin = None;
        for entries in record.mods.values_mut() {
            if let Some(entry) = entries.get_mut(&key) {
                // What was there was that mod's: under it, the same as for it
                origin = origin.or(Some(entry.origin));
                entry.held = false;
                entry.leftover = false;
            }
        }
        let before = own
            .remove(&key)
            .filter(|entry| !is_another_file(root, &entry.path, &seen.path));
        let origin = before.as_ref().map(|entry| entry.origin).or(origin);
        let origin = origin.unwrap_or(if seen.before.is_none() || started.contains(&key) {
            Origin::Added
        } else if unrecorded {
            Origin::Unknown
        } else {
            Origin::Replaced
        });
        let unchanged = before.filter(|entry| (entry.print.size, entry.print.time) == (size, time));
        let (print, earlier) = match unchanged {
            Some(entry) => (entry.print, entry.earlier),
            None => {
                let hash = if hashed + size <= HASH_ALL {
                    hash_small(&root.join(&seen.path), size)
                } else {
                    None
                };
                if hash.is_some() {
                    hashed += size;
                }
                (Print { size, time, hash }, Vec::new())
            }
        };
        own.insert(
            key,
            Entry {
                path: seen.path,
                print,
                earlier,
                origin,
                download: download.to_string(),
                held: true,
                leftover: false,
            },
        );
    }
    record.mods.insert(mod_id.to_string(), own);
}

/* Removing */

/// What to remove of a mod, and what to leave
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoveOptions {
    /// The mods that are on: what they have too stays
    enabled: Vec<String>,
    /// Only the files other downloads than these brought go: another version
    /// or option of the mod still has these
    still: Option<Vec<String>>,
    /// The registry's list of files to remove (mods::remove)
    patterns: Vec<String>,
    /// What the player keeps in the folder
    keep: Vec<String>,
    /// Files the game's own downloads are known to bring
    game_files: Vec<String>,
}

/// What removing a mod's files did, with the paths of those that stayed
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Removal {
    removed: u64,
    /// The mod's version of a file that was there before it: only verifying
    /// brings the original back
    replaced: Vec<String>,
    /// Changed since the launcher wrote them
    changed: Vec<String>,
}

/// The folders on the way to `path`, deepest first, from the instance folder
fn folders_of(path: &str) -> Vec<String> {
    let mut folders = Vec::new();
    let mut rest = path;
    while let Some((folder, _)) = rest.rsplit_once('/') {
        folders.push(folder.to_string());
        rest = folder;
    }
    folders
}

/// Whether `relative` is really there under `root` (canonical): no link on
/// the way leads elsewhere
fn is_direct(root: &Path, relative: &str) -> bool {
    if relative_segments(relative).is_err() {
        return false;
    }
    let path = root.join(relative);
    fs::canonicalize(&path).is_ok_and(|resolved| {
        let lower = |path: &Path| path.to_string_lossy().replace('\\', "/").to_lowercase();
        lower(&resolved) == lower(&path)
    })
}

/// Removes the folders the files at `paths` were in, when nothing is left in
/// them
fn remove_empty_folders(root: &Path, paths: &[String]) {
    let mut folders: Vec<String> = paths.iter().flat_map(|path| folders_of(path)).collect();
    folders.sort_by_key(|folder| std::cmp::Reverse(folder.matches('/').count()));
    folders.dedup();
    for folder in folders {
        if is_direct(root, &folder) {
            // Refused by the system for one that isn't empty
            let _ = fs::remove_dir(root.join(folder));
        }
    }
}

/// Removes the files `mod_id` put in the instance folder `dir` (see the
/// module), and what `options.patterns` lists. A file that can't be deleted
/// fails it once the others are gone, and stays recorded for the next try.
fn remove(
    file: &Path,
    dir: &Path,
    mod_id: &str,
    options: &RemoveOptions,
) -> Result<Removal, String> {
    let keep =
        Rules::parse(&options.keep).map_err(|_| crate::files::keep::INVALID_PATTERN.to_string())?;
    // Before anything goes
    Rules::parse(&options.patterns).map_err(|_| INVALID_PATTERN.to_string())?;
    let root = match fs::canonicalize(dir) {
        Ok(root) => root,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Removal::default()),
        Err(_) => return Err(REMOVE_FAILED.into()),
    };
    let _store = lock(&STORE);
    let mut record = load(file, &root);
    let own = record
        .as_mut()
        .and_then(|record| record.mods.remove(mod_id));
    let mut others = record
        .as_ref()
        .map_or_else(BTreeMap::new, |r| r.mods.clone());
    others.retain(|id, _| options.enabled.contains(id));
    let mut protected: HashSet<String> = others.values().flat_map(|e| e.keys().cloned()).collect();

    let (Some(mut record), Some(own)) = (record, own) else {
        // From before records: the registry's list alone
        let removed = remove_matching_except(&root, &options.patterns, &options.keep, &protected)?;
        return Ok(Removal {
            removed,
            ..Removal::default()
        });
    };
    let game: HashSet<String> = options.game_files.iter().map(|path| key(path)).collect();

    let mut left = Files::new();
    let mut result = Removal::default();
    let mut unknown = Vec::new();
    let mut gone = Vec::new();
    let mut failed = false;
    for (key, entry) in own {
        let is_games = entry.origin == Origin::Replaced || game.contains(&key);
        if is_games {
            protected.insert(key.clone());
        }
        if options
            .still
            .as_ref()
            .is_some_and(|still| still.contains(&entry.download))
        {
            left.insert(key, entry);
            continue;
        }
        if others.values().any(|entries| entries.contains_key(&key)) {
            // Its content stays until one of the others comes again
            if entry.held || entry.leftover {
                for entries in record.mods.values_mut() {
                    if let Some(other) = entries.get_mut(&key) {
                        other.print = entry.print.clone();
                        other.earlier = entry.earlier.clone();
                        other.leftover = true;
                    }
                }
            }
            continue;
        }
        // Something else wrote over it, and it was dealt with there
        if !entry.held && !entry.leftover {
            continue;
        }
        let path = root.join(&entry.path);
        if fs::symlink_metadata(&path).is_err() {
            gone.push(entry.path);
            continue;
        }
        if keep.matches_file(&entry.path) {
            continue;
        }
        if is_games {
            result.replaced.push(entry.path.clone());
            // Another version may not have it: named when the mod is turned off
            if options.still.is_some() {
                left.insert(key, entry);
            }
        } else if !is_direct(&root, &entry.path) || !intact(&path, &entry) {
            protected.insert(key.clone());
            result.changed.push(entry.path.clone());
            if options.still.is_some() {
                left.insert(key, entry);
            }
        } else if entry.origin == Origin::Unknown {
            unknown.push(entry.path);
        } else if fs::remove_file(&path).is_ok() {
            result.removed += 1;
            gone.push(entry.path);
        } else {
            failed = true;
            left.insert(key, entry);
        }
    }
    // Files the mod made while it ran, or its registry wants gone as well
    match remove_matching_except(&root, &options.patterns, &options.keep, &protected) {
        Ok(removed) => result.removed += removed,
        Err(_) => failed = true,
    }
    for path in unknown {
        if fs::symlink_metadata(root.join(&path)).is_ok() {
            result.replaced.push(path);
        } else {
            gone.push(path);
        }
    }
    remove_empty_folders(&root, &gone);
    if failed || options.still.is_some() {
        record.mods.insert(mod_id.to_string(), left);
    }
    save(file, &record)?;
    if failed {
        return Err(REMOVE_FAILED.into());
    }
    result.replaced.sort();
    Ok(result)
}

/* Files several mods have */

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SharedFile {
    path: String,
    mods: Vec<String>,
    /// The one whose version is on disk, when it is one's
    holder: Option<String>,
}

/// The files several mods have, and those whose mod's version is not the one
/// on disk
fn shared(file: &Path, dir: &Path) -> Vec<SharedFile> {
    let Ok(root) = fs::canonicalize(dir) else {
        return Vec::new();
    };
    let _store = lock(&STORE);
    let Some(record) = load(file, &root) else {
        return Vec::new();
    };
    let mut files: BTreeMap<&String, SharedFile> = BTreeMap::new();
    for (mod_id, entries) in &record.mods {
        for (key, entry) in entries {
            let file = files.entry(key).or_insert_with(|| SharedFile {
                path: entry.path.clone(),
                mods: Vec::new(),
                holder: None,
            });
            file.mods.push(mod_id.clone());
            if entry.held {
                file.holder = Some(mod_id.clone());
            }
        }
    }
    files
        .into_values()
        .filter(|file| file.mods.len() > 1 || file.holder.is_none())
        .collect()
}

/// A change to an instance's record that comes with no files
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Change {
    /// These mods come in now: what they find in the folder isn't theirs
    Start { mods: Vec<String> },
    /// These mods came again whole: a file none of them wrote is not one of
    /// theirs any more
    Settled { mods: Vec<String> },
    /// The instance is in `dir` now
    Moved,
    /// The instance is gone
    Forget,
}

fn change(file: &Path, dir: &Path, change: Change) -> Result<(), String> {
    let _store = lock(&STORE);
    if matches!(change, Change::Forget) {
        let _ = fs::remove_file(journal_path(file));
        return match fs::remove_file(file) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(RECORD_FAILED.into()),
            _ => Ok(()),
        };
    }
    // Not installed yet: the first download makes the record
    let Ok(root) = fs::canonicalize(dir) else {
        return Ok(());
    };
    match change {
        Change::Moved => {
            let Some(mut record) = fs::read(file)
                .ok()
                .and_then(|text| serde_json::from_slice::<Record>(&text).ok())
            else {
                return Ok(());
            };
            record.dir = dir_name(&root);
            save(file, &record)
        }
        Change::Start { mods } => {
            let mut record = load(file, &root).unwrap_or_else(|| Record {
                dir: dir_name(&root),
                ..Record::default()
            });
            for id in mods {
                record.mods.entry(id).or_default();
            }
            save(file, &record)
        }
        Change::Settled { mods } => {
            let Some(mut record) = load(file, &root) else {
                return Ok(());
            };
            let held: HashSet<String> = record
                .mods
                .values()
                .flatten()
                .filter(|(_, entry)| entry.held)
                .map(|(key, _)| key.clone())
                .collect();
            for id in mods {
                if let Some(entries) = record.mods.get_mut(&id) {
                    entries.retain(|key, entry| entry.leftover || held.contains(key));
                    for (key, entry) in entries {
                        // Nobody else's either: this mod's to remove
                        if entry.leftover && !held.contains(key) {
                            entry.held = true;
                            entry.leftover = false;
                        }
                    }
                }
            }
            save(file, &record)
        }
        Change::Forget => Ok(()),
    }
}

/// Runs `install`, which writes the files of one of the user's own mods,
/// recording them
pub fn recorded<T>(
    file: &Path,
    dir: &str,
    mod_id: &str,
    install: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let session = begin_download(file, dir, Some(mod_id.to_string()), "local".into())
        .unwrap_or_else(|error| {
            eprintln!("Recording a mod's files failed: {error}");
            None
        });
    let done = install();
    if let Some(Err(error)) = session.map(|id| finish(id, done.is_ok(), &[])) {
        eprintln!("Recording a mod's files failed: {error}");
    }
    done
}

/* Commands */

/// The record of an instance, for the other commands about its mods
pub fn record_of(
    app: &tauri::AppHandle,
    app_id: &str,
    instance_id: &str,
) -> Result<PathBuf, String> {
    record_file(app, app_id, instance_id)
}

/// Gives an instance's record to another instance of the same app, which
/// takes over its folder. One without a record is fine.
pub fn rename_record(from: &Path, to: &Path) -> Result<(), String> {
    let _store = lock(&STORE);
    match fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(RECORD_FAILED.into()),
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, CommandError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| CommandError::new(RECORD_FAILED))?
        .map_err(CommandError::from)
}

/// What is about to write into an instance's folder
#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Work {
    /// A download, of a mod or of the instance itself. `key` names it.
    Download { mod_id: Option<String>, key: String },
    /// A patch, changing only `files` when they are known
    Patch { files: Option<Vec<String>> },
}

/// Starts recording what one download or patch does to the mods' files.
/// Resolves with what `finish_mod_files` takes, or null when there is
/// nothing to record.
#[tauri::command]
pub async fn begin_mod_files(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    dir: String,
    work: Work,
) -> Result<Option<u64>, CommandError> {
    let file = record_file(&app, &app_id, &instance_id)?;
    blocking(move || match work {
        Work::Download { mod_id, key } => begin_download(&file, &dir, mod_id, key),
        Work::Patch { files } => begin_patch(&file, &dir, files),
    })
    .await
}

/// Records what the download or patch did, see `begin_mod_files`
#[tauri::command]
pub async fn finish_mod_files(
    session: u64,
    complete: bool,
    keep: Vec<String>,
) -> Result<(), CommandError> {
    blocking(move || finish(session, complete, &keep)).await
}

/// Takes a mod's files out of the instance folder `dir`, see `remove`
#[tauri::command]
pub async fn remove_mod_files(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    dir: String,
    mod_id: String,
    options: RemoveOptions,
) -> Result<Removal, CommandError> {
    let file = record_file(&app, &app_id, &instance_id)?;
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    blocking(move || remove(&file, Path::new(&dir), &mod_id, &options)).await
}

/// The files several mods of an instance have, see `shared`
#[tauri::command]
pub async fn shared_mod_files(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    dir: String,
) -> Result<Vec<SharedFile>, CommandError> {
    let file = record_file(&app, &app_id, &instance_id)?;
    blocking(move || Ok(shared(&file, Path::new(&dir)))).await
}

/// Changes an instance's record of its mods' files, see `Change`
#[tauri::command]
pub async fn update_mod_files(
    app: tauri::AppHandle,
    app_id: String,
    instance_id: String,
    dir: String,
    change: Change,
) -> Result<(), CommandError> {
    let file = record_file(&app, &app_id, &instance_id)?;
    blocking(move || self::change(&file, Path::new(&dir), change)).await
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
