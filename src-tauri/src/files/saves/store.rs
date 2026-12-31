//! The backups themselves: zip files in one folder per game, each with a
//! `backup.json` saying what it holds.

use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use super::{
    computer::Computer,
    failed,
    places::{no_base, restorable, takes, Places, SaveFile, SaveRule, MAX_BYTES, STEAM},
};
use crate::{
    error::CommandError,
    files::confine::{confined_dir, is_plain_name, prepare_file},
    system::steam_shortcuts::SteamAccount,
};

const DAMAGED: &str = "errors.saves.damaged";
const OTHER_PATHS: &str = "errors.saves.other_paths";
const NOT_CHOSEN: &str = "errors.saves.not_chosen";

const DETAILS: &str = "backup.json";
/// A details file bigger than this is not one of ours
const MAX_DETAILS: u64 = 32 * 1024 * 1024;
/// What an unfinished backup and a restore's files are called meanwhile
const UNFINISHED: &str = ".unfinished";
const STAGED: &str = ".restoring";
/// A name longer than this is cut
const MAX_NAME: usize = 80;
/// A label file bigger than this is not one of ours
const MAX_LABEL: u64 = 4096;
/// Saves this much newer, in milliseconds, are newer: drives round the times
/// of files differently
const NEWER: u64 = 2000;

/// Backups and restores run one at a time: two at once would name, compare
/// and clean up over each other
static TURN: Mutex<()> = Mutex::new(());

/// The saves there are now
#[derive(Serialize)]
pub struct Found {
    files: usize,
    bytes: u64,
    /// The folders the files are in, without those inside another
    folders: Vec<PathBuf>,
}

impl Found {
    pub fn of(files: &[SaveFile]) -> Self {
        let mut folders: Vec<PathBuf> = Vec::new();
        let mut parents: Vec<&Path> = files.iter().filter_map(|file| file.path.parent()).collect();
        parents.sort();
        for dir in parents {
            let dir = dunce::simplified(dir);
            if !folders.iter().any(|listed| dir.starts_with(listed)) {
                folders.push(dir.to_path_buf());
            }
        }
        Self {
            files: files.len(),
            bytes: files.iter().map(|file| file.size).sum(),
            folders,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct DetailsFile {
    path: String,
    size: u64,
    /// When it was changed, in milliseconds since 1970: a zip's own times
    /// have no time zone
    modified: Option<u64>,
}

/// `backup.json`
#[derive(Serialize, Deserialize)]
struct Details {
    instance: String,
    reason: String,
    created: u64,
    /// Of every file's name and content: two backups of the same saves have
    /// the same
    digest: String,
    files: Vec<DetailsFile>,
    /// Where it was made; none in backups of version 1.0.0
    #[serde(default, skip_serializing_if = "Option::is_none")]
    computer: Option<Computer>,
    /// What the player had chosen to back up; empty for all there was.
    /// Files it leaves out are not missing from the backup.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    only: Vec<String>,
    /// Whose saves they are, when Steam keeps them apart for each account
    #[serde(default, skip_serializing_if = "Option::is_none")]
    account: Option<SteamAccount>,
}

/// What the player says of a backup, in a file beside it: the zip is never
/// written again
#[derive(Default, Clone, Serialize, Deserialize)]
struct Label {
    #[serde(default)]
    name: String,
    /// Never deleted to make room for a newer one
    #[serde(default)]
    locked: bool,
}

/// "<backup>.json" beside "<backup>.zip"
fn label_path(backup: &Path) -> PathBuf {
    backup.with_extension("json")
}

/// None when there is none, so nothing is said of it
fn read_label(backup: &Path) -> Option<Label> {
    let path = label_path(backup);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let label = (meta.len() <= MAX_LABEL)
        .then(|| fs::read(&path).ok())
        .flatten()
        .and_then(|text| serde_json::from_slice(&text).ok());
    // One that can't be read may have locked it: better kept than deleted
    Some(label.unwrap_or(Label {
        name: String::new(),
        locked: true,
    }))
}

/// A backup, for the page
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    /// Its file's name
    pub file: String,
    /// The version of the game it was made of
    pub instance_id: String,
    /// What it was made for: "manual", "update", "restore" and so on
    pub reason: String,
    /// Milliseconds since 1970
    pub created: u64,
    /// What the zip file takes
    pub size: u64,
    pub files: usize,
    /// Nothing changed since it was made, so no new one was
    pub unchanged: bool,
    /// What the player called it, "" for nothing
    pub name: String,
    pub locked: bool,
    /// The other computer it was made on; none for this one's
    pub computer: Option<String>,
    /// The Steam account its saves are of; none when they are not an account's
    pub account: Option<String>,
    /// That account is not the one in use
    pub other_account: bool,
    /// When its newest file was changed, in milliseconds since 1970
    pub saved: Option<u64>,
    #[serde(skip)]
    pub(super) digest: String,
}

fn millis(time: SystemTime) -> Option<u64> {
    let since = time.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(since.as_millis()).ok()
}

/// "2026-12-21 10-15-30" (UTC), for a backup's file name
pub(super) fn date_name(millis: u64) -> String {
    let seconds = millis / 1000;
    let (days, rest) = ((seconds / 86_400) as i64, seconds % 86_400);
    // Days to a date, by Howard Hinnant's civil_from_days
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}-{:02}-{:02}",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

fn zip_error(path: &Path, error: zip::result::ZipError) -> CommandError {
    failed(path, &io::Error::other(error))
}

/// Copies and hashes at once
struct Hashed<'a, W> {
    to: W,
    hash: &'a mut Sha256,
}

impl<W: Write> Write for Hashed<'_, W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.to.write(bytes)?;
        self.hash.update(&bytes[..written]);
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.to.flush()
    }
}

