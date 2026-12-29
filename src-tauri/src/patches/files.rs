//! File operations of a patch: copying, moving and deleting files of the
//! instance folder, and making folders in it.
//!
//! What an operation takes is listed as mods' `remove` lists are
//! (files::rules). Only the instance folder is walked; links in it are never
//! followed, copied, moved or deleted. Files the player keeps (files::keep)
//! are neither deleted, moved nor written over. Every operation can run again
//! and find its work done.
//!
//! An operation is first worked out (`plan`), then done (`run`): the preview
//! only does the first, over a view of the folder in which the changes
//! before it are pretended (`View`).

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
};

use serde::Deserialize;
use tauri::ipc::Channel;

use crate::{
    download::{
        checksum::sha256_file,
        work::{self, Phase},
        DownloadState,
    },
    files::{
        confine::{confined_dir, existing_file, instance_root, prepare_file, relative_segments},
        is_launcher_path,
        keep::INVALID_PATTERN as INVALID_KEEP,
        rules::Rules,
    },
    patches::{
        backup::{note_folder, Track, RESERVED_PATH},
        config::PatchError,
    },
};

const FAILED: &str = "errors.patch.files_failed";
const NOT_FOUND: &str = "errors.patch.files_missing";
const INVALID_PATTERN: &str = "errors.patch.invalid_regex";
/// Files from a folder or a pattern need a folder to go to
const NEEDS_FOLDER: &str = "errors.patch.files_needs_folder";
/// A folder where a file should go, or a file where a folder should
const IN_THE_WAY: &str = "errors.patch.files_in_the_way";
/// Two files of one name, taken out of their folders
const SAME_NAME: &str = "errors.patch.files_same_name";

fn yes() -> bool {
    true
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Step {
    Copy(Transfer),
    Move(Transfer),
    Delete { files: Vec<String> },
    Folder { path: String },
}

#[derive(Clone, Debug, Deserialize)]
pub struct Transfer {
    from: String,
    to: String,
    /// Leaves out the folders the files are in
    #[serde(default)]
    flatten: bool,
    #[serde(default = "yes")]
    overwrite: bool,
    #[serde(default)]
    optional: bool,
}

/// One change to one file or folder, by paths from the instance folder
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    Copy { from: String, to: String },
    Move { from: String, to: String },
    Delete { path: String },
    Folder { path: String },
}

/// What a pretended file holds
#[derive(Clone, Debug)]
pub enum Content {
    Bytes(Vec<u8>),
    /// What the file at this path of the folder holds
    File(PathBuf),
}

impl Content {
    fn read(&self) -> io::Result<Vec<u8>> {
        match self {
            Self::Bytes(bytes) => Ok(bytes.clone()),
            Self::File(path) => fs::read(path),
        }
    }

    pub fn size(&self) -> u64 {
        match self {
            Self::Bytes(bytes) => bytes.len() as u64,
            Self::File(path) => fs::metadata(path).map_or(0, |meta| meta.len()),
        }
    }
}

/// The instance folder as it is, or with changes pretended in it
pub struct View {
    root: PathBuf,
    /// By path in lower case: the path, and what it holds; `None` is gone
    pretended: BTreeMap<String, (String, Option<Content>)>,
    folders: BTreeSet<String>,
}

