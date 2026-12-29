//! Patches for configuration files: plain text, JSON, YAML, Valve's
//! KeyValues (`.vdf`, `.acf`), INI and XML.
//!
//! Text gets find-and-replace over the whole file. The structured formats get
//! `set` (a value at a path, adding the keys on the way), `remove` (a key or a
//! list item) and `replacements` (over every string value, keys left out);
//! XML also `add` (an element, unless it is there: see xml).
//!
//! Files are edited in place: only the values that change are rewritten, so
//! comments, key order, quoting and indentation stay as they were. After each
//! edit the file is read again and has to hold exactly what was asked for,
//! with everything else unchanged; if it doesn't, nothing is written.

pub mod ini;
pub mod json;
pub mod keyvalues;
pub mod text;
pub mod tree;
pub mod xml;
pub mod yaml;

use std::{fs, path::Path};

use serde::Deserialize;

use super::backup::{relative, Track};
use super::replacements::{Replacement, Rules, INVALID_REGEX};
use super::FILE_MISSING;
use crate::files::confine::{
    confined_dir, existing_file, instance_root, prepare_file, relative_segments,
};
use tree::{apply_splices, nest, show_path, walk, Kind, Node, Parent, Segment, Splice, Val, Walk};

pub const NOT_TEXT: &str = "errors.patch.not_text";
pub const TOO_LARGE: &str = "errors.patch.too_large";
pub const PARSE_FAILED: &str = "errors.patch.parse_failed";
pub const PATH_BLOCKED: &str = "errors.patch.path_blocked";
pub const UNSUPPORTED_YAML: &str = "errors.patch.unsupported_yaml";
pub const UNSUPPORTED_VALUE: &str = "errors.patch.unsupported_value";
pub const EDIT_FAILED: &str = "errors.patch.edit_failed";
const FAILED: &str = "errors.patch.failed";
const REPLACE_FAILED: &str = "errors.patch.replace_file_failed";
pub const CREATE_FAILED: &str = "errors.patch.create_failed";

/// The largest file these patches open
const MAX_SIZE: u64 = 16 << 20;

/// A message key and what it fills in, as the frontend reads it
pub type PatchError = crate::error::CommandError;

/// What a patch error says about where in the file it is
impl PatchError {
    /// The error for a path, shown the way registries write it
    pub fn at(key: &str, path: &[Segment]) -> Self {
        Self::new(key).with("path", show_path(path))
    }

    /// The error names `path`, when it names none yet
    pub fn on(mut self, path: &[Segment]) -> Self {
        self.params
            .entry("path".into())
            .or_insert_with(|| show_path(path));
        self
    }

    /// The 1-based line `pos` is on
    pub fn at_line(key: &str, text: &str, pos: usize) -> Self {
        let pos = pos.min(text.len());
        let line = text.as_bytes()[..pos]
            .iter()
            .filter(|&&b| b == b'\n')
            .count()
            + 1;
        Self::new(key).with("line", line)
    }
}

/// What kind of file a config patch edits
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConfigFormat {
    Text,
    Json,
    /// `.yaml` and `.yml`
    Yaml,
    /// Valve's KeyValues: `.vdf`, `.acf`
    Keyvalues,
    /// `key=value` lines under `[section]` headers
    Ini,
    Xml,
}

/// A value to put at a path. `value` is JSON text, so objects keep the order
/// the registry lists their keys in.
#[derive(Clone, Debug, Deserialize)]
pub struct SetEdit {
    pub path: Vec<Segment>,
    pub value: String,
}

/// What a config patch changes, applied in this order
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Edits {
    pub replacements: Vec<Replacement>,
    pub set: Vec<SetEdit>,
    /// XML only
    pub add: Vec<SetEdit>,
    pub remove: Vec<Vec<Segment>>,
}