/// Adds a file to what tells two backups apart, and copies it
fn digest_file(
    save: &SaveFile,
    hash: &mut Sha256,
    to: &mut impl Write,
) -> Result<u64, CommandError> {
    let mut reader = File::open(&save.path).map_err(|err| failed(&save.path, &err))?;
    hash.update(save.name.as_bytes());
    hash.update([0]);
    let size =
        io::copy(&mut reader, &mut Hashed { to, hash }).map_err(|err| failed(&save.path, &err))?;
    hash.update(size.to_le_bytes());
    Ok(size)
}

fn hex(hash: Sha256) -> String {
    hash.finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Whether saves last changed at `saved`, with that digest, are newer than
/// `files` and not the same
pub(super) fn is_newer(
    files: &[SaveFile],
    saved: Option<u64>,
    digest: &str,
) -> Result<bool, CommandError> {
    let here = files
        .iter()
        .filter_map(|file| file.modified.and_then(millis))
        .max();
    if saved.unwrap_or_default() <= here.map_or(0, |at| at + NEWER) {
        return Ok(false);
    }
    let mut hash = Sha256::new();
    for file in files {
        digest_file(file, &mut hash, &mut io::sink())?;
    }
    Ok(hex(hash) != digest)
}

fn open_zip(path: &Path) -> Option<(ZipArchive<File>, Details)> {
    // A link here is not one of ours
    if !fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
        return None;
    }
    let mut archive = ZipArchive::new(File::open(path).ok()?).ok()?;
    let mut text = Vec::new();
    archive
        .by_name(DETAILS)
        .ok()?
        .take(MAX_DETAILS)
        .read_to_end(&mut text)
        .ok()?;
    let details = serde_json::from_slice(&text).ok()?;
    Some((archive, details))
}

/// A file of a backup, taken out and waiting to go in place
struct Staged {
    base: String,
    segments: Vec<String>,
    name: String,
    path: PathBuf,
    modified: Option<SystemTime>,
}

/// Deletes the folder of a restore's files, however it ends
struct StagingDir(PathBuf);