impl View {
    pub fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            pretended: BTreeMap::new(),
            folders: BTreeSet::new(),
        }
    }

    /// What the file at `path` holds; `None` when there is none
    pub fn content(&self, path: &str) -> Result<Option<Content>, PatchError> {
        let path = joined(path)?;
        if let Some((_, content)) = self.pretended.get(&path.to_ascii_lowercase()) {
            return Ok(content.clone());
        }
        Ok(existing_file(&self.root, &path)?.map(Content::File))
    }

    pub fn read(&self, path: &str) -> Result<Option<Vec<u8>>, PatchError> {
        self.content(path)?
            .map(|content| {
                content
                    .read()
                    .map_err(|_| PatchError::new(FAILED).with("path", path))
            })
            .transpose()
    }

    pub fn pretend(&mut self, path: &str, content: Option<Content>) -> Result<(), PatchError> {
        let path = joined(path)?;
        self.pretended
            .insert(path.to_ascii_lowercase(), (path, content));
        Ok(())
    }

    /// Pretends an action was done
    pub fn pretend_action(&mut self, action: &Action) -> Result<(), PatchError> {
        match action {
            Action::Copy { from, to } => {
                let content = self.content(from)?;
                self.pretend(to, content)
            }
            Action::Move { from, to } => {
                let content = self.content(from)?;
                self.pretend(from, None)?;
                self.pretend(to, content)
            }
            Action::Delete { path } => self.pretend(path, None),
            Action::Folder { path } => {
                self.folders.insert(path.to_ascii_lowercase());
                Ok(())
            }
        }
    }

    /// The files the rules list, in alphabetical order; no links
    fn matching(&self, rules: &Rules) -> Result<Vec<String>, PatchError> {
        let mut found = BTreeSet::new();
        walk(&self.root, "", rules, &mut found)
            .map_err(|_| PatchError::new(FAILED).with("path", "."))?;
        for (path, content) in self.pretended.values() {
            // As it is written on disk
            found.retain(|there: &String| !there.eq_ignore_ascii_case(path));
            if content.is_some() && rules.matches_file(path) {
                found.insert(path.clone());
            }
        }
        Ok(found.into_iter().collect())
    }

    fn is_folder(&self, path: &str) -> bool {
        let inside = format!("{}/", path.to_ascii_lowercase());
        self.folders.contains(&path.to_ascii_lowercase())
            || self
                .pretended
                .iter()
                .any(|(file, (_, content))| content.is_some() && file.starts_with(&inside))
            || fs::canonicalize(self.root.join(path))
                .is_ok_and(|real| real.starts_with(&self.root) && real.is_dir())
    }

    fn same(&self, a: &str, b: &str) -> Result<bool, PatchError> {
        let (Some(a), Some(b)) = (self.content(a)?, self.content(b)?) else {
            return Ok(false);
        };
        if a.size() != b.size() {
            return Ok(false);
        }
        Ok(match (&a, &b) {
            (Content::File(a), Content::File(b)) => {
                a == b || sha256_file(a).is_some_and(|hash| sha256_file(b) == Some(hash))
            }
            _ => a
                .read()
                .ok()
                .is_some_and(|bytes| b.read().ok() == Some(bytes)),
        })
    }
}

fn walk(dir: &Path, prefix: &str, rules: &Rules, found: &mut BTreeSet<String>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        // A name that is not text cannot be listed by a registry
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let relative = format!("{prefix}{name}");
        if is_launcher_path(&relative) {
            continue;
        }
        // Not followed: a link is neither
        let kind = entry.file_type()?;
        if kind.is_dir() {
            if rules.may_hold(&relative) {
                walk(&entry.path(), &format!("{relative}/"), rules, found)?;
            }
        } else if kind.is_file() && rules.matches_file(&relative) {
            found.insert(relative);
        }
    }
    Ok(())
}

/// A registry's path as `a/b/c`, refused when it leaves the instance folder,
/// is the folder itself, or is in one of the launcher's own there
fn joined(path: &str) -> Result<String, PatchError> {
    let segments = relative_segments(path)
        .map_err(|error| PatchError::from(error).with("path", path))?
        .join("/");
    if segments.is_empty() || is_launcher_path(&segments) {
        return Err(PatchError::new(RESERVED_PATH).with("file", path));
    }
    Ok(segments)
}

fn is_pattern(entry: &str) -> bool {
    entry.trim_start().starts_with("regex:")
}

fn is_folder_path(path: &str) -> bool {
    path.trim_end().ends_with(['/', '\\'])
}