/// Edits `file`, a path in the instance folder `dir`. Resolves with the
/// number of changes made, `0` when the file already held what was asked
/// (it is then left untouched), or `None` when the file isn't there and the
/// patch is `optional`. With `create`, a missing file is made, with the
/// folders on the way, when the edits put something in it (see
/// create_path). `patch` is the patch's id, to keep the file for undoing it
/// (patches::backup).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn patch_config(
    app: tauri::AppHandle,
    dir: String,
    file: String,
    format: ConfigFormat,
    edits: Edits,
    optional: Option<bool>,
    create: Option<bool>,
    patch: Option<String>,
) -> Result<Option<usize>, PatchError> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    tauri::async_runtime::spawn_blocking(move || {
        let root = instance_root(&dir)?;
        refuse_own(&file)?;
        let mut track = Track::open(&root, patch.as_deref());
        let Some(path) = existing_file(&root, &file)? else {
            return if create.unwrap_or(false) {
                create_path(&root, &file, format, &edits, &mut track)
                    .map(Some)
                    .map_err(|error| error.with("file", &file))
            } else if optional.unwrap_or(false) {
                Ok(None)
            } else {
                Err(PatchError::new(FILE_MISSING).with("file", &file))
            };
        };
        patch_path(&root, &path, format, &edits, &mut track)
            .map(Some)
            .map_err(|error| error.with("file", &file))
    })
    .await
    .map_err(|_| PatchError::new(FAILED))?
}

/// What a new file of `format` holds before any edit
fn empty_file(format: ConfigFormat) -> &'static str {
    match format {
        ConfigFormat::Json => "{}\n",
        _ => "",
    }
}

/// Makes `file` (relative to `root`, the canonical instance folder) with the
/// edits applied to an empty file of its format. Folders on the way are made
/// inside `root` only (see files::confine). Edits that leave the file empty
/// make nothing: `0`.
pub fn create_path(
    root: &Path,
    file: &str,
    format: ConfigFormat,
    edits: &Edits,
    track: &mut Track,
) -> Result<usize, PatchError> {
    let Some((updated, count)) = created(format, edits)? else {
        return Ok(0);
    };
    let mut segments = relative_segments(file)?;
    let name = segments.join("/");
    let last = segments.pop().ok_or_else(|| PatchError::new(FAILED))?;
    track.changing(&[name], || {
        let folder = confined_dir(root, root, &segments)?;
        let path = prepare_file(&folder, &last)?;
        fs::write(&path, updated).map_err(|_| PatchError::new(CREATE_FAILED))
    })?;
    Ok(count)
}

/// What a file the edits make holds, and the number of changes; `None` when
/// they leave it empty
pub fn created(format: ConfigFormat, edits: &Edits) -> Result<Option<(String, usize)>, PatchError> {
    let empty = empty_file(format);
    let (updated, count) = edit(format, empty, edits)?;
    Ok((updated != empty).then_some((updated, count)))
}

/// Refuses a path in one of the launcher's own folders of the instance
pub fn refuse_own(file: &str) -> Result<(), PatchError> {
    if crate::files::is_launcher_path(file) {
        return Err(PatchError::new(super::backup::RESERVED_PATH).with("file", file));
    }
    Ok(())
}

/// Reads the values at `paths` in `file`, a path in the instance folder
/// `dir`: `None` for a path the file lacks, and for all of them when the file
/// isn't there. Nothing is written. What the settings UI shows a file holds.
#[tauri::command]
pub async fn read_config(
    dir: String,
    file: String,
    format: ConfigFormat,
    paths: Vec<Vec<Segment>>,
) -> Result<Vec<Option<serde_json::Value>>, PatchError> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = instance_root(&dir)?;
        let Some(path) = existing_file(&root, &file)? else {
            return Ok(vec![None; paths.len()]);
        };
        read_path(&path, format, &paths).map_err(|error| error.with("file", &file))
    })
    .await
    .map_err(|_| PatchError::new(FAILED))?
}

/// The values at `paths` in the file at `path`
pub fn read_path(
    path: &Path,
    format: ConfigFormat,
    paths: &[Vec<Segment>],
) -> Result<Vec<Option<serde_json::Value>>, PatchError> {
    let meta = fs::metadata(path).map_err(|_| PatchError::new(FAILED))?;
    if meta.len() > MAX_SIZE {
        return Err(PatchError::new(TOO_LARGE));
    }
    let bytes = fs::read(path).map_err(|_| PatchError::new(FAILED))?;
    let content = String::from_utf8(bytes).map_err(|_| PatchError::new(NOT_TEXT))?;
    let body = content.strip_prefix('\u{feff}').unwrap_or(&content);
    read_values(format, body, paths)
}

