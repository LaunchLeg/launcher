//! What patches would change, without changing anything: the tasks are worked
//! out in order over a view of the instance folder (files::View), each
//! finding what the ones before it would have done.
//!
//! Two things are only told, not carried on to the tasks after them: the
//! result of a binary difference and that of an assembly, which are too
//! large to make for a look. Scripts are not here: what they do can't be
//! known (the page shows their text).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{
    files::{
        confine::{existing_file, instance_root},
        keep::INVALID_PATTERN as INVALID_KEEP,
        rules::Rules as FileRules,
    },
    patches::{
        assembly,
        backup::Track,
        config::{created, edit_bytes, refuse_own, ConfigFormat, Edits, PatchError},
        delta::{self, Delta},
        files::{plan, Action, Content, Step, View},
        metadata,
        replacements::{Format, Replacement, Rules},
        Changes, FILE_MISSING,
    },
};

/// Differences and files listed per task; the counts are of all of them
const MAX_LISTED: usize = 100;
/// Characters shown of one side of a difference
const MAX_TEXT: usize = 400;
/// Lines compared at once when what changed is spread over a file
const MAX_LINES: usize = 2000;

/// A patch task as the page sends it
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Task {
    Strings {
        file: String,
        format: Format,
        replacements: Vec<Replacement>,
        #[serde(default)]
        optional: bool,
    },
    Config {
        file: String,
        format: ConfigFormat,
        edits: Edits,
        #[serde(default)]
        optional: bool,
        #[serde(default)]
        create: bool,
    },
    Delta {
        /// The patch's id, to know a diff it applied before
        patch: String,
        task: Delta,
    },
    Files {
        steps: Vec<Step>,
        keep: Vec<String>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Create,
    Change,
    Copy,
    Move,
    Delete,
    Folder,
}

/// A file or folder a task would change
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FileChange {
    kind: Kind,
    path: String,
    /// Where it goes, for a copy or a move
    to: Option<String>,
    /// Its size now and after, when known
    before: Option<u64>,
    after: Option<u64>,
}

/// Text a task would change: a string of a game file, or lines of a text file
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Difference {
    before: String,
    after: String,
    /// The first line, in a text file, counted from 1
    line: Option<usize>,
}

/// What one task would do
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    files: Vec<FileChange>,
    /// All of them, `files` lists the first
    file_count: usize,
    differences: Vec<Difference>,
    /// The values, strings or matches changed
    count: usize,
    /// Its file isn't there, and may be
    skipped: bool,
    /// Why it would fail
    error: Option<PatchError>,
}

fn short(text: &str) -> String {
    match text.char_indices().nth(MAX_TEXT) {
        Some((end, _)) => format!("{}...", &text[..end]),
        None => text.to_string(),
    }
}

fn differences(changes: &Changes) -> Vec<Difference> {
    changes
        .iter()
        .take(MAX_LISTED)
        .map(|(before, after)| Difference {
            before: short(before),
            after: short(after),
            line: None,
        })
        .collect()
}