fn parse(files: &[String]) -> Result<Rules, PatchError> {
    // Patterns only match, but a path that leaves the folder is a mistake
    for file in files.iter().filter(|file| !is_pattern(file)) {
        if !file.trim().is_empty() {
            joined(file)?;
        }
    }
    Rules::parse(files).map_err(|_| PatchError::new(INVALID_PATTERN))
}

/// What `step` changes in `view`, none of the files `keep` lists
pub fn plan(view: &View, step: &Step, keep: &Rules) -> Result<Vec<Action>, PatchError> {
    match step {
        Step::Copy(transfer) => plan_transfer(view, transfer, keep, false),
        Step::Move(transfer) => plan_transfer(view, transfer, keep, true),
        Step::Delete { files } => Ok(view
            .matching(&parse(files)?)?
            .into_iter()
            .filter(|file| !keep.matches_file(file))
            .map(|path| Action::Delete { path })
            .collect()),
        Step::Folder { path } => {
            let path = joined(path)?;
            if view.is_folder(&path) {
                return Ok(Vec::new());
            }
            if view.content(&path)?.is_some() {
                return Err(PatchError::new(IN_THE_WAY).with("path", path));
            }
            Ok(vec![Action::Folder { path }])
        }
    }
}

fn plan_transfer(
    view: &View,
    transfer: &Transfer,
    keep: &Rules,
    moving: bool,
) -> Result<Vec<Action>, PatchError> {
    let Transfer { from, to, .. } = transfer;
    let to_folder = is_folder_path(to);
    let target = joined(to)?;
    let (pattern, folder) = (is_pattern(from), !is_pattern(from) && is_folder_path(from));
    if (pattern || folder) && !to_folder {
        return Err(PatchError::new(NEEDS_FOLDER).with("path", from));
    }
    let rules = parse(std::slice::from_ref(from))?;
    let named = if pattern {
        String::new()
    } else {
        joined(from)?
    };
    let inside_target = format!("{}/", target.to_ascii_lowercase());
    let target_of = |file: &str| {
        if !to_folder {
            target.clone()
        } else if pattern && !transfer.flatten {
            format!("{target}/{file}")
        } else if folder && !transfer.flatten {
            // The rules match ASCII letters in any case, so lengths agree
            format!("{target}/{}", &file[named.len() + 1..])
        } else {
            format!("{target}/{}", file.rsplit('/').next().unwrap_or(file))
        }
    };

    let files = view.matching(&rules)?;
    if files.is_empty() {
        // Moved before, or a folder or pattern with nothing in it now
        let done = moving && !pattern && {
            if folder {
                view.is_folder(&target)
            } else {
                view.content(&target_of(&named))?.is_some()
            }
        };
        let empty = pattern || (folder && view.is_folder(&named));
        return if done || empty || transfer.optional {
            Ok(Vec::new())
        } else {
            Err(PatchError::new(NOT_FOUND).with("path", from))
        };
    }

    let mut actions = Vec::new();
    let mut targets = BTreeSet::new();
    for file in files {
        // What an earlier run put there, when the target is among the source
        if (pattern || folder) && file.to_ascii_lowercase().starts_with(&inside_target) {
            continue;
        }
        let to = target_of(&file);
        if to.eq_ignore_ascii_case(&file) || (moving && keep.matches_file(&file)) {
            continue;
        }
        if transfer.flatten && !targets.insert(to.to_ascii_lowercase()) {
            return Err(PatchError::new(SAME_NAME).with("path", to));
        }
        if view.is_folder(&to) {
            return Err(PatchError::new(IN_THE_WAY).with("path", to));
        }
        if view.content(&to)?.is_some()
            && (!transfer.overwrite
                || keep.matches_file(&to)
                || (!moving && view.same(&file, &to)?))
        {
            continue;
        }
        actions.push(if moving {
            Action::Move { from: file, to }
        } else {
            Action::Copy { from: file, to }
        });
    }
    Ok(actions)
}