impl Drop for StagingDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// A game's backups
pub struct Store {
    pub(super) dir: PathBuf,
    pub(super) computer: Option<Computer>,
    /// What the player chose to back up, noted in the backups made
    only: Vec<String>,
    /// The Steam account in use
    account: Option<SteamAccount>,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            computer: None,
            only: Vec::new(),
            account: None,
        }
    }

    /// The computer its backups are made on
    pub fn on(self, computer: Option<Computer>) -> Self {
        Self { computer, ..self }
    }

    /// The Steam account whose saves they are, where Steam has one's own
    pub fn of(self, account: Option<SteamAccount>) -> Self {
        Self { account, ..self }
    }

    /// What its backups take of the folder the player picked
    pub fn only(self, only: Vec<String>) -> Self {
        Self { only, ..self }
    }

    pub fn folder(&self) -> Result<PathBuf, CommandError> {
        fs::create_dir_all(&self.dir).map_err(|err| failed(&self.dir, &err))?;
        Ok(self.dir.clone())
    }

    /// Writes `files` to a zip at `path`, and what it holds
    fn write_zip(
        &self,
        path: &Path,
        files: &[SaveFile],
        instance: &str,
        reason: &str,
        created: u64,
    ) -> Result<Details, CommandError> {
        let file = File::create(path).map_err(|err| failed(path, &err))?;
        let mut zip = ZipWriter::new(io::BufWriter::new(file));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut hash = Sha256::new();
        let mut listed = Vec::with_capacity(files.len());
        for save in files {
            zip.start_file(
                &save.name,
                options.large_file(save.size >= u64::from(u32::MAX)),
            )
            .map_err(|err| zip_error(path, err))?;
            let size = digest_file(save, &mut hash, &mut zip)?;
            listed.push(DetailsFile {
                path: save.name.clone(),
                size,
                modified: save.modified.and_then(millis),
            });
        }
        let of_steam = format!("{STEAM}/");
        let details = Details {
            instance: instance.into(),
            reason: reason.into(),
            created,
            digest: hex(hash),
            files: listed,
            computer: self.computer.clone(),
            only: self.only.clone(),
            account: self
                .account
                .clone()
                .filter(|_| files.iter().any(|save| save.name.starts_with(&of_steam))),
        };
        let text = serde_json::to_vec(&details).map_err(|err| failed(path, &err.into()))?;
        zip.start_file(DETAILS, options)
            .map_err(|err| zip_error(path, err))?;
        zip.write_all(&text).map_err(|err| failed(path, &err))?;
        let mut writer = zip.finish().map_err(|err| zip_error(path, err))?;
        writer.flush().map_err(|err| failed(path, &err))?;
        writer
            .get_ref()
            .sync_all()
            .map_err(|err| failed(path, &err))?;
        Ok(details)
    }

    /// The backups, the newest first. A file that isn't one is left out.
    pub fn list(&self) -> Vec<Backup> {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut backups: Vec<Backup> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let file = entry.file_name().into_string().ok()?;
                if !file.ends_with(".zip") {
                    return None;
                }
                let (_, details) = open_zip(&entry.path())?;
                let label = read_label(&entry.path()).unwrap_or_default();
                Some(Backup {
                    name: label.name,
                    locked: label.locked,
                    ..self.backup_of(file, &details, entry.metadata().ok()?.len(), false)
                })
            })
            .collect();
        backups.sort_by(|a, b| b.created.cmp(&a.created).then(b.file.cmp(&a.file)));
        backups
    }

    /// Backs `files` up and deletes the oldest of the instance's backups
    /// past `keep`, but never `spare` nor a locked one, which don't count.
    /// Those of another Steam account are neither counted nor deleted.
    pub fn backup(
        &self,
        files: &[SaveFile],
        instance: &str,
        reason: &str,
        keep: usize,
        spare: Option<&str>,
    ) -> Result<Option<Backup>, CommandError> {
        let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.make(files, instance, reason, keep, spare)
    }

    fn make(
        &self,
        files: &[SaveFile],
        instance: &str,
        reason: &str,
        keep: usize,
        spare: Option<&str>,
    ) -> Result<Option<Backup>, CommandError> {
        if files.is_empty() {
            return Ok(None);
        }
        self.folder()?;
        let before = self.list();
        // Never the same or an earlier time than one there is, should the
        // clock have gone back: the order is what gets deleted
        let created = millis(SystemTime::now())
            .unwrap_or_default()
            .max(before.first().map_or(0, |newest| newest.created + 1));
        let temp = self.dir.join(UNFINISHED);
        let details = self
            .write_zip(&temp, files, instance, reason, created)
            .inspect_err(|_| {
                let _ = fs::remove_file(&temp);
            })?;
        if let Some(same) = before
            .iter()
            .find(|backup| backup.instance_id == instance && !backup.other_account)
            .filter(|newest| newest.digest == details.digest)
        {
            let _ = fs::remove_file(&temp);
            return Ok(Some(Backup {
                unchanged: true,
                ..same.clone()
            }));
        }
        let (file, path) = free_name(&self.dir, &date_name(created));
        fs::rename(&temp, &path).map_err(|err| failed(&path, &err))?;
        let size = fs::metadata(&path).map_or(0, |meta| meta.len());
        for old in before
            .iter()
            .filter(|backup| {
                backup.instance_id == instance && !backup.locked && !backup.other_account
            })
            .skip(keep.max(1) - 1)
            .filter(|backup| spare != Some(backup.file.as_str()))
        {
            let path = self.dir.join(&old.file);
            match fs::remove_file(&path) {
                Ok(()) => {
                    let _ = fs::remove_file(label_path(&path));
                }
                Err(error) => eprintln!("An old backup could not be deleted: {error}"),
            }
        }
        Ok(Some(self.backup_of(file, &details, size, false)))
    }

    /// Another computer's newest backup of the instance, of the Steam account
    /// in use here, when its saves were
    /// changed after `files`, the ones here, and are not the same
    pub fn newer_elsewhere(
        &self,
        files: &[SaveFile],
        instance: &str,
    ) -> Result<Option<Backup>, CommandError> {
        if self.computer.is_none() {
            return Ok(None);
        }
        let Some(newest) = self
            .list()
            .into_iter()
            .filter(|backup| {
                backup.instance_id == instance && backup.computer.is_some() && !backup.other_account
            })
            .max_by_key(|backup| backup.saved)
        else {
            return Ok(None);
        };
        Ok(is_newer(files, newest.saved, &newest.digest)?.then_some(newest))
    }

    /// Takes in a backup that came as the file `temp`, in this folder. What
    /// is in it was made elsewhere, as in a synced folder: restoring checks it.
    pub fn receive(&self, temp: &Path, name: &str, locked: bool) -> Result<Backup, CommandError> {
        let file = {
            let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let damaged = || CommandError::new(DAMAGED).with("file", name);
            let (_, details) = open_zip(temp).ok_or_else(damaged)?;
            let (file, path) = free_name(&self.dir, &date_name(details.created));
            fs::rename(temp, &path).map_err(|err| failed(&path, &err))?;
            file
        };
        if locked || !name.trim().is_empty() {
            self.label(&file, name, locked)?;
        }
        self.list()
            .into_iter()
            .find(|backup| backup.file == file)
            .ok_or_else(|| CommandError::new(DAMAGED).with("file", file))
    }

    fn path_of(&self, file: &str) -> Result<PathBuf, CommandError> {
        if !is_plain_name(file) || !file.ends_with(".zip") {
            return Err(CommandError::new(DAMAGED).with("file", file));
        }
        Ok(self.dir.join(file))
    }

    pub fn delete(&self, file: &str) -> Result<(), CommandError> {
        let path = self.path_of(file)?;
        match fs::remove_file(&path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(failed(&path, &error)),
            _ => {
                let _ = fs::remove_file(label_path(&path));
                Ok(())
            }
        }
    }

    /// Names a backup, and locks it so no newer one takes its place
    pub fn label(&self, file: &str, name: &str, locked: bool) -> Result<(), CommandError> {
        let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let backup = self.path_of(file)?;
        if !fs::symlink_metadata(&backup).is_ok_and(|meta| meta.is_file()) {
            return Err(CommandError::new(DAMAGED).with("file", file));
        }
        let label = Label {
            name: name.trim().chars().take(MAX_NAME).collect(),
            locked,
        };
        let path = label_path(&backup);
        if label.name.is_empty() && !locked {
            return match fs::remove_file(&path) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => Err(failed(&path, &error)),
                _ => Ok(()),
            };
        }
        // Beside it first: a full disk leaves the one there whole
        let temp = self.dir.join(UNFINISHED);
        serde_json::to_vec(&label)
            .map_err(io::Error::from)
            .and_then(|text| fs::write(&temp, text))
            .and_then(|()| fs::rename(&temp, &path))
            .map_err(|err| {
                let _ = fs::remove_file(&temp);
                failed(&path, &err)
            })
    }

    /// Makes the saves what they were in a backup. Everything is unpacked
    /// and checked first, then the present saves are backed up; only then is
    /// anything replaced, and saves the backup doesn't have go last.
    /// Files the player's choice leaves out, now or when it was made, stay as
    /// they are.
    pub fn restore(
        &self,
        file: &str,
        places: &Places,
        rules: &[SaveRule],
        instance: &str,
        keep: usize,
    ) -> Result<(), CommandError> {
        let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let staging = StagingDir(self.dir.join(STAGED));
        let _ = fs::remove_dir_all(&staging.0);
        let (staged, only) = self.stage(file, rules, &staging.0)?;
        let present = places.scan(rules)?;
        self.make(&present, instance, "restore", keep, Some(file))?;

        for save in &staged {
            put_in_place(save, places)?;
        }
        let kept: HashSet<String> = staged.iter().map(|save| save.name.to_lowercase()).collect();
        for gone in present
            .iter()
            .filter(|save| !kept.contains(&save.name.to_lowercase()) && takes(&only, &save.name))
        {
            fs::remove_file(&gone.path).map_err(|err| failed(&gone.path, &err))?;
        }
        Ok(())
    }

    fn backup_of(&self, file: String, details: &Details, size: u64, unchanged: bool) -> Backup {
        let elsewhere = details.computer.as_ref().filter(|made_on| {
            self.computer
                .as_ref()
                .is_some_and(|here| here.id != made_on.id)
        });
        let account = details.account.as_ref();
        let in_use = self.account.as_ref();
        Backup {
            file,
            instance_id: details.instance.clone(),
            reason: details.reason.clone(),
            created: details.created,
            size,
            files: details.files.len(),
            unchanged,
            name: String::new(),
            locked: false,
            computer: elsewhere.map(|computer| computer.name.clone()),
            account: account.map(|account| account.name.clone()),
            other_account: account
                .is_some_and(|account| in_use.is_none_or(|here| here.id != account.id)),
            saved: details.files.iter().filter_map(|file| file.modified).max(),
            digest: details.digest.clone(),
        }
    }

    /// Unpacks a backup's files into `to`, under numbers for names. Resolves
    /// with them and what had been chosen when it was made.
    fn stage(
        &self,
        file: &str,
        rules: &[SaveRule],
        to: &Path,
    ) -> Result<(Vec<Staged>, Vec<String>), CommandError> {
        let damaged = || CommandError::new(DAMAGED).with("file", file);
        let (mut archive, details) = open_zip(&self.path_of(file)?).ok_or_else(damaged)?;
        fs::create_dir_all(to).map_err(|err| failed(to, &err))?;
        let mut staged = Vec::new();
        let mut left_out = false;
        let mut room = MAX_BYTES;
        for (index, listed) in details.files.iter().enumerate() {
            let (base, segments) =
                restorable(&listed.path, rules).ok_or(CommandError::new(OTHER_PATHS))?;
            if !takes(&self.only, &listed.path) {
                left_out = true;
                continue;
            }
            let entry = archive.by_name(&listed.path).map_err(|_| damaged())?;
            let path = to.join(index.to_string());
            let mut target = File::create(&path).map_err(|err| failed(&path, &err))?;
            // Reading to the end checks its CRC
            let size = io::copy(&mut entry.take(room + 1), &mut target).map_err(|_| damaged())?;
            if size != listed.size || size > room {
                return Err(damaged());
            }
            room -= size;
            staged.push(Staged {
                base,
                segments,
                name: listed.path.clone(),
                path,
                modified: listed
                    .modified
                    .and_then(|at| UNIX_EPOCH.checked_add(Duration::from_millis(at))),
            });
        }
        if staged.is_empty() {
            return Err(if left_out {
                CommandError::new(NOT_CHOSEN)
            } else {
                damaged()
            });
        }
        Ok((staged, details.only))
    }
}