/// The runs of lines that differ between two texts
fn line_differences(before: &str, after: &str) -> Vec<Difference> {
    let (a, b): (Vec<&str>, Vec<&str>) = (before.lines().collect(), after.lines().collect());
    let start = a.iter().zip(&b).take_while(|(a, b)| a == b).count();
    let end = a[start..]
        .iter()
        .rev()
        .zip(b[start..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let (a, b) = (&a[start..a.len() - end], &b[start..b.len() - end]);
    let mut found = Vec::new();
    let mut add = |line: usize, a: &[&str], b: &[&str]| {
        if (!a.is_empty() || !b.is_empty()) && found.len() < MAX_LISTED {
            found.push(Difference {
                before: short(&a.join("\n")),
                after: short(&b.join("\n")),
                line: Some(start + line + 1),
            });
        }
    };
    if a.len() > MAX_LINES || b.len() > MAX_LINES {
        add(0, a, b);
        return found;
    }
    // How many lines are the same in the best match of a[i..] and b[j..]
    let width = b.len() + 1;
    let mut common = vec![0u16; (a.len() + 1) * width];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            common[i * width + j] = if a[i] == b[j] {
                common[(i + 1) * width + j + 1] + 1
            } else {
                common[(i + 1) * width + j].max(common[i * width + j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    let (mut from_a, mut from_b) = (0, 0);
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            add(from_a, &a[from_a..i], &b[from_b..j]);
            (i, j) = (i + 1, j + 1);
            (from_a, from_b) = (i, j);
        } else if common[(i + 1) * width + j] >= common[i * width + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    add(from_a, &a[from_a..], &b[from_b..]);
    found
}

fn changed(path: &str, kind: Kind, before: Option<u64>, after: Option<u64>) -> Vec<FileChange> {
    vec![FileChange {
        kind,
        path: path.replace('\\', "/"),
        to: None,
        before,
        after,
    }]
}

/// Nothing to do, or the error when the file has to be there
fn absent(optional: bool, file: &str) -> Result<Preview, PatchError> {
    if optional {
        Ok(Preview {
            skipped: true,
            ..Preview::default()
        })
    } else {
        Err(PatchError::new(FILE_MISSING).with("file", file))
    }
}

fn preview_task(root: &Path, view: &mut View, task: &Task) -> Result<Preview, PatchError> {
    match task {
        Task::Strings {
            file,
            format,
            replacements,
            optional,
        } => {
            refuse_own(file)?;
            let rules = Rules::compile(replacements)?;
            let Some(content) = view.content(file)? else {
                return absent(*optional, file);
            };
            let before = content.size();
            let (changes, after) = match format {
                Format::Metadata => {
                    let bytes = view.read(file)?.unwrap_or_default();
                    let (changes, updated) = metadata::rewrite(&bytes, &rules)?;
                    let after = updated.len() as u64;
                    if !changes.is_empty() {
                        view.pretend(file, Some(Content::Bytes(updated)))?;
                    }
                    (changes, Some(after))
                }
                Format::Assembly => {
                    // One an earlier task made up is only there as bytes
                    let path = match content {
                        Content::File(path) => path,
                        Content::Bytes(_) => match existing_file(root, file)? {
                            Some(path) => path,
                            None => return absent(*optional, file),
                        },
                    };
                    (assembly::changes(&path, &rules)?, None)
                }
            };
            if changes.is_empty() {
                return Ok(Preview::default());
            }
            Ok(Preview {
                files: changed(file, Kind::Change, Some(before), after),
                file_count: 1,
                differences: differences(&changes),
                count: changes.len(),
                ..Preview::default()
            })
        }
        Task::Config {
            file,
            format,
            edits,
            optional,
            create,
        } => {
            refuse_own(file)?;
            let at = |error: PatchError| error.with("file", file);
            let (kind, before, updated) = match view.read(file)? {
                Some(bytes) => {
                    let before = String::from_utf8_lossy(&bytes).into_owned();
                    let updated = edit_bytes(bytes, *format, edits).map_err(at)?;
                    (Kind::Change, before, updated)
                }
                None if *create => {
                    let updated = created(*format, edits).map_err(at)?;
                    (Kind::Create, String::new(), updated)
                }
                None => return absent(*optional, file),
            };
            let Some((updated, count)) = updated else {
                return Ok(Preview::default());
            };
            let preview = Preview {
                files: changed(
                    file,
                    kind,
                    (kind == Kind::Change).then_some(before.len() as u64),
                    Some(updated.len() as u64),
                ),
                file_count: 1,
                differences: line_differences(&before, &updated),
                count,
                ..Preview::default()
            };
            view.pretend(file, Some(Content::Bytes(updated.into_bytes())))?;
            Ok(preview)
        }
        Task::Delta { patch, task } => {
            let track = Track::open(root, Some(patch));
            let at = |error: PatchError| error.with("file", &task.file);
            match delta::plan(root, task, &track).map_err(at)? {
                delta::Plan::Skip => absent(true, &task.file),
                delta::Plan::Done => Ok(Preview::default()),
                delta::Plan::Apply { path, diff, .. } => {
                    let failed = |_| PatchError::new(delta::DIFF_INVALID).with("file", &task.file);
                    let header =
                        delta::read_header(&mut std::fs::File::open(diff).map_err(failed)?)
                            .map_err(at)?;
                    let before = std::fs::metadata(path).map_err(failed)?.len();
                    Ok(Preview {
                        files: changed(&task.file, Kind::Change, Some(before), Some(header.size)),
                        file_count: 1,
                        ..Preview::default()
                    })
                }
            }
        }
        Task::Files { steps, keep } => {
            let keep = FileRules::parse(keep).map_err(|_| PatchError::new(INVALID_KEEP))?;
            let mut preview = Preview::default();
            for step in steps {
                for action in plan(view, step, &keep)? {
                    if preview.files.len() < MAX_LISTED {
                        preview.files.push(file_change(view, &action)?);
                    }
                    preview.file_count += 1;
                    view.pretend_action(&action)?;
                }
            }
            Ok(preview)
        }
    }
}

fn file_change(view: &View, action: &Action) -> Result<FileChange, PatchError> {
    let (kind, path, to) = match action {
        Action::Copy { from, to } => (Kind::Copy, from, Some(to.clone())),
        Action::Move { from, to } => (Kind::Move, from, Some(to.clone())),
        Action::Delete { path } => (Kind::Delete, path, None),
        Action::Folder { path } => (Kind::Folder, path, None),
    };
    let before = match kind {
        Kind::Folder => None,
        _ => view.content(path)?.map(|content| content.size()),
    };
    Ok(FileChange {
        kind,
        path: path.clone(),
        to,
        before,
        after: None,
    })
}

/// What the tasks would do in the instance folder `root`, one result each. A
/// patch stops at a task that fails; here the rest is worked out all the same.
pub fn preview(root: &Path, tasks: &[Task]) -> Vec<Preview> {
    let mut view = View::new(root);
    tasks
        .iter()
        .map(|task| {
            preview_task(root, &mut view, task).unwrap_or_else(|error| Preview {
                error: Some(error),
                ..Preview::default()
            })
        })
        .collect()
}

/// See `preview`. Nothing is written, so a seeding torrent goes on.
#[tauri::command]
pub async fn preview_patch(dir: String, tasks: Vec<Task>) -> Result<Vec<Preview>, PatchError> {
    const FAILED: &str = "errors.preview_patch.failed";
    tauri::async_runtime::spawn_blocking(move || {
        // Not made when it isn't there
        if !Path::new(&dir).is_dir() {
            return Err(PatchError::new(FAILED));
        }
        Ok(preview(&instance_root(&dir)?, &tasks))
    })
    .await
    .map_err(|_| PatchError::new(FAILED))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use std::fs;

    fn previewed(root: &Path, json: &str) -> Vec<Preview> {
        preview(root, &serde_json::from_str::<Vec<Task>>(json).unwrap())
    }

    fn line(line: usize, before: &str, after: &str) -> Difference {
        Difference {
            before: before.into(),
            after: after.into(),
            line: Some(line),
        }
    }

    #[test]
    fn finds_the_lines_that_differ() {
        assert_eq!(line_differences("a\nb\n", "a\nb\n"), []);
        assert_eq!(
            line_differences("a\nb\nc\nd\ne\nf", "a\nB\nc\nd\nnew\ne"),
            [line(2, "b", "B"), line(5, "", "new"), line(6, "f", "")]
        );
        assert_eq!(line_differences("", "x\ny"), [line(1, "", "x\ny")]);
        let long = |of: &str| vec![of; 3000].join("\n");
        assert_eq!(line_differences(&long("a"), &long("b")).len(), 1);
    }

    #[test]
    fn follows_one_task_with_the_next_and_writes_nothing() {
        let root = instance_root(scratch("preview").to_str().unwrap()).unwrap();
        fs::write(root.join("game.ini"), "[Net]\nHost=a\nPort=1\n").unwrap();
        fs::write(root.join("old.dll"), "old").unwrap();
        let found = previewed(
            &root,
            r#"[
                {"kind": "config", "file": "game.ini", "format": "ini",
                 "edits": {"set": [{"path": ["Net", "Host"], "value": "\"b\""}]}},
                {"kind": "config", "file": "game.ini", "format": "text",
                 "edits": {"replacements": [{"from": "Host=b", "to": "Host=c"}]}},
                {"kind": "files", "keep": ["old.dll"], "steps": [
                    {"op": "copy", "from": "game.ini", "to": "copy/"},
                    {"op": "delete", "files": ["old.dll", "copy/"]}]},
                {"kind": "config", "file": "copy/game.ini", "format": "ini", "optional": true,
                 "edits": {"remove": [["Net"]]}},
                {"kind": "config", "file": "game.ini", "format": "ini",
                 "edits": {"set": [{"path": ["Net", "Port"], "value": "1"}]}},
                {"kind": "strings", "file": "none.dat", "format": "metadata", "replacements": []}
            ]"#,
        );
        assert_eq!(found[0].differences, [line(2, "Host=a", "Host=b")]);
        assert_eq!(found[1].differences, [line(2, "Host=b", "Host=c")]);
        assert_eq!((found[0].file_count, found[0].count), (1, 1));
        let kinds: Vec<_> = found[2]
            .files
            .iter()
            .map(|file| (file.kind, file.path.as_str(), file.before))
            .collect();
        assert_eq!(
            kinds,
            [
                (Kind::Copy, "game.ini", Some(20)),
                (Kind::Delete, "copy/game.ini", Some(20))
            ]
        );
        assert!(found[3].skipped);
        // Holds already what it asks for
        assert_eq!(found[4], Preview::default());
        assert_eq!(found[5].error.as_ref().unwrap().key, FILE_MISSING);
        assert_eq!(
            fs::read_to_string(root.join("game.ini")).unwrap(),
            "[Net]\nHost=a\nPort=1\n"
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn tells_what_a_binary_difference_makes() {
        let root = instance_root(scratch("preview-delta").to_str().unwrap()).unwrap();
        fs::write(root.join("game.bin"), "Hello, old world").unwrap();
        fs::write(root.join("d"), crate::patches::delta::tests::sample()).unwrap();
        let found = previewed(
            &root,
            r#"[{"kind": "delta", "patch": "p", "task": {"file": "game.bin", "diff": "d"}},
                {"kind": "delta", "patch": "p", "task": {"file": "game.bin", "diff": "e"}}]"#,
        );
        assert_eq!(found[0].files[0].before, Some(16));
        assert_eq!(found[0].files[0].after, Some(17));
        assert_eq!(
            found[1].error.as_ref().unwrap().key,
            crate::patches::delta::DIFF_MISSING
        );
        assert_eq!(
            fs::read(root.join("game.bin")).unwrap(),
            b"Hello, old world"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