fn act(root: &Path, action: &Action) -> Result<(), PatchError> {
    let place = |path: &str| -> Result<PathBuf, PatchError> {
        let mut segments = relative_segments(path)?;
        let name = segments
            .pop()
            .ok_or_else(|| PatchError::new(FAILED).with("path", path))?;
        Ok(prepare_file(&confined_dir(root, root, &segments)?, &name)?)
    };
    let source = |path: &str| -> Result<PathBuf, PatchError> {
        existing_file(root, path)?.ok_or_else(|| PatchError::new(NOT_FOUND).with("path", path))
    };
    let failed = |path: &str| PatchError::new(FAILED).with("path", path);
    match action {
        Action::Copy { from, to } => {
            work::file(to);
            let (source, target) = (source(from)?, place(to)?);
            let mut tmp = target.as_os_str().to_owned();
            tmp.push(".patch-tmp");
            let tmp = PathBuf::from(tmp);
            // Beside it first: never half a file
            fs::copy(source, &tmp)
                .and_then(|copied| {
                    work::add(copied);
                    fs::rename(&tmp, target)
                })
                .map_err(|_| {
                    let _ = fs::remove_file(&tmp);
                    failed(to)
                })
        }
        Action::Move { from, to } => {
            let (source, target) = (source(from)?, place(to)?);
            fs::rename(source, target).map_err(|_| failed(from))
        }
        Action::Delete { path } => fs::remove_file(source(path)?).map_err(|_| failed(path)),
        Action::Folder { path } => {
            confined_dir(root, root, &relative_segments(path)?)?;
            Ok(())
        }
    }
}

/// Removes the empty folders under those the rules list whole. Returns
/// whether `dir` is empty now.
fn remove_empty(dir: &Path, prefix: &str, rules: &Rules) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let mut empty = true;
    for entry in entries.flatten() {
        let relative = entry
            .file_name()
            .to_str()
            .map(|name| format!("{prefix}{name}"));
        let gone = relative.is_some_and(|relative| {
            entry.file_type().is_ok_and(|kind| kind.is_dir())
                && !is_launcher_path(&relative)
                && rules.may_hold(&relative)
                && remove_empty(&entry.path(), &format!("{relative}/"), rules)
                && rules.covers_folder(&relative)
                && fs::remove_dir(entry.path()).is_ok()
        });
        empty &= gone;
    }
    empty
}

/// How many bytes the actions go through: every changed file is hashed
/// before and after (see `Track::changing`), and a copied one is copied
fn work_of(root: &Path, actions: &[Action]) -> u64 {
    let size = |path: &str| fs::metadata(root.join(path)).map_or(0, |meta| meta.len());
    actions
        .iter()
        .map(|action| match action {
            // Copied, or hashed where it was, then hashed where it is
            Action::Copy { from, to } | Action::Move { from, to } => size(from) * 2 + size(to),
            Action::Delete { path } => size(path),
            Action::Folder { .. } => 0,
        })
        .sum()
}

/// Does the steps in order. Returns how many files and folders changed.
pub fn run(
    root: &Path,
    steps: &[Step],
    keep: &[String],
    track: &mut Track,
) -> Result<usize, PatchError> {
    let keep = Rules::parse(keep).map_err(|_| PatchError::new(INVALID_KEEP))?;
    let mut count = 0;
    for (index, step) in steps.iter().enumerate() {
        let actions = plan(&View::new(root), step, &keep)?;
        work::part(index, steps.len());
        work::begin(Phase::Patching, work_of(root, &actions));
        let mut paths = Vec::new();
        for action in &actions {
            match action {
                Action::Copy { to, .. } => paths.push(to.clone()),
                Action::Move { from, to } => paths.extend([from.clone(), to.clone()]),
                Action::Delete { path } => paths.push(path.clone()),
                Action::Folder { path } => note_folder(track, path)?,
            }
        }
        let all = || actions.iter().try_for_each(|action| act(root, action));
        if paths.is_empty() {
            all()?;
        } else {
            track.changing(&paths, all)?;
        }
        count += actions.len();
        // A folder taken whole goes too, once nothing is left in it
        let taken = match step {
            Step::Delete { files } => files.clone(),
            Step::Move(transfer) => vec![transfer.from.clone()],
            _ => Vec::new(),
        };
        let folders: Vec<String> = taken
            .into_iter()
            .filter(|entry| !is_pattern(entry) && is_folder_path(entry))
            .collect();
        if !folders.is_empty() {
            remove_empty(root, "", &parse(&folders)?);
        }
    }
    Ok(count)
}