/// "<name>.zip" in `dir`, or the first "<name> (2).zip" that is free
fn free_name(dir: &Path, name: &str) -> (String, PathBuf) {
    (1..)
        .map(|n| match n {
            1 => format!("{name}.zip"),
            _ => format!("{name} ({n}).zip"),
        })
        .map(|file| (file.clone(), dir.join(file)))
        .find(|(_, path)| fs::symlink_metadata(path).is_err())
        .expect("a free name")
}

/// Copies one game's backups, but those `to` has already. Adds what it made
/// to `made`, and what may go to `moved`.
fn copy_game(
    from: &Store,
    to: &Store,
    made: &mut Vec<PathBuf>,
    moved: &mut Vec<PathBuf>,
) -> Result<(), CommandError> {
    let there = to.list();
    for backup in from.list() {
        let source = from.dir.join(&backup.file);
        let same = |other: &Backup| {
            (&other.digest, other.created, &other.instance_id)
                == (&backup.digest, backup.created, &backup.instance_id)
        };
        let label = label_path(&source);
        let labelled = read_label(&source).is_some();
        let target = if let Some(there) = there.iter().find(|other| same(other)) {
            to.dir.join(&there.file)
        } else {
            let dir = to.folder()?;
            let temp = dir.join(UNFINISHED);
            let name = backup.file.trim_end_matches(".zip");
            let (_, target) = free_name(&dir, name);
            fs::copy(&source, &temp)
                .and_then(|_| fs::rename(&temp, &target))
                .map_err(|err| {
                    let _ = fs::remove_file(&temp);
                    failed(&target, &err)
                })?;
            made.push(target.clone());
            target
        };
        // What was said of the one there already stays
        if labelled && read_label(&target).is_none() {
            let copy = label_path(&target);
            fs::copy(&label, &copy).map_err(|err| failed(&copy, &err))?;
            made.push(copy);
        }
        moved.push(source);
        if labelled {
            moved.push(label);
        }
    }
    Ok(())
}

