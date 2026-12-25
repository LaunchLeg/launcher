//! The originals of the files patches change, so a patch can be undone.
//!
//! Before a patch task changes, replaces, moves or deletes a file, the file
//! is kept in a hidden folder of the instance: on the same drive, so keeping
//! it takes a hard link rather than a copy (every writer puts a new file in
//! the old one's place, never writes into it), and it moves and goes with the
//! instance. Next to them, a record per patch says what each file was before
//! and what the patch made of it.
//!
//! The record has two layers. `run` is what the patch changes while it runs:
//! a patch that fails goes back to how the files were when it started, and
//! one cut short (the launcher closed) does before the next patch runs.
//! `kept` is what stays after it, once per file, for undoing it later: a
//! mod's when it is turned off.
//!
//! A file is only ever put back while it is what the patch made of it. One
//! changed since, by an update, the game or the player, is left alone, and
//! its original is dropped as out of date.
//!
//! The record is a file in a folder registries write into, so nothing in it
//! is trusted: its paths go through files::confine like a registry's.

use std::{
    collections::{BTreeSet, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::UNIX_EPOCH,
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    download::checksum::{sha256_file, sha256_hex},
    files::{
        confine::{confined_dir, existing_file, instance_root, relative_segments, UNSAFE_PATH},
        is_launcher_path, BACKUP,
    },
    patches::config::PatchError,
};

pub const BACKUP_FAILED: &str = "errors.patch.backup_failed";
pub const UNDO_FAILED: &str = "errors.patch.undo_failed";
pub const RESERVED_PATH: &str = "errors.patch.reserved_path";

const RECORD: &str = "record.json";
/// The largest record read back
const MAX_RECORD: u64 = 64 << 20;

/// The records' folders of the patches running now. Held for every change to
/// the records, one at a time: jobs of one folder can overlap.
static RUNNING: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

fn lock() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    RUNNING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What a file was at some point
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Stamp {
    sha256: String,
    size: u64,
    /// Nanoseconds since 1970: a file of the same size and time is taken as
    /// the same without reading it
    modified: u64,
}

/// How a file stands: `None` is no file there
type State = Option<Stamp>;

fn same(a: &State, b: &State) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.sha256 == b.sha256,
        _ => false,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
enum After {
    /// The change never got to the end, or not to saying so
    Unknown,
    Known(State),
}

/// A file a patch changed
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Entry {
    /// From the instance folder, with "/" slashes
    path: String,
    before: State,
    /// The original's name in the record's folder; none when there was no
    /// file, or it isn't kept
    backup: Option<String>,
    after: After,
    /// The hashes of the diffs applied to it (patches::delta), so one is
    /// never applied twice
    #[serde(default)]
    diffs: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Layer {
    entries: Vec<Entry>,
    /// Folders made on the way, from the instance folder, outer ones first
    folders: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Record {
    patch: String,
    /// The number the next original is kept under
    next: u64,
    running: bool,
    run: Layer,
    kept: Layer,
}

fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

/// The file at `path` of the instance folder `root` as it is now. An error
/// for one that can't be read, and for a path that leaves the folder.
fn state(root: &Path, path: &str) -> Result<State, PatchError> {
    let Some(file) = existing_file(root, path)? else {
        return Ok(None);
    };
    crate::download::work::file(path);
    let fail = || PatchError::new(BACKUP_FAILED).with("file", path);
    let (size, modified) = size_and_time(&file).map_err(|_| fail())?;
    Ok(Some(Stamp {
        sha256: sha256_file(&file).ok_or_else(fail)?,
        size,
        modified,
    }))
}

fn size_and_time(file: &Path) -> io::Result<(u64, u64)> {
    let meta = fs::metadata(file)?;
    let modified = meta
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_nanos() as u64);
    Ok((meta.len(), modified))
}

/// Whether `file` is what `stamp` says
fn is_file_at(file: &Path, stamp: &Stamp) -> bool {
    match size_and_time(file) {
        Ok((size, _)) if size != stamp.size => false,
        Ok((_, modified)) if modified == stamp.modified => true,
        Ok(_) => sha256_file(file).as_ref() == Some(&stamp.sha256),
        Err(_) => false,
    }
}

/// Whether the file at `path` of the instance folder stands as `state` says
fn is_at(root: &Path, path: &str, state: &State) -> bool {
    match (existing_file(root, path), state) {
        (Ok(None), None) => true,
        (Ok(Some(file)), Some(stamp)) => is_file_at(&file, stamp),
        _ => false,
    }
}

/// The folder of a patch's record under `root`: any id makes a plain name
fn folder_name(patch: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(patch.as_bytes());
    sha256_hex(hasher)[..16].to_string()
}

/// A record and where it is
struct Store {
    root: PathBuf,
    folder: PathBuf,
    record: Record,
}

impl Store {
    /// The patch's record, an empty one when it has none
    fn open(root: &Path, patch: &str) -> Self {
        let folder = root.join(BACKUP).join(folder_name(patch));
        let record = read_record(root, &folder)
            .filter(|record| record.patch == patch)
            .unwrap_or_else(|| Record {
                patch: patch.to_string(),
                ..Record::default()
            });
        Self {
            root: root.to_path_buf(),
            folder,
            record,
        }
    }

    /// Undoing another patch may have changed this one's record
    fn read_again(&mut self) {
        *self = Self::open(&self.root, &self.record.patch);
    }

    /// Every record in the instance folder
    fn all(root: &Path) -> Vec<Self> {
        let Ok(entries) = fs::read_dir(root.join(BACKUP)) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter_map(|entry| {
                let folder = entry.path();
                let record = read_record(root, &folder)?;
                // One a registry's download put there under another name
                (entry.file_name().to_str() == Some(&folder_name(&record.patch))).then(|| Self {
                    root: root.to_path_buf(),
                    folder,
                    record,
                })
            })
            .collect()
    }

    /// The record's folder, made when it isn't there; never through a link
    fn make_folder(&self) -> Result<PathBuf, PatchError> {
        let name = folder_name(&self.record.patch);
        Ok(confined_dir(
            &self.root,
            &self.root,
            &[BACKUP.to_string(), name],
        )?)
    }

    /// Writes the record, or removes its folder once nothing is in it
    fn save(&self) -> io::Result<()> {
        let empty = [&self.record.run, &self.record.kept]
            .iter()
            .all(|layer| layer.entries.is_empty() && layer.folders.is_empty());
        if empty {
            match fs::remove_dir_all(&self.folder) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
            // Only once the last record is gone
            let _ = fs::remove_dir(self.root.join(BACKUP));
            return Ok(());
        }
        self.make_folder()
            .map_err(|error| io::Error::other(error.key))?;
        let tmp = self.folder.join("record.tmp");
        fs::write(&tmp, serde_json::to_vec(&self.record)?)?;
        fs::rename(&tmp, self.folder.join(RECORD))
    }

    /// An original by its name, which a record may only give as a number
    fn original(&self, name: &str) -> Option<PathBuf> {
        name.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| self.folder.join(name))
    }

    fn drop_original(&self, entry: &Entry) {
        if let Some(file) = entry.backup.as_deref().and_then(|name| self.original(name)) {
            let _ = fs::remove_file(file);
        }
    }

    /// Keeps the file at `path` as it is, and returns its name
    fn keep_original(&mut self, path: &str) -> Result<String, PatchError> {
        let fail = || PatchError::new(BACKUP_FAILED).with("file", path);
        let folder = self.make_folder()?;
        let file = existing_file(&self.root, path)?.ok_or_else(fail)?;
        let name = self.record.next.to_string();
        self.record.next += 1;
        let target = folder.join(&name);
        // A number used by a run whose record was never written
        let _ = fs::remove_file(&target);
        // A drive without hard links takes a copy
        if fs::hard_link(&file, &target).is_err() && fs::copy(&file, &target).is_err() {
            let _ = fs::remove_file(&target);
            return Err(fail());
        }
        Ok(name)
    }

    /// Puts an entry's file back as it was before the patch. False when that
    /// can't be: its original isn't kept, or isn't what it was.
    fn restore(&self, entry: &Entry) -> Result<bool, PatchError> {
        let fail = || PatchError::new(UNDO_FAILED).with("file", &entry.path);
        let mut segments = relative_segments(&entry.path)?;
        if is_launcher_path(&entry.path) {
            return Err(PatchError::new(RESERVED_PATH).with("file", &entry.path));
        }
        let Some(stamp) = &entry.before else {
            if let Some(file) = existing_file(&self.root, &entry.path)? {
                fs::remove_file(file).map_err(|_| fail())?;
            }
            return Ok(true);
        };
        let original = entry.backup.as_deref().and_then(|name| self.original(name));
        let Some(original) = original.filter(|file| is_file_at(file, stamp)) else {
            return Ok(false);
        };
        let name = segments.pop().ok_or_else(fail)?;
        let target = match existing_file(&self.root, &entry.path)? {
            Some(file) => file,
            None => confined_dir(&self.root, &self.root, &segments)?.join(name),
        };
        fs::rename(original, target).map_err(|_| fail())?;
        Ok(true)
    }

    /// Takes the folders a patch made away again, those left empty
    fn remove_folders(&self, folders: &[String]) {
        for folder in folders.iter().rev() {
            let Ok(segments) = relative_segments(folder) else {
                continue;
            };
            if segments.is_empty() || is_launcher_path(folder) {
                continue;
            }
            let mut path = self.root.clone();
            path.extend(&segments);
            // Not through a link out of the folder, and never a full one
            if fs::canonicalize(&path).is_ok_and(|real| real.starts_with(&self.root)) {
                let _ = fs::remove_dir(&path);
            }
        }
    }

    /// Puts back every file the run changed. `live` is the run that just
    /// failed: a file of which nothing is known since is its doing. After a
    /// run cut short it may be anything, and stays.
    fn roll_back(&mut self, live: bool) -> Result<(), PatchError> {
        let entries = std::mem::take(&mut self.record.run.entries);
        let mut failed = None;
        let mut left = Vec::new();
        for entry in entries.into_iter().rev() {
            let ours = match &entry.after {
                After::Known(after) => is_at(&self.root, &entry.path, after),
                After::Unknown => live && !is_at(&self.root, &entry.path, &entry.before),
            };
            if ours {
                if let Err(error) = self.restore(&entry) {
                    failed.get_or_insert(error);
                    left.push(entry);
                    continue;
                }
            }
            self.drop_original(&entry);
        }
        left.reverse();
        self.record.run.entries = left;
        // What could not go back is tried again before the next patch
        self.record.running = failed.is_some();
        if failed.is_none() {
            let folders = std::mem::take(&mut self.record.run.folders);
            self.remove_folders(&folders);
        }
        let saved = self
            .save()
            .map_err(|_| PatchError::new(UNDO_FAILED).with("file", BACKUP));
        failed.map_or(saved, Err)
    }

    /// The run succeeded: what it changed joins what is kept, or with
    /// `undoable` off only which diffs were applied does
    fn commit(&mut self, undoable: bool) -> Result<(), PatchError> {
        let run = std::mem::take(&mut self.record.run);
        for mut entry in run.entries {
            if entry.after == After::Unknown {
                entry.after = After::Known(state(&self.root, &entry.path)?);
            }
            let After::Known(after) = &entry.after else {
                continue;
            };
            let at = self
                .record
                .kept
                .entries
                .iter()
                .position(|kept| same_path(&kept.path, &entry.path));
            let earlier = at.map(|at| self.record.kept.entries.remove(at));
            let untouched = same(&entry.before, after);
            let mut merged = match earlier {
                // On top of what this patch made of the file before: the
                // original stays the one from before that
                Some(earlier) if matches!(&earlier.after, After::Known(state) if same(state, &entry.before)) =>
                {
                    self.drop_original(&entry);
                    let mut diffs = earlier.diffs;
                    diffs.append(&mut entry.diffs);
                    Entry {
                        before: earlier.before,
                        backup: earlier.backup,
                        after: entry.after,
                        path: entry.path,
                        diffs,
                    }
                }
                // Came anew since: the earlier original is out of date
                Some(earlier) => {
                    self.drop_original(&earlier);
                    entry
                }
                None if untouched => {
                    self.drop_original(&entry);
                    continue;
                }
                None => entry,
            };
            if !undoable {
                self.drop_original(&merged);
                merged.backup = None;
                if merged.diffs.is_empty() {
                    continue;
                }
            }
            // Back to what it was
            let changed = match &merged.after {
                After::Known(after) => !same(&merged.before, after),
                After::Unknown => true,
            };
            if changed {
                self.record.kept.entries.push(merged);
            } else {
                self.drop_original(&merged);
            }
        }
        if undoable {
            for folder in run.folders {
                if !self.record.kept.folders.contains(&folder) {
                    self.record.kept.folders.push(folder);
                }
            }
        }
        self.record.running = false;
        self.save()
            .map_err(|_| PatchError::new(BACKUP_FAILED).with("file", BACKUP))
    }
}

fn read_record(root: &Path, folder: &Path) -> Option<Record> {
    let file = fs::canonicalize(folder.join(RECORD)).ok()?;
    if !file.starts_with(root) || fs::metadata(&file).ok()?.len() > MAX_RECORD {
        return None;
    }
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

/// Watches what one task of a patch changes. Without a patch (the
/// launcher's built-in ones) nothing is kept.
pub struct Track {
    store: Option<Store>,
}

impl Track {
    pub fn open(root: &Path, patch: Option<&str>) -> Self {
        Self {
            store: patch.map(|patch| Store::open(root, patch)),
        }
    }

    #[cfg(test)]
    pub fn none() -> Self {
        Self { store: None }
    }

    /// Keeps the files at `paths` (from the instance folder) as they are,
    /// before `change` changes them, and notes what became of them
    pub fn changing<T>(
        &mut self,
        paths: &[String],
        change: impl FnOnce() -> Result<T, PatchError>,
    ) -> Result<T, PatchError> {
        let _guard = lock();
        let Some(store) = &mut self.store else {
            return change();
        };
        store.read_again();
        store.before(paths)?;
        let result = change();
        // Whatever happened: a change that failed halfway is undone too
        let noted = store.after(paths);
        let value = result?;
        noted?;
        Ok(value)
    }

    /// The same for one file by where it is
    pub fn changing_file<T>(
        &mut self,
        root: &Path,
        file: &Path,
        change: impl FnOnce() -> Result<T, PatchError>,
    ) -> Result<T, PatchError> {
        self.changing(&[relative(root, file)?], change)
    }

    /// Whether the diff with this hash made the file what it is now
    pub fn has_diff(&self, path: &str, diff: &str) -> bool {
        let Some(store) = &self.store else {
            return false;
        };
        let record = &store.record;
        // What this run made of it counts first
        let entry = [&record.run, &record.kept].into_iter().find_map(|layer| {
            layer
                .entries
                .iter()
                .find(|entry| same_path(&entry.path, path))
        });
        entry.is_some_and(|entry| {
            entry.diffs.iter().any(|done| done == diff)
                && matches!(&entry.after, After::Known(after) if is_at(&store.root, path, after))
        })
    }

    /// Notes a diff that was applied to a file this run changed
    pub fn add_diff(&mut self, path: &str, diff: String) -> Result<(), PatchError> {
        let _guard = lock();
        let Some(store) = &mut self.store else {
            return Ok(());
        };
        store.read_again();
        let entries = &mut store.record.run.entries;
        if let Some(entry) = entries
            .iter_mut()
            .find(|entry| same_path(&entry.path, path))
        {
            entry.diffs.push(diff);
        }
        store
            .save()
            .map_err(|_| PatchError::new(BACKUP_FAILED).with("file", path))
    }
}

/// `file`, a resolved path in the instance folder, as a path from it
pub fn relative(root: &Path, file: &Path) -> Result<String, PatchError> {
    let inside = file
        .strip_prefix(root)
        .map_err(|_| PatchError::new(UNSAFE_PATH))?;
    let segments: Option<Vec<&str>> = inside.iter().map(|part| part.to_str()).collect();
    segments
        .map(|segments| segments.join("/"))
        .ok_or_else(|| PatchError::new(UNSAFE_PATH))
}

impl Store {
    fn before(&mut self, paths: &[String]) -> Result<(), PatchError> {
        let mut at: std::collections::HashMap<String, usize> = self
            .record
            .run
            .entries
            .iter()
            .enumerate()
            .map(|(index, entry)| (key(&entry.path), index))
            .collect();
        let mut folders: HashSet<String> = self.record.run.folders.iter().cloned().collect();
        for path in paths {
            if is_launcher_path(path) {
                return Err(PatchError::new(RESERVED_PATH).with("file", path));
            }
            if let Some(&index) = at.get(&key(path)) {
                self.record.run.entries[index].after = After::Unknown;
                continue;
            }
            let before = state(&self.root, path)?;
            let backup = match &before {
                Some(_) => Some(self.keep_original(path)?),
                None => {
                    for folder in missing_folders(&self.root, path)? {
                        if folders.insert(folder.clone()) {
                            self.record.run.folders.push(folder);
                        }
                    }
                    None
                }
            };
            at.insert(key(path), self.record.run.entries.len());
            self.record.run.entries.push(Entry {
                path: path.clone(),
                before,
                backup,
                after: After::Unknown,
                diffs: Vec::new(),
            });
        }
        self.record.running = true;
        self.save()
            .map_err(|_| PatchError::new(BACKUP_FAILED).with("file", BACKUP))
    }

    fn after(&mut self, paths: &[String]) -> Result<(), PatchError> {
        let changed: HashSet<String> = paths.iter().map(|path| key(path)).collect();
        for entry in &mut self.record.run.entries {
            if changed.contains(&key(&entry.path)) {
                entry.after = After::Known(state(&self.root, &entry.path)?);
            }
        }
        self.save()
            .map_err(|_| PatchError::new(BACKUP_FAILED).with("file", BACKUP))
    }
}

fn key(path: &str) -> String {
    if cfg!(windows) {
        path.to_ascii_lowercase()
    } else {
        path.to_string()
    }
}

/// The folders on the way to `path` that aren't there, outer ones first
fn missing_folders(root: &Path, path: &str) -> Result<Vec<String>, PatchError> {
    let mut segments = relative_segments(path)?;
    segments.pop();
    let mut current = root.to_path_buf();
    let mut missing = Vec::new();
    for (index, segment) in segments.iter().enumerate() {
        current.push(segment);
        if fs::symlink_metadata(&current).is_err() {
            missing.push(segments[..=index].join("/"));
        }
    }
    Ok(missing)
}

/// Notes a folder a task is about to make, so undoing takes it away
pub fn note_folder(track: &mut Track, path: &str) -> Result<(), PatchError> {
    let _guard = lock();
    let Some(store) = &mut track.store else {
        return Ok(());
    };
    store.read_again();
    // Every folder of the path, the last one too
    for folder in missing_folders(&store.root, &format!("{path}/x"))? {
        if !store.record.run.folders.contains(&folder) {
            store.record.run.folders.push(folder);
        }
    }
    store.record.running = true;
    store
        .save()
        .map_err(|_| PatchError::new(BACKUP_FAILED).with("file", path))
}

/// Before a patch runs: undoes runs that were cut short, and drops the
/// originals of files that changed since (a game update came), unless
/// another patch's change is on top of them
pub fn begin(root: &Path, patch: &str) -> Result<(), PatchError> {
    let mut running = lock();
    let own = root.join(BACKUP).join(folder_name(patch));
    running.remove(&own);
    recover(root, &running)?;
    running.insert(own);
    let mut stores = Store::all(root);
    let tops: Vec<(String, State)> = stores
        .iter()
        .flat_map(|store| &store.record.kept.entries)
        .map(|entry| (key(&entry.path), entry.before.clone()))
        .collect();
    for store in &mut stores {
        let entries = std::mem::take(&mut store.record.kept.entries);
        let count = entries.len();
        let mut current = Vec::new();
        for entry in entries {
            let live = match &entry.after {
                After::Known(after) => {
                    is_at(root, &entry.path, after)
                        || tops
                            .iter()
                            .any(|(path, before)| *path == key(&entry.path) && same(before, after))
                }
                After::Unknown => false,
            };
            if live {
                current.push(entry);
            } else {
                store.drop_original(&entry);
            }
        }
        store.record.kept.entries = current;
        if store.record.kept.entries.len() != count {
            // Folders alone are nothing to keep a record for
            if store.record.kept.entries.is_empty() {
                store.record.kept.folders.clear();
            }
            // Still there is only wasted space: never fails the patch
            let _ = store.save();
        }
    }
    Ok(())
}

/// Undoes the runs of `root` that were cut short, not those still going
fn recover(root: &Path, running: &BTreeSet<PathBuf>) -> Result<(), PatchError> {
    for mut store in Store::all(root) {
        if store.record.running && !running.contains(&store.folder) {
            store.roll_back(false)?;
        }
    }
    Ok(())
}

/// After a patch ran: keeps its changes, `undoable` with the originals, or
/// (`done` off) puts the files back as they were when it started
pub fn end(root: &Path, patch: &str, done: bool, undoable: bool) -> Result<(), PatchError> {
    let mut running = lock();
    let mut store = Store::open(root, patch);
    running.remove(&store.folder);
    if !store.record.running {
        return Ok(());
    }
    if done {
        store.commit(undoable)
    } else {
        store.roll_back(true)
    }
}

/// What undoing a patch did
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Undone {
    /// Files put back as they were
    restored: usize,
    /// Files left as they are: something else changed them since
    left: usize,
}

/// Undoes what `patch` and its parts (`<patch>:...`) changed. A file that is
/// no longer what they made of it stays; when that is another patch's work,
/// undoing that one brings the original back.
pub fn undo(root: &Path, patch: &str) -> Result<Undone, PatchError> {
    let running = lock();
    if !root.join(BACKUP).is_dir() {
        return Ok(Undone::default());
    }
    recover(root, &running)?;
    let parts = format!("{patch}:");
    let (mut own, mut others): (Vec<Store>, Vec<Store>) = Store::all(root)
        .into_iter()
        .partition(|store| store.record.patch == patch || store.record.patch.starts_with(&parts));

    let mut undone = Undone::default();
    // Parts change files on top of each other: whichever is on top goes
    // first, until none is
    loop {
        let mut progress = false;
        for store in &mut own {
            let mut index = store.record.kept.entries.len();
            while index > 0 {
                index -= 1;
                let entry = &store.record.kept.entries[index];
                let on_top = match &entry.after {
                    After::Known(after) => is_at(root, &entry.path, after),
                    After::Unknown => false,
                };
                if !on_top || (entry.before.is_some() && entry.backup.is_none()) {
                    continue;
                }
                let restored = match store.restore(entry) {
                    Ok(restored) => restored,
                    Err(error) => {
                        // What came back so far is done; the rest can be
                        // tried again
                        let _ = store.save();
                        return Err(error);
                    }
                };
                let entry = store.record.kept.entries.remove(index);
                store.drop_original(&entry);
                if restored {
                    undone.restored += 1;
                    progress = true;
                } else {
                    undone.left += 1;
                }
            }
        }
        if !progress {
            break;
        }
    }

    for store in &mut own {
        for entry in std::mem::take(&mut store.record.kept.entries) {
            undone.left += 1;
            hand_over(store, &entry, &mut others);
            store.drop_original(&entry);
        }
        let folders = std::mem::take(&mut store.record.kept.folders);
        store.remove_folders(&folders);
        store
            .save()
            .map_err(|_| PatchError::new(UNDO_FAILED).with("file", BACKUP))?;
    }
    Ok(undone)
}

/// Another patch changed the file right after this one did: its original
/// becomes this one's, so undoing it goes back past both
fn hand_over(from: &Store, entry: &Entry, others: &mut [Store]) {
    let After::Known(after) = &entry.after else {
        return;
    };
    for other in others {
        let Some(index) = other.record.kept.entries.iter().position(|top| {
            same_path(&top.path, &entry.path)
                && same(&top.before, after)
                && (top.backup.is_some() || top.before.is_none())
        }) else {
            continue;
        };
        let original = entry.backup.as_deref().and_then(|name| from.original(name));
        if entry.before.is_some() && original.is_none() {
            return;
        }
        let backup = match original {
            Some(original) => {
                let name = other.record.next.to_string();
                other.record.next += 1;
                if fs::rename(original, other.folder.join(&name)).is_err() {
                    return;
                }
                Some(name)
            }
            None => None,
        };
        let old = other.record.kept.entries[index].clone();
        other.drop_original(&old);
        let top = &mut other.record.kept.entries[index];
        top.before = entry.before.clone();
        top.backup = backup;
        let _ = other.save();
        return;
    }
}

#[tauri::command]
pub async fn begin_patch(
    app: tauri::AppHandle,
    dir: String,
    patch: String,
) -> Result<(), PatchError> {
    if Path::new(&dir).join(BACKUP).is_dir() {
        // Files may go back: a seeding torrent's must not change under it
        // (providers::torrent::seed)
        crate::providers::torrent::seed::stop_in(&app, &dir).await;
    }
    tauri::async_runtime::spawn_blocking(move || begin(&instance_root(&dir)?, &patch))
        .await
        .map_err(|_| PatchError::new("errors.begin_patch.failed"))?
}

/// See `end`. Every task that changed something stopped a seed of the folder.
#[tauri::command]
pub async fn end_patch(
    dir: String,
    patch: String,
    done: bool,
    undoable: bool,
) -> Result<(), PatchError> {
    tauri::async_runtime::spawn_blocking(move || end(&instance_root(&dir)?, &patch, done, undoable))
        .await
        .map_err(|_| PatchError::new("errors.end_patch.failed"))?
}

#[tauri::command]
pub async fn undo_patches(
    app: tauri::AppHandle,
    dir: String,
    patch: String,
) -> Result<Undone, PatchError> {
    if !Path::new(&dir).join(BACKUP).is_dir() {
        return Ok(Undone::default());
    }
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    tauri::async_runtime::spawn_blocking(move || undo(&instance_root(&dir)?, &patch))
        .await
        .map_err(|_| PatchError::new("errors.undo_patches.failed"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use crate::patches::delta::{patch_delta_in, tests::sample, Delta};

    fn instance(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let root = instance_root(scratch(name).to_str().unwrap()).unwrap();
        for (file, text) in files {
            put(&root, file, text);
        }
        root
    }

    /// Writes a file as every writer here does: a new one in its place
    fn put(root: &Path, file: &str, text: &str) {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let _ = fs::remove_file(&path);
        fs::write(path, text).unwrap();
    }

    fn read(root: &Path, file: &str) -> Option<String> {
        fs::read_to_string(root.join(file)).ok()
    }

    /// Runs a patch that writes `text` to each file, or deletes it
    fn patch(root: &Path, id: &str, changes: &[(&str, Option<&str>)], done: bool, undoable: bool) {
        begin(root, id).unwrap();
        change(root, id, changes);
        end(root, id, done, undoable).unwrap();
    }

    fn change(root: &Path, id: &str, changes: &[(&str, Option<&str>)]) {
        for (file, text) in changes {
            Track::open(root, Some(id))
                .changing(&[file.to_string()], || {
                    match text {
                        Some(text) => put(root, file, text),
                        None => fs::remove_file(root.join(file)).unwrap(),
                    }
                    Ok(())
                })
                .unwrap();
        }
    }

    fn undone(restored: usize, left: usize) -> Undone {
        Undone { restored, left }
    }

    #[test]
    fn undoes_changes_new_files_and_deletions() {
        let root = instance("backup-undo", &[("a", "a0"), ("b", "b0")]);
        let changes = [("a", Some("a1")), ("b", None), ("new/deep/c", Some("c1"))];
        patch(&root, "mod:x", &changes, true, true);
        assert_eq!(read(&root, "a").unwrap(), "a1");
        assert_eq!(read(&root, "b"), None);
        assert_eq!(undo(&root, "mod:x"), Ok(undone(3, 0)));
        assert_eq!(read(&root, "a").unwrap(), "a0");
        assert_eq!(read(&root, "b").unwrap(), "b0");
        assert!(!root.join("new").exists());
        assert!(!root.join(BACKUP).exists());
        assert_eq!(undo(&root, "mod:x"), Ok(undone(0, 0)));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keeps_the_first_original_over_runs_and_parts() {
        let root = instance("backup-runs", &[("a", "a0")]);
        patch(&root, "mod:x", &[("a", Some("a1"))], true, true);
        patch(&root, "mod:x", &[("a", Some("a2"))], true, true);
        patch(&root, "mod:x:settings", &[("a", Some("a3"))], true, true);
        // Another mod whose id starts the same is not a part
        patch(&root, "mod:xy", &[("b", Some("b1"))], true, true);
        assert_eq!(undo(&root, "mod:x"), Ok(undone(2, 0)));
        assert_eq!(read(&root, "a").unwrap(), "a0");
        assert_eq!(read(&root, "b").unwrap(), "b1");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_failed_run_leaves_the_files_as_it_found_them() {
        let root = instance("backup-failed", &[("a", "a0"), ("b", "b0")]);
        patch(&root, "p", &[("a", Some("a1"))], true, true);
        let changes = [("a", Some("a2")), ("b", None), ("c/d", Some("d1"))];
        patch(&root, "p", &changes, false, true);
        assert_eq!(read(&root, "a").unwrap(), "a1");
        assert_eq!(read(&root, "b").unwrap(), "b0");
        assert!(!root.join("c").exists());
        // What the run before it changed can still be undone
        assert_eq!(undo(&root, "p"), Ok(undone(1, 0)));
        assert_eq!(read(&root, "a").unwrap(), "a0");
        // A task that fails after its write too
        begin(&root, "p").unwrap();
        let failed: Result<(), _> = Track::open(&root, Some("p")).changing(&["a".into()], || {
            put(&root, "a", "half");
            Err(PatchError::new("errors.x"))
        });
        assert!(failed.is_err());
        end(&root, "p", false, false).unwrap();
        assert_eq!(read(&root, "a").unwrap(), "a0");
        assert!(!root.join(BACKUP).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_run_cut_short_is_undone_before_the_next() {
        let root = instance("backup-crash", &[("a", "a0"), ("b", "b0")]);
        begin(&root, "p").unwrap();
        change(&root, "p", &[("a", Some("a1")), ("b", Some("b1"))]);
        // Still going: another patch in the folder leaves it alone
        begin(&root, "q").unwrap();
        assert_eq!(read(&root, "a").unwrap(), "a1");
        // The launcher closed, and a download brought a new b
        lock().clear();
        put(&root, "b", "b from an update");
        begin(&root, "q").unwrap();
        assert_eq!(read(&root, "a").unwrap(), "a0");
        assert_eq!(read(&root, "b").unwrap(), "b from an update");
        assert!(!root.join(BACKUP).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn never_restores_over_a_file_changed_since() {
        let root = instance("backup-stale", &[("a", "a0"), ("b", "b0")]);
        patch(
            &root,
            "mod:x",
            &[("a", Some("a1")), ("b", None)],
            true,
            true,
        );
        put(&root, "a", "a from the player");
        put(&root, "b", "b from an update");
        assert_eq!(undo(&root, "mod:x"), Ok(undone(0, 2)));
        assert_eq!(read(&root, "a").unwrap(), "a from the player");
        assert_eq!(read(&root, "b").unwrap(), "b from an update");
        // The next patch drops what is out of date without undoing
        patch(
            &root,
            "mod:x",
            &[("a", Some("a1")), ("b", None)],
            true,
            true,
        );
        // Another size: Linux gives two writes this close the same time
        put(&root, "a", "a newer");
        put(&root, "b", "b newer");
        begin(&root, "other").unwrap();
        assert!(!root.join(BACKUP).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_change_under_another_goes_with_that_one() {
        let root = instance("backup-layers", &[("a", "a0")]);
        patch(&root, "mod:x", &[("a", Some("a1"))], true, true);
        // Another size: Linux gives two writes this close the same time
        patch(&root, "mod:y", &[("a", Some("a of y"))], true, true);
        assert_eq!(undo(&root, "mod:x"), Ok(undone(0, 1)));
        assert_eq!(read(&root, "a").unwrap(), "a of y");
        assert_eq!(undo(&root, "mod:y"), Ok(undone(1, 0)));
        assert_eq!(read(&root, "a").unwrap(), "a0");
        assert!(!root.join(BACKUP).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keeps_nothing_of_a_patch_that_is_not_undone() {
        let root = instance("backup-forget", &[("a", "a0")]);
        patch(&root, "server", &[("a", Some("a1"))], true, false);
        assert!(!root.join(BACKUP).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_diff_without_hashes_is_applied_once() {
        let root = instance("backup-diff", &[("game", "Hello, old world")]);
        fs::write(root.join("d"), sample()).unwrap();
        let task = Delta {
            file: "game".into(),
            diff: "d".into(),
            source: None,
            result: None,
            optional: false,
        };
        let run = || {
            begin(&root, "p").unwrap();
            let result = patch_delta_in(&root, &task, &mut Track::open(&root, Some("p")));
            end(&root, "p", true, false).unwrap();
            result
        };
        assert_eq!(run(), Ok(Some(1)));
        assert_eq!(run(), Ok(Some(0)));
        assert_eq!(read(&root, "game").unwrap(), "old world: HellO!");
        // An update brought the original again
        put(&root, "game", "Hello, old world");
        assert_eq!(run(), Ok(Some(1)));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_made_up_record_reaches_nothing_outside() {
        let dir = scratch("backup-forged");
        put(&dir, "outside", "mine");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        put(&root, "a", "a0");
        patch(&root, "mod:x", &[("a", Some("a1"))], true, true);
        let folder = root.join(BACKUP).join(folder_name("mod:x"));
        let mut record = read_record(&root, &folder).unwrap();
        for path in ["../outside", ".launcher-kept/x"] {
            record.kept.entries[0].path = path.into();
            record.kept.entries[0].after = After::Known(None);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("0"), "a0").unwrap();
            fs::write(folder.join(RECORD), serde_json::to_vec(&record).unwrap()).unwrap();
            let _ = undo(&root, "mod:x");
            assert_eq!(read(&dir, "outside").unwrap(), "mine");
            assert!(!root.join(".launcher-kept").exists());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_moved_folder_goes_back() {
        let root = instance(
            "backup-move",
            &[("Mods/a", "a0"), ("Mods/x/b", "b0"), ("On/a", "old")],
        );
        let steps = serde_json::from_str::<Vec<crate::patches::files::Step>>(
            r#"[{"op": "move", "from": "Mods/", "to": "On/"}, {"op": "folder", "path": "Empty/In"}]"#,
        )
        .unwrap();
        begin(&root, "mod:x").unwrap();
        let mut track = Track::open(&root, Some("mod:x"));
        crate::patches::files::run(&root, &steps, &[], &mut track).unwrap();
        end(&root, "mod:x", true, true).unwrap();
        assert_eq!(read(&root, "On/a").unwrap(), "a0");
        assert!(!root.join("Mods").exists() && root.join("Empty/In").is_dir());
        assert_eq!(undo(&root, "mod:x"), Ok(undone(4, 0)));
        assert_eq!(read(&root, "Mods/a").unwrap(), "a0");
        assert_eq!(read(&root, "Mods/x/b").unwrap(), "b0");
        assert_eq!(read(&root, "On/a").unwrap(), "old");
        assert!(!root.join("On/x").exists() && !root.join("Empty").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