/// Does a files task's steps in the instance folder `dir`, leaving the files
/// `keep` lists alone. Resolves with how many files and folders changed.
#[tauri::command]
pub async fn patch_files(
    app: tauri::AppHandle,
    dir: String,
    steps: Vec<Step>,
    keep: Vec<String>,
    patch: Option<String>,
    channel: Channel<DownloadState>,
) -> Result<usize, PatchError> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    tauri::async_runtime::spawn_blocking(move || {
        let root = instance_root(&dir)?;
        let mut track = Track::open(&root, patch.as_deref());
        work::reported(channel, || run(&root, &steps, &keep, &mut track))
    })
    .await
    .map_err(|_| PatchError::new("errors.patch.failed"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn instance(name: &str, files: &[&str]) -> PathBuf {
        let root = instance_root(scratch(name).to_str().unwrap()).unwrap();
        for file in files {
            let path = root.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, file).unwrap();
        }
        root
    }

    fn steps(json: &str) -> Vec<Step> {
        serde_json::from_str(json).unwrap()
    }

    fn done(root: &Path, json: &str, keep: &[&str]) -> Result<usize, PatchError> {
        let keep: Vec<String> = keep.iter().map(|line| line.to_string()).collect();
        run(root, &steps(json), &keep, &mut Track::none())
    }

    #[test]
    fn tells_how_far_it_is() {
        let root = instance("files-progress", &["a.txt", "b.txt"]);
        let steps = steps(
            r#"[{"op":"copy","from":"a.txt","to":"c.txt"},
                {"op":"delete","files":["b.txt"]}]"#,
        );
        let mut track = Track::open(&root, Some("p"));
        let (changed, sent) = work::tests::reports(|| run(&root, &steps, &[], &mut track).unwrap());
        assert_eq!(changed, 2);
        // The second step is the second half of the work
        let begun: Vec<_> = sent
            .iter()
            .map(|(_, _, done, total)| (*done, *total))
            .collect();
        assert_eq!(begun, [(0, 20), (5, 10), (10, 10)]);
        fs::remove_dir_all(root).unwrap();
    }

    fn listed(root: &Path) -> Vec<String> {
        let mut found = BTreeSet::new();
        walk(
            root,
            "",
            &Rules::parse(&["regex:.".into()]).unwrap(),
            &mut found,
        )
        .unwrap();
        found.into_iter().collect()
    }

    #[test]
    fn copies_moves_deletes_and_makes_folders_once() {
        let root = instance(
            "files-ops",
            &[
                "a.dll",
                "Mods/x/one.txt",
                "Mods/two.txt",
                "logs/1.log",
                "logs/1.txt",
                "intro.mp4",
            ],
        );
        let all = r#"[
            {"op": "copy", "from": "A.dll", "to": "backup/"},
            {"op": "copy", "from": "a.dll", "to": "b.dll"},
            {"op": "move", "from": "mods/", "to": "Plugins/"},
            {"op": "move", "from": "regex:[.]log$", "to": "old/"},
            {"op": "delete", "files": ["intro.mp4", "Movies/"]},
            {"op": "folder", "path": "saves/slots/"}
        ]"#;
        assert_eq!(done(&root, all, &[]), Ok(7));
        let after = [
            "Plugins/two.txt",
            "Plugins/x/one.txt",
            "a.dll",
            "b.dll",
            "backup/a.dll",
            "logs/1.txt",
            "old/logs/1.log",
        ];
        assert_eq!(listed(&root), after);
        assert!(root.join("saves/slots").is_dir());
        // The folder moved whole is gone, with the empty ones in it
        assert!(!root.join("Mods").exists());
        assert_eq!(done(&root, all, &[]), Ok(0));
        assert_eq!(listed(&root), after);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn flattens_folders_and_patterns() {
        let root = instance(
            "files-flatten",
            &["tmp/eu/a.bin", "tmp/us/v2/b.bin", "tmp/us/b.txt"],
        );
        let json = r#"[
            {"op": "copy", "from": "regex:^tmp/.*[.]bin$", "to": "bios/", "flatten": true},
            {"op": "move", "from": "tmp/", "to": "all/", "flatten": true}
        ]"#;
        assert_eq!(done(&root, json, &[]), Ok(5));
        let after = [
            "all/a.bin",
            "all/b.bin",
            "all/b.txt",
            "bios/a.bin",
            "bios/b.bin",
        ];
        assert_eq!(listed(&root), after);
        assert!(!root.join("tmp").exists());
        assert_eq!(done(&root, json, &[]), Ok(0));
        assert_eq!(listed(&root), after);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_to_flatten_two_files_of_one_name() {
        let files = ["tmp/eu/A.bin", "tmp/us/a.bin"];
        let root = instance("files-flatten-same", &files);
        let json = r#"[{"op": "move", "from": "tmp/", "to": "bios/", "flatten": true}]"#;
        assert_eq!(done(&root, json, &[]).unwrap_err().key, SAME_NAME);
        assert_eq!(listed(&root), files);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn leaves_what_the_player_keeps() {
        let root = instance(
            "files-keep",
            &[
                "cfg/user.cfg",
                "cfg/game.cfg",
                "new/user.cfg",
                "new/game.cfg",
            ],
        );
        let keep = ["cfg/user.cfg"];
        done(
            &root,
            r#"[{"op": "copy", "from": "new/", "to": "cfg/"}]"#,
            &keep,
        )
        .unwrap();
        let text = |file: &str| fs::read_to_string(root.join(file)).unwrap();
        assert_eq!(text("cfg/user.cfg"), "cfg/user.cfg");
        assert_eq!(text("cfg/game.cfg"), "new/game.cfg");
        done(
            &root,
            r#"[{"op": "move", "from": "cfg/", "to": "gone/"}]"#,
            &keep,
        )
        .unwrap();
        done(
            &root,
            r#"[{"op": "delete", "files": ["cfg/", "new/"]}]"#,
            &keep,
        )
        .unwrap();
        assert_eq!(listed(&root), ["cfg/user.cfg", "gone/game.cfg"]);
        // Nor what is there, when asked
        done(
            &root,
            r#"[{"op": "copy", "from": "cfg/user.cfg", "to": "gone/game.cfg", "overwrite": false}]"#,
            &[],
        )
        .unwrap();
        assert_eq!(text("gone/game.cfg"), "new/game.cfg");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_what_it_cannot_do() {
        let root = instance(
            "files-refuse",
            &["a.txt", "dir/b.txt", ".launcher-kept/c.txt"],
        );
        for (json, key) in [
            (
                r#"{"op": "copy", "from": "none.txt", "to": "x"}"#,
                NOT_FOUND,
            ),
            (r#"{"op": "move", "from": "none/", "to": "x/"}"#, NOT_FOUND),
            (r#"{"op": "copy", "from": "dir/", "to": "x"}"#, NEEDS_FOLDER),
            (
                r#"{"op": "copy", "from": "a.txt", "to": "dir"}"#,
                IN_THE_WAY,
            ),
            (r#"{"op": "folder", "path": "a.txt"}"#, IN_THE_WAY),
            (r#"{"op": "delete", "files": ["regex:("]}"#, INVALID_PATTERN),
            (
                r#"{"op": "copy", "from": "a.txt", "to": ".Launcher-Backup/x"}"#,
                RESERVED_PATH,
            ),
            (
                r#"{"op": "delete", "files": [".launcher-kept/"]}"#,
                RESERVED_PATH,
            ),
        ] {
            assert_eq!(
                done(&root, &format!("[{json}]"), &[]).unwrap_err().key,
                key,
                "{json}"
            );
        }
        for json in [
            r#"{"op": "copy", "from": "a.txt", "to": "../x"}"#,
            r#"{"op": "move", "from": "../a.txt", "to": "x"}"#,
            r#"{"op": "folder", "path": "C:\\x"}"#,
        ] {
            assert!(done(&root, &format!("[{json}]"), &[]).is_err(), "{json}");
        }
        let optional = r#"[{"op": "copy", "from": "none.txt", "to": "x", "optional": true}]"#;
        assert_eq!(done(&root, optional, &[]), Ok(0));
        // Everything, except what the launcher put aside
        assert_eq!(
            done(&root, r#"[{"op": "delete", "files": ["regex:.*"]}]"#, &[]),
            Ok(2)
        );
        assert!(root.join(".launcher-kept/c.txt").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_folder_copied_into_itself_stays_finite() {
        let root = instance("files-nested", &["a/1.txt"]);
        let json = r#"[{"op": "copy", "from": "a/", "to": "a/copy/"}]"#;
        assert_eq!(done(&root, json, &[]), Ok(1));
        assert_eq!(done(&root, json, &[]), Ok(0));
        assert_eq!(listed(&root), ["a/1.txt", "a/copy/1.txt"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn never_goes_through_a_junction() {
        let dir = scratch("files-junction");
        fs::create_dir_all(dir.join("outside")).unwrap();
        fs::write(dir.join("outside/keep.txt"), "keep").unwrap();
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        fs::write(root.join("a.txt"), "a").unwrap();
        crate::files::confine::tests::junction(&root.join("out"), &dir.join("outside"));
        assert_eq!(
            done(
                &root,
                r#"[{"op": "delete", "files": ["regex:.*", "out/"]}]"#,
                &[]
            ),
            Ok(1)
        );
        fs::write(root.join("a.txt"), "a").unwrap();
        assert!(done(
            &root,
            r#"[{"op": "move", "from": "a.txt", "to": "out/a.txt"}]"#,
            &[]
        )
        .is_err());
        assert!(done(&root, r#"[{"op": "folder", "path": "out/new"}]"#, &[]).is_err());
        assert_eq!(fs::read_dir(dir.join("outside")).unwrap().count(), 1);
        fs::remove_dir(root.join("out")).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn never_goes_through_a_link() {
        let dir = scratch("files-link");
        fs::create_dir_all(dir.join("outside")).unwrap();
        fs::write(dir.join("outside/keep.txt"), "keep").unwrap();
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        fs::write(root.join("a.txt"), "a").unwrap();
        std::os::unix::fs::symlink(dir.join("outside"), root.join("out")).unwrap();
        assert_eq!(
            done(
                &root,
                r#"[{"op": "delete", "files": ["regex:.*", "out/"]}]"#,
                &[]
            ),
            Ok(1)
        );
        fs::write(root.join("a.txt"), "a").unwrap();
        assert!(done(
            &root,
            r#"[{"op": "move", "from": "a.txt", "to": "out/a.txt"}]"#,
            &[]
        )
        .is_err());
        assert!(done(&root, r#"[{"op": "folder", "path": "out/new"}]"#, &[]).is_err());
        assert_eq!(fs::read_dir(dir.join("outside")).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