/// Moves every game's backups from one folder to another. `commit` makes the
/// new folder the one in use, between copying them and deleting the old
/// ones: when either fails, the old folder is as it was. An old folder that
/// can't be reached has nothing to move.
pub fn relocate(
    from: &Path,
    to: &Path,
    commit: impl FnOnce() -> Result<(), CommandError>,
) -> Result<(), CommandError> {
    let _turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let real = |dir: &Path| fs::canonicalize(dir).ok();
    if !from.is_dir() || real(from) == real(to) {
        return commit();
    }
    let (mut made, mut moved) = (Vec::new(), Vec::new());
    let copied = (|| {
        for entry in fs::read_dir(from).map_err(|err| failed(from, &err))? {
            let entry = entry.map_err(|err| failed(from, &err))?;
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                copy_game(
                    &Store::new(entry.path()),
                    &Store::new(to.join(entry.file_name())),
                    &mut made,
                    &mut moved,
                )?;
            }
        }
        commit()
    })();
    let done = if copied.is_ok() { &moved } else { &made };
    for path in done {
        if let Err(error) = fs::remove_file(path) {
            eprintln!("A moved backup could not be deleted: {error}");
        }
        // Only goes once it is empty
        if let Some(dir) = path.parent() {
            let _ = fs::remove_dir(dir);
        }
    }
    copied
}

/// Copies an unpacked file to where it belongs, beside the one there first,
/// so a full disk leaves that one whole
fn put_in_place(save: &Staged, places: &Places) -> Result<(), CommandError> {
    let base = places.base(&save.base).ok_or_else(|| no_base(&save.name))?;
    fs::create_dir_all(base).map_err(|err| failed(base, &err))?;
    let root = fs::canonicalize(base).map_err(|err| failed(base, &err))?;
    let (name, folders) = save
        .segments
        .split_last()
        .ok_or_else(|| no_base(&save.name))?;
    let dir = confined_dir(&root, &root, folders)?;
    let target = prepare_file(&dir, name)?;
    let beside = prepare_file(&dir, &format!("{name}{UNFINISHED}"))?;
    let copied = (|| {
        let mut writer = File::create(&beside)?;
        io::copy(&mut File::open(&save.path)?, &mut writer)?;
        if let Some(at) = save.modified {
            let _ = writer.set_modified(at);
        }
        writer.sync_all()?;
        drop(writer);
        fs::rename(&beside, &target)
    })();
    copied.map_err(|err| {
        let _ = fs::remove_file(&beside);
        failed(&target, &err)
    })
}