/// The values at `paths` in `text`
pub fn read_values(
    format: ConfigFormat,
    text: &str,
    paths: &[Vec<Segment>],
) -> Result<Vec<Option<serde_json::Value>>, PatchError> {
    let (root, same_key) = match format {
        ConfigFormat::Text => return Err(PatchError::new(FAILED)),
        ConfigFormat::Xml => return xml::read(text, paths),
        ConfigFormat::Json => (json::Json.parse(text)?, json::Json.same_key()),
        ConfigFormat::Yaml => (yaml::Yaml.parse(text)?, yaml::Yaml.same_key()),
        ConfigFormat::Keyvalues => (
            keyvalues::KeyValues.parse(text)?,
            keyvalues::KeyValues.same_key(),
        ),
        ConfigFormat::Ini => (ini::Ini.parse(text)?, ini::Ini.same_key()),
    };
    Ok(paths
        .iter()
        .map(|path| match walk(&root, path, same_key) {
            Walk::Found { node, .. } => Some(node.to_val().to_json()),
            _ => None,
        })
        .collect())
}

/// Reads `path` in the instance folder `root`, edits it, and writes it back
/// when something changed
pub fn patch_path(
    root: &Path,
    path: &Path,
    format: ConfigFormat,
    edits: &Edits,
    track: &mut Track,
) -> Result<usize, PatchError> {
    let meta = fs::metadata(path).map_err(|_| PatchError::new(FAILED))?;
    if meta.len() > MAX_SIZE {
        return Err(PatchError::new(TOO_LARGE));
    }
    let bytes = fs::read(path).map_err(|_| PatchError::new(FAILED))?;
    let Some((updated, count)) = edit_bytes(bytes, format, edits)? else {
        return Ok(0);
    };
    let name = relative(root, path)?;
    track.changing(&[name], || write_replacing(path, &meta, updated.as_bytes()))?;
    Ok(count)
}

/// A file's text with the edits made and their number, `None` when they
/// change nothing
pub fn edit_bytes(
    bytes: Vec<u8>,
    format: ConfigFormat,
    edits: &Edits,
) -> Result<Option<(String, usize)>, PatchError> {
    if bytes.len() as u64 > MAX_SIZE {
        return Err(PatchError::new(TOO_LARGE));
    }
    let content = String::from_utf8(bytes).map_err(|_| PatchError::new(NOT_TEXT))?;
    let (bom, body) = match content.strip_prefix('\u{feff}') {
        Some(body) => ("\u{feff}", body),
        None => ("", content.as_str()),
    };
    let (updated, count) = edit(format, body, edits)?;
    Ok((updated != body).then(|| (format!("{bom}{updated}"), count)))
}

/// Writes next to `path` first, then puts the new file in its place, so a
/// failure halfway never leaves half a file
fn write_replacing(path: &Path, meta: &fs::Metadata, data: &[u8]) -> Result<(), PatchError> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".patch-tmp");
    let tmp = std::path::PathBuf::from(tmp);
    let written = fs::write(&tmp, data);
    // Keeps the file's mode, such as an executable bit. On Windows the only
    // permission is read-only, which would keep the new file from replacing
    // the old one and from being cleaned up.
    #[cfg(unix)]
    let written = written.and_then(|_| fs::set_permissions(&tmp, meta.permissions()));
    #[cfg(not(unix))]
    let _ = meta;
    if written.is_err() || fs::rename(&tmp, path).is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(PatchError::new(REPLACE_FAILED));
    }
    Ok(())
}

/// The edited text and the number of changes made
pub fn edit(
    format: ConfigFormat,
    text: &str,
    edits: &Edits,
) -> Result<(String, usize), PatchError> {
    if !edits.add.is_empty() && format != ConfigFormat::Xml {
        return Err(PatchError::new(FAILED));
    }
    match format {
        ConfigFormat::Xml => xml::edit(text, edits),
        ConfigFormat::Text => {
            if !edits.set.is_empty() || !edits.remove.is_empty() {
                return Err(PatchError::new(FAILED));
            }
            text::replace(text, &edits.replacements)
        }
        ConfigFormat::Json => edit_structured(&json::Json, text, edits),
        ConfigFormat::Yaml => edit_structured(&yaml::Yaml, text, edits),
        ConfigFormat::Keyvalues => edit_structured(&keyvalues::KeyValues, text, edits),
        ConfigFormat::Ini => edit_structured(&ini::Ini, text, edits),
    }
}

/// What the text around an edit is like
pub struct Ctx<'a> {
    pub text: &'a str,
    /// `\r\n` when the file uses it
    pub nl: &'static str,
    /// One step of indentation
    pub unit: String,
}

/// How one structured format reads and edits its files
pub trait Syntax {
    fn parse(&self, text: &str) -> Result<Node, PatchError>;

    /// Whether two keys name the same entry
    fn same_key(&self) -> fn(&str, &str) -> bool {
        |a, b| a == b
    }