#[cfg(test)]
mod tests {
    use super::super::places::tests::{made_up, rule, write};
    use super::*;
    use crate::files::confine::tests::scratch;

    fn game(home: &Path) -> (Store, Places, Vec<SaveRule>) {
        write(&home.join("Documents/Game/slot1.sav"), "one");
        write(&home.join("Documents/Game/deep/slot2.sav"), "two");
        (
            Store::new(home.join("AppData/Roaming/Launcher/saves/game")),
            made_up(home),
            vec![rule("documents", "Game")],
        )
    }

    fn read(path: PathBuf) -> String {
        fs::read_to_string(path).unwrap()
    }

    #[test]
    fn moves_backups_to_another_folder() {
        let home = scratch("saves-move");
        let (store, places, rules) = game(&home);
        let from = home.join("AppData/Roaming/Launcher/saves");
        let to = home.join("Cloud");
        fs::create_dir_all(&to).unwrap();
        let back_up = |store: &Store| {
            store
                .backup(&places.scan(&rules).unwrap(), "1.0", "manual", 10, None)
                .unwrap()
                .unwrap()
        };
        let first = back_up(&store);

        // Nothing changes when the new folder can't be put to use
        assert!(relocate(&from, &to, || Err(DAMAGED.into())).is_err());
        assert_eq!(store.list().len(), 1);
        assert!(Store::new(to.join("game")).list().is_empty());

        // Another computer's backup under the same name stays
        write(&home.join("Documents/Game/slot1.sav"), "elsewhere");
        let moved = Store::new(to.join("game"));
        let other = back_up(&moved);
        fs::rename(
            to.join("game").join(&other.file),
            to.join("game").join(&first.file),
        )
        .unwrap();
        relocate(&from, &to, || Ok(())).unwrap();
        assert!(store.list().is_empty());
        assert_eq!(moved.list().len(), 2);

        // Those there already are not copied twice
        fs::create_dir_all(from.join("game")).unwrap();
        fs::copy(
            to.join("game").join(&first.file),
            from.join("game").join(&first.file),
        )
        .unwrap();
        relocate(&from, &to, || Ok(())).unwrap();
        assert_eq!(moved.list().len(), 2);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn finds_newer_saves_of_another_computer() {
        let home = scratch("saves-elsewhere");
        let (store, places, rules) = game(&home);
        let computer = |name: &str| {
            Some(Computer {
                id: name.into(),
                name: name.into(),
            })
        };
        let here = store.on(computer("desk"));
        let there = Store::new(here.dir.clone()).on(computer("deck"));
        let slot = home.join("Documents/Game/slot1.sav");
        let at = |seconds| {
            for file in [&slot, &home.join("Documents/Game/deep/slot2.sav")] {
                File::options()
                    .write(true)
                    .open(file)
                    .unwrap()
                    .set_modified(UNIX_EPOCH + Duration::from_secs(seconds))
                    .unwrap();
            }
            places.scan(&rules).unwrap()
        };
        let newer = |files: &[SaveFile]| here.newer_elsewhere(files, "1.0").unwrap();

        // Its own newer backup is not another's
        here.backup(&at(9000), "1.0", "manual", 10, None).unwrap();
        assert_eq!(newer(&at(1000)), None);

        write(&slot, "further");
        let made = there
            .backup(&at(5000), "1.0", "session", 10, None)
            .unwrap()
            .unwrap();
        assert_eq!(made.computer, None);
        // The same saves, only with older times
        assert_eq!(newer(&at(1000)), None);
        write(&slot, "behind");
        let found = newer(&at(1000)).unwrap();
        assert_eq!(
            (found.file, found.computer.as_deref()),
            (made.file, Some("deck"))
        );
        assert_eq!(here.newer_elsewhere(&at(1000), "2.0").unwrap(), None);
        // Played here since
        assert_eq!(newer(&at(6000)), None);
        // None here yet
        assert!(newer(&[]).is_some());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn backs_up_and_restores() {
        let home = scratch("saves-restore");
        let (store, places, rules) = game(&home);
        let folder = home.join("Documents/Game");
        let old = UNIX_EPOCH + Duration::from_millis(1_600_000_000_000);
        File::options()
            .write(true)
            .open(folder.join("slot1.sav"))
            .unwrap()
            .set_modified(old)
            .unwrap();
        let made = store
            .backup(&places.scan(&rules).unwrap(), "1.0", "manual", 10, None)
            .unwrap()
            .unwrap();
        assert_eq!((made.files, made.unchanged), (2, false));

        // Changed, deleted and new since
        write(&folder.join("slot1.sav"), "changed");
        fs::remove_dir_all(folder.join("deep")).unwrap();
        write(&folder.join("slot3.sav"), "three");
        store
            .restore(&made.file, &places, &rules, "1.0", 10)
            .unwrap();
        assert_eq!(read(folder.join("slot1.sav")), "one");
        assert_eq!(read(folder.join("deep/slot2.sav")), "two");
        assert!(!folder.join("slot3.sav").exists());
        assert_eq!(
            fs::metadata(folder.join("slot1.sav"))
                .unwrap()
                .modified()
                .unwrap(),
            old
        );

        // What was there before can come back too
        let list = store.list();
        assert_eq!(
            list.iter().map(|b| b.reason.as_str()).collect::<Vec<_>>(),
            ["restore", "manual"]
        );
        store
            .restore(&list[0].file, &places, &rules, "1.0", 10)
            .unwrap();
        assert_eq!(read(folder.join("slot3.sav")), "three");
        // Nothing of the work is left over
        let left: Vec<_> = fs::read_dir(&store.dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| !name.ends_with(".zip"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn keeps_the_newest_of_each_version() {
        let home = scratch("saves-keep");
        let (store, places, rules) = game(&home);
        let make = |text: &str, version: &str| {
            write(&home.join("Documents/Game/slot1.sav"), text);
            store
                .backup(&places.scan(&rules).unwrap(), version, "update", 2, None)
                .unwrap()
                .unwrap()
        };
        make("0", "2.0");
        let first = make("1", "1.0");
        make("2", "1.0");
        // The same saves make no new one
        assert!(make("2", "1.0").unchanged);
        assert_eq!(store.list().len(), 3);
        make("3", "1.0");
        let left = store.list();
        assert_eq!(left.len(), 3);
        assert!(left.iter().all(|backup| backup.file != first.file));
        assert!(left.iter().any(|backup| backup.instance_id == "2.0"));
        store.delete(&left[0].file).unwrap();
        assert_eq!(store.list().len(), 2);
        assert!(store.delete("../other.zip").is_err());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn locked_backups_stay_and_keep_their_names() {
        let home = scratch("saves-locked");
        let (store, places, rules) = game(&home);
        let make = |text: &str| {
            write(&home.join("Documents/Game/slot1.sav"), text);
            store
                .backup(&places.scan(&rules).unwrap(), "1.0", "manual", 2, None)
                .unwrap()
                .unwrap()
        };
        let first = make("1");
        store
            .label(&first.file, "  Before the boss ", true)
            .unwrap();
        for text in ["2", "3", "4"] {
            make(text);
        }
        // The two newest, and the locked one beside them
        let left = store.list();
        assert_eq!(left.len(), 3);
        let kept = left.last().unwrap();
        assert_eq!(
            (kept.file.as_str(), kept.name.as_str(), kept.locked),
            (first.file.as_str(), "Before the boss", true)
        );

        // Both move with it
        let from = home.join("AppData/Roaming/Launcher/saves");
        let to = home.join("Cloud");
        fs::create_dir_all(&to).unwrap();
        relocate(&from, &to, || Ok(())).unwrap();
        assert!(!from.join("game").exists());
        let moved = Store::new(to.join("game"));
        let kept = moved.list().pop().unwrap();
        assert_eq!((kept.name.as_str(), kept.locked), ("Before the boss", true));

        // One that can't be read counts as locked
        let label = label_path(&moved.dir.join(&kept.file));
        fs::write(&label, "{").unwrap();
        assert!(moved.list().pop().unwrap().locked);

        moved.label(&kept.file, "", false).unwrap();
        assert!(!label.exists());
        assert!(!moved.list().pop().unwrap().locked);
        moved.label(&kept.file, "Again", false).unwrap();
        moved.delete(&kept.file).unwrap();
        assert!(!label.exists());
        assert!(moved.label(&kept.file, "Gone", true).is_err());
        assert!(moved.label("../other.zip", "", true).is_err());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn restoring_the_oldest_keeps_it() {
        let home = scratch("saves-spare");
        let (store, places, rules) = game(&home);
        let made = store
            .backup(&places.scan(&rules).unwrap(), "1.0", "manual", 1, None)
            .unwrap()
            .unwrap();
        write(&home.join("Documents/Game/slot1.sav"), "changed");
        store
            .restore(&made.file, &places, &rules, "1.0", 1)
            .unwrap();
        assert!(store.list().iter().any(|backup| backup.file == made.file));
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn refuses_a_backup_of_other_paths_or_a_damaged_one() {
        let home = scratch("saves-other");
        let (store, places, rules) = game(&home);
        let made = store
            .backup(&places.scan(&rules).unwrap(), "1.0", "manual", 5, None)
            .unwrap()
            .unwrap();
        write(&home.join("Documents/Game/slot1.sav"), "now");
        let key = |file: &str, rules: &[SaveRule]| {
            store
                .restore(file, &places, rules, "1.0", 5)
                .unwrap_err()
                .key
        };
        assert_eq!(key(&made.file, &[rule("documents", "Else")]), OTHER_PATHS);
        fs::write(store.dir.join("bad.zip"), "not a zip").unwrap();
        assert_eq!(key("bad.zip", &rules), DAMAGED);
        assert_eq!(key("..\\bad.zip", &rules), DAMAGED);

        // One made to write elsewhere
        let path = store.dir.join("evil.zip");
        let evil = SaveFile {
            name: "documents/Game/../../evil.txt".into(),
            path: home.join("Documents/Game/slot1.sav"),
            size: 3,
            modified: None,
        };
        store.write_zip(&path, &[evil], "1.0", "manual", 1).unwrap();
        assert_eq!(key("evil.zip", &rules), OTHER_PATHS);
        assert_eq!(read(home.join("Documents/Game/slot1.sav")), "now");
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn leaves_files_that_were_not_chosen_alone() {
        let home = scratch("saves-only");
        let picked = home.join("Documents/Game");
        let places = made_up(&home).with_custom(&picked).unwrap();
        let only = |only: &[&str]| -> Vec<String> { only.iter().map(|e| e.to_string()).collect() };
        let store = |chosen: &[&str]| Store::new(home.join("backups")).only(only(chosen));
        let back_up = |chosen: &[&str]| {
            let files = places.scan(&[SaveRule::custom(only(chosen))]).unwrap();
            store(chosen)
                .backup(&files, "1.0", "manual", 10, None)
                .unwrap()
                .unwrap()
        };
        let restore = |file: &str, chosen: &[&str]| {
            let rules = [SaveRule::custom(only(chosen))];
            store(chosen).restore(file, &places, &rules, "1.0", 10)
        };
        let set = |text: &str| {
            write(&picked.join("a.sav"), text);
            write(&picked.join("config.ini"), text);
        };
        set("old");
        let whole = back_up(&[]);
        let chosen = back_up(&["*.sav"]);
        assert_eq!((whole.files, chosen.files), (2, 1));

        // A backup of everything, with only some chosen since
        set("new");
        write(&picked.join("b.sav"), "new");
        restore(&whole.file, &["*.sav"]).unwrap();
        assert_eq!(read(picked.join("a.sav")), "old");
        assert_eq!(read(picked.join("config.ini")), "new");
        assert!(!picked.join("b.sav").exists());

        // A backup of some, with everything chosen since
        set("newer");
        write(&picked.join("b.sav"), "newer");
        restore(&chosen.file, &[]).unwrap();
        assert_eq!(read(picked.join("a.sav")), "old");
        assert_eq!(read(picked.join("config.ini")), "newer");
        assert!(!picked.join("b.sav").exists());

        let nothing = restore(&chosen.file, &["/config.ini"]).unwrap_err();
        assert_eq!(nothing.key, NOT_CHOSEN);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn keeps_steam_accounts_apart() {
        let home = scratch("saves-accounts");
        let places = made_up(&home);
        let rules = [rule("steamUserData", "730")];
        let saved = home.join("Steam/userdata/11/730/config.cfg");
        let of = |computer: &str, id: &str| {
            Store::new(home.join("backups"))
                .on(Some(Computer {
                    id: computer.into(),
                    name: computer.into(),
                }))
                .of(Some(SteamAccount {
                    id: id.into(),
                    name: format!("Player {id}"),
                }))
        };
        let back_up = |store: &Store, text: &str| {
            write(&saved, text);
            store
                .backup(&places.scan(&rules).unwrap(), "1.0", "session", 1, None)
                .unwrap()
                .unwrap()
        };
        let (first, second) = (of("desk", "1"), of("desk", "2"));
        let kept = back_up(&first, "one");
        assert_eq!(kept.account.as_deref(), Some("Player 1"));
        assert!(!kept.other_account);
        // The same files of another account are not the same saves, and its
        // backups make no room among the others
        assert!(!back_up(&second, "one").unchanged);
        back_up(&second, "two");
        let list = first.list();
        assert_eq!(
            list.iter()
                .map(|backup| (backup.account.as_deref(), backup.other_account))
                .collect::<Vec<_>>(),
            [(Some("Player 2"), true), (Some("Player 1"), false)]
        );
        assert_eq!(list[1].file, kept.file);

        // Only the same account's are newer ones
        let elsewhere = |id| of("deck", id).newer_elsewhere(&[], "1.0").unwrap();
        assert_eq!(elsewhere("1").unwrap().file, kept.file);
        assert_eq!(elsewhere("3"), None);

        // Another's can still be put in place of this one's
        second
            .restore(&kept.file, &places, &rules, "1.0", 5)
            .unwrap();
        assert_eq!(read(saved.clone()), "one");
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn no_saves_make_no_backup() {
        let home = scratch("saves-none");
        let store = Store::new(home.join("backups"));
        assert_eq!(store.backup(&[], "1.0", "manual", 5, None), Ok(None));
        assert!(!home.join("backups").exists());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn names_backups_by_date() {
        assert_eq!(date_name(0), "1970-01-01 00-00-00");
        assert_eq!(date_name(1_709_210_096_000), "2024-02-29 12-34-56");
        assert_eq!(date_name(1_798_761_599_000), "2026-12-31 23-59-59");
    }
}