    /// The indentation step when the file shows none
    fn default_unit(&self) -> &'static str {
        "  "
    }

    /// A value as this format can hold it, or an error naming `path`
    fn normalize(&self, value: Val, _path: &[Segment]) -> Result<Val, PatchError> {
        Ok(value)
    }

    /// The text that writes the string `new` in place of the string `node`
    fn write_string(&self, ctx: &Ctx, node: &Node, new: &str) -> String;

    /// Puts `value` in place of `node`
    fn replace(
        &self,
        ctx: &Ctx,
        node: &Node,
        parent: Option<Parent>,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError>;

    /// Adds `value` to `parent`: under the key `at` in a map, or as a new
    /// last item in a list
    fn insert(
        &self,
        ctx: &Ctx,
        parent: &Node,
        at: &Segment,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError>;

    /// Removes entry or item `index` of `parent`
    fn remove(&self, ctx: &Ctx, parent: &Node, index: usize) -> Result<Vec<Splice>, PatchError>;
}

fn edit_structured<S: Syntax>(
    syntax: &S,
    text: &str,
    edits: &Edits,
) -> Result<(String, usize), PatchError> {
    let same_key = syntax.same_key();
    let mut current = text.to_string();
    let mut count = 0;

    // A file read again after an edit has to hold what the edit meant
    let check = |updated: &str, expected: &Val, path: &[Segment]| -> Result<(), PatchError> {
        match syntax.parse(updated) {
            Ok(root) if root.to_val().same(expected) => Ok(()),
            _ => Err(PatchError::at(EDIT_FAILED, path)),
        }
    };

    if !edits.replacements.is_empty() {
        let rules =
            Rules::compile(&edits.replacements).map_err(|_| PatchError::new(INVALID_REGEX))?;
        let root = syntax.parse(&current)?;
        let ctx = context(syntax, &current);
        let mut splices = Vec::new();
        for node in root.strings() {
            let Kind::Scalar(Val::Str(old)) = &node.kind else {
                continue;
            };
            let new = rules.apply(old);
            if &new != old {
                splices.push(Splice::new(
                    node.start,
                    node.end,
                    syntax.write_string(&ctx, node, &new),
                ));
            }
        }
        if !splices.is_empty() {
            count += splices.len();
            let mut expected = root.to_val();
            expected.map_strings(&|old| rules.apply(old));
            let updated =
                apply_splices(&current, splices).ok_or_else(|| PatchError::at(EDIT_FAILED, &[]))?;
            check(&updated, &expected, &[])?;
            current = updated;
        }
    }

    for edit in &edits.set {
        let value = json::parse_value(&edit.value)
            .map_err(|_| PatchError::at(UNSUPPORTED_VALUE, &edit.path))?;
        let value = syntax.normalize(value, &edit.path)?;
        let root = syntax.parse(&current)?;
        let ctx = context(syntax, &current);
        let splices = match walk(&root, &edit.path, same_key) {
            Walk::Found { node, parent } => {
                if node.to_val().same(&value) {
                    continue;
                }
                syntax
                    .replace(&ctx, node, parent, &value)
                    .map_err(|error| error.on(&edit.path))?
            }
            Walk::Missing { parent, depth } => {
                let nested = nest(&edit.path[depth + 1..], value.clone())
                    .ok_or_else(|| PatchError::at(PATH_BLOCKED, &edit.path))?;
                syntax
                    .insert(&ctx, parent, &edit.path[depth], &nested)
                    .map_err(|error| error.on(&edit.path))?
            }
            // An empty value takes the keys under it, as if it were `{}`
            Walk::Blocked {
                node:
                    node @ Node {
                        kind: Kind::Scalar(Val::Null),
                        ..
                    },
                parent,
                depth,
            } => {
                let nested = nest(&edit.path[depth..], value.clone())
                    .ok_or_else(|| PatchError::at(PATH_BLOCKED, &edit.path))?;
                syntax
                    .replace(&ctx, node, parent, &nested)
                    .map_err(|error| error.on(&edit.path))?
            }
            Walk::Blocked { .. } => return Err(PatchError::at(PATH_BLOCKED, &edit.path)),
        };
        let mut expected = root.to_val();
        expected.set_at(&edit.path, value, same_key);
        let updated = apply_splices(&current, splices)
            .ok_or_else(|| PatchError::at(EDIT_FAILED, &edit.path))?;
        check(&updated, &expected, &edit.path)?;
        current = updated;
        count += 1;
    }

    for path in &edits.remove {
        let root = syntax.parse(&current)?;
        let ctx = context(syntax, &current);
        let splices = match walk(&root, path, same_key) {
            Walk::Found {
                parent: Some(parent),
                ..
            } => syntax
                .remove(&ctx, parent.node, parent.index)
                .map_err(|error| error.on(path))?,
            // The whole file can't be removed
            Walk::Found { parent: None, .. } => return Err(PatchError::at(PATH_BLOCKED, path)),
            Walk::Missing { .. } | Walk::Blocked { .. } => continue,
        };
        let mut expected = root.to_val();
        expected.remove_at(path, same_key);
        let updated =
            apply_splices(&current, splices).ok_or_else(|| PatchError::at(EDIT_FAILED, path))?;
        check(&updated, &expected, path)?;
        current = updated;
        count += 1;
    }

    Ok((current, count))
}

fn context<'a, S: Syntax>(syntax: &S, text: &'a str) -> Ctx<'a> {
    Ctx {
        text,
        nl: if text.contains("\r\n") { "\r\n" } else { "\n" },
        unit: tree::indent_unit(text, syntax.default_unit()),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Edits from JSON, as the frontend sends them
    pub fn edits(json: &str) -> Edits {
        let raw: serde_json::Value = serde_json::from_str(json).unwrap();
        let mut edits = Edits::default();
        if let Some(rules) = raw.get("replacements") {
            edits.replacements = serde_json::from_value(rules.clone()).unwrap();
        }
        for (field, target) in [("set", &mut edits.set), ("add", &mut edits.add)] {
            if let Some(set) = raw.get(field).and_then(|list| list.as_array()) {
                // Each value's text as written, so its keys keep their order
                let root = json::parse(json).unwrap();
                let written = |index: usize| -> String {
                    let Kind::Map { entries, .. } = &root.kind else {
                        unreachable!()
                    };
                    let set = entries.iter().find(|entry| entry.key == field).unwrap();
                    let Kind::Seq { items, .. } = &set.value.kind else {
                        unreachable!()
                    };
                    let Kind::Map { entries, .. } = &items[index].kind else {
                        unreachable!()
                    };
                    let value = &entries
                        .iter()
                        .find(|entry| entry.key == "value")
                        .unwrap()
                        .value;
                    json[value.start..value.end].to_string()
                };
                for (index, item) in set.iter().enumerate() {
                    target.push(SetEdit {
                        path: serde_json::from_value(item["path"].clone()).unwrap(),
                        value: written(index),
                    });
                }
            }
        }
        if let Some(remove) = raw.get("remove") {
            edits.remove = serde_json::from_value(remove.clone()).unwrap();
        }
        edits
    }

    /// Runs `edits` and runs them again on the result, which must change
    /// nothing more
    pub fn run(format: ConfigFormat, text: &str, json: &str) -> (String, usize) {
        let edits = edits(json);
        let (updated, count) = edit(format, text, &edits).unwrap();
        let (again, more) = edit(format, &updated, &edits).unwrap();
        assert_eq!(more, 0, "a second run changed more:\n{again}");
        assert_eq!(again, updated);
        (updated, count)
    }

    pub fn fails(format: ConfigFormat, text: &str, json: &str) -> PatchError {
        edit(format, text, &edits(json)).unwrap_err()
    }

    #[test]
    fn writes_the_file_back_with_its_bom_and_leaves_an_unchanged_one_alone() {
        let dir = std::env::temp_dir().join(format!("config-patch-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        fs::write(&file, "\u{feff}{\r\n  \"port\": 1\r\n}\r\n").unwrap();

        let set = edits(r#"{"set": [{"path": ["port"], "value": 7777}]}"#);
        assert_eq!(
            patch_path(&dir, &file, ConfigFormat::Json, &set, &mut Track::none()),
            Ok(1)
        );
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "\u{feff}{\r\n  \"port\": 7777\r\n}\r\n"
        );
        assert_eq!(
            patch_path(&dir, &file, ConfigFormat::Json, &set, &mut Track::none()),
            Ok(0)
        );
        assert!(!dir.join("settings.json.patch-tmp").exists());

        fs::write(&file, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(
            patch_path(&dir, &file, ConfigFormat::Json, &set, &mut Track::none()),
            Err(PatchError::new(NOT_TEXT))
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn creates_a_missing_file_inside_the_folder_only() {
        let dir = std::env::temp_dir().join(format!("config-create-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let root = fs::canonicalize(&dir).unwrap();

        let set = edits(r#"{"set": [{"path": ["Video", "Width"], "value": 1920}]}"#);
        assert_eq!(
            create_path(
                &root,
                "cfg/game.ini",
                ConfigFormat::Ini,
                &set,
                &mut Track::none()
            ),
            Ok(1)
        );
        assert_eq!(
            fs::read_to_string(root.join("cfg").join("game.ini")).unwrap(),
            "[Video]
Width=1920
"
        );
        let set = edits(r#"{"set": [{"path": ["fps"], "value": 144}]}"#);
        assert_eq!(
            create_path(
                &root,
                "game.json",
                ConfigFormat::Json,
                &set,
                &mut Track::none()
            ),
            Ok(1)
        );
        assert!(fs::read_to_string(root.join("game.json"))
            .unwrap()
            .contains("\"fps\": 144"));
        let set = edits(r#"{"set": [{"path": ["a"], "value": 1}]}"#);
        assert_eq!(
            create_path(
                &root,
                "new.yaml",
                ConfigFormat::Yaml,
                &set,
                &mut Track::none()
            ),
            Ok(1)
        );
        assert_eq!(
            fs::read_to_string(root.join("new.yaml")).unwrap().trim(),
            "a: 1"
        );

        // Nothing to write makes nothing; a path out of the folder is refused
        let remove = edits(r#"{"remove": [["a"]]}"#);
        assert_eq!(
            create_path(
                &root,
                "empty.ini",
                ConfigFormat::Ini,
                &remove,
                &mut Track::none()
            ),
            Ok(0)
        );
        assert!(!root.join("empty.ini").exists());
        assert!(create_path(
            &root,
            "../out.ini",
            ConfigFormat::Ini,
            &set,
            &mut Track::none()
        )
        .is_err());
        assert!(!dir.parent().unwrap().join("out.ini").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    /// The command's arguments, as Tauri reads them from the frontend
    #[derive(Deserialize)]
    struct Args {
        #[allow(dead_code)]
        dir: String,
        #[allow(dead_code)]
        file: String,
        format: ConfigFormat,
        edits: Edits,
        optional: Option<bool>,
        #[allow(dead_code)]
        create: Option<bool>,
    }

    #[test]
    fn reads_what_the_frontend_sends() {
        // What patchConfig in src/lib/patches/run.ts sends: values as JSON text
        let payload = r#"{
            "dir": "C:/Games/Example",
            "file": "steamapps/appmanifest_4465480.acf",
            "format": "keyvalues",
            "edits": {
                "replacements": [],
                "set": [{"path": ["AppState", 4465480, "name"], "value": "{\"b\":\"2\",\"a\":1}"}],
                "remove": []
            },
            "optional": false
        }"#;
        let args: Args = serde_json::from_str(payload).unwrap();
        assert_eq!(args.format, ConfigFormat::Keyvalues);
        assert_eq!(args.optional, Some(false));
        assert_eq!(
            args.edits.set[0].path,
            [
                Segment::Key("AppState".into()),
                Segment::Index(4465480),
                Segment::Key("name".into())
            ]
        );
        let (updated, count) = edit(args.format, "\"AppState\"\n{\n}\n", &args.edits).unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            updated,
            "\"AppState\"\n{\n\t\"4465480\"\n\t{\n\t\t\"name\"\n\t\t{\n\t\t\t\"b\"\t\t\"2\"\n\t\t\t\"a\"\t\t\"1\"\n\t\t}\n\t}\n}\n"
        );

        // Every format by its name, and edits left out
        for (name, format) in [
            ("text", ConfigFormat::Text),
            ("json", ConfigFormat::Json),
            ("yaml", ConfigFormat::Yaml),
            ("keyvalues", ConfigFormat::Keyvalues),
            ("ini", ConfigFormat::Ini),
            ("xml", ConfigFormat::Xml),
        ] {
            let args: Args = serde_json::from_str(&format!(
                r#"{{"dir": "", "file": "", "format": "{name}", "edits": {{}}}}"#
            ))
            .unwrap();
            assert_eq!(args.format, format);
            assert!(args.edits.set.is_empty() && args.optional.is_none());
        }
    }

    #[test]
    fn text_takes_no_paths() {
        assert_eq!(
            fails(
                ConfigFormat::Text,
                "a",
                r#"{"set": [{"path": ["a"], "value": 1}]}"#
            )
            .key,
            FAILED
        );
    }
}
