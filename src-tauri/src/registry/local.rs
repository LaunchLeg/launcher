//! Lets the page read a registry file whose path the user typed or pasted.
//! The page may read only what the file dialog picked; this opens one more
//! file to it, now and after a restart (persisted-scope keeps it), as picking
//! it would. Only a file that looks like a registry: the page can't use this
//! to read anything else on the computer.

use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

use serde::de::IgnoredAny;
use tauri::AppHandle;
use tauri_plugin_fs::FsExt;

use super::MAX_SIZE;
use crate::error::CommandError;

const FAILED: &str = "errors.allow_registry_file.failed";
const MISSING: &str = "errors.registry.no_file";
const NOT_JSON: &str = "errors.registry.file_not_json";
const INVALID: &str = "errors.registry.file_invalid";

/// The path in `text`, as a file manager copies it: in quotes, as a file://
/// address, or from the home folder. None when it isn't a full path.
fn typed_path(text: &str) -> Option<PathBuf> {
    let text = text.trim();
    let text = ['"', '\'']
        .into_iter()
        .find_map(|quote| text.strip_prefix(quote)?.strip_suffix(quote))
        .unwrap_or(text);
    let path = if text
        .get(..5)
        .is_some_and(|start| start.eq_ignore_ascii_case("file:"))
    {
        reqwest::Url::parse(text).ok()?.to_file_path().ok()?
    } else if let Some(rest) = text.strip_prefix("~/") {
        dirs::home_dir()?.join(rest)
    } else {
        PathBuf::from(text)
    };
    path.is_absolute().then_some(path)
}

/// Whether the file at `path` holds what every registry does. The page checks
/// the rest when it reads it.
fn check(path: &Path) -> Result<(), CommandError> {
    let error = |key| CommandError::new(key).with("path", path.display());
    if !path.is_file() {
        return Err(error(MISSING));
    }
    let mut text = Vec::new();
    File::open(path)
        .and_then(|file| file.take(MAX_SIZE as u64 + 1).read_to_end(&mut text))
        .map_err(|_| error(FAILED))?;
    if text.len() > MAX_SIZE {
        return Err(error(FAILED));
    }
    // Some editors put a byte order mark first, which the page skips too
    let json = text.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&text);
    serde_json::from_slice::<IgnoredAny>(json).map_err(|_| error(NOT_JSON))?;
    let fields: HashMap<String, IgnoredAny> =
        serde_json::from_slice(json).map_err(|_| error(INVALID).with("detail", "not an object"))?;
    match ["id", "apps"]
        .into_iter()
        .find(|field| !fields.contains_key(*field))
    {
        Some(field) => Err(error(INVALID).with("detail", format!("{field}: missing"))),
        None => Ok(()),
    }
}

/// Lets the page read the registry file at `path`, which the user typed;
/// returns the path to read it by
#[tauri::command(async)]
pub fn allow_registry_file(app: AppHandle, path: String) -> Result<PathBuf, CommandError> {
    let found =
        typed_path(&path).ok_or_else(|| CommandError::new(MISSING).with("path", path.trim()))?;
    check(&found)?;
    app.fs_scope()
        .allow_file(&found)
        .map_err(|_| CommandError::new(FAILED).with("path", found.display()))?;
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    #[test]
    fn reads_a_path_as_it_is_copied() {
        let file = scratch("typed-path").join("my registry.json");
        let text = file.display().to_string();
        let address = reqwest::Url::from_file_path(&file).unwrap().to_string();
        for typed in [
            text.clone(),
            format!("  \"{text}\" "),
            format!("'{text}'"),
            address,
        ] {
            assert_eq!(typed_path(&typed).as_ref(), Some(&file), "{typed}");
        }
        assert_eq!(
            typed_path("~/registry.json"),
            dirs::home_dir().map(|home| home.join("registry.json"))
        );
        assert_eq!(typed_path("registry.json"), None);
        assert_eq!(typed_path(""), None);
        // On Windows a file the launcher ships, not one on a drive
        assert_eq!(
            typed_path("/launchleg/registry.json").is_none(),
            cfg!(windows)
        );
    }

    #[test]
    fn takes_only_what_looks_like_a_registry() {
        let dir = scratch("registry-file");
        let path = dir.join("file.json");
        let answer = |text: &str| {
            std::fs::write(&path, text).unwrap();
            check(&path).map_err(|error| error.key)
        };
        assert_eq!(answer(r#"{"id":"a","name":"A","apps":[]}"#), Ok(()));
        assert_eq!(answer("\u{feff}{\"id\":\"a\",\"apps\":[]}"), Ok(()));
        assert_eq!(answer(r#"{"token":"secret"}"#), Err(INVALID.into()));
        assert_eq!(answer(r#"["id","apps"]"#), Err(INVALID.into()));
        assert_eq!(answer("key = value"), Err(NOT_JSON.into()));
        assert_eq!(check(&dir).unwrap_err().key, MISSING);
        assert_eq!(check(&dir.join("none")).unwrap_err().key, MISSING);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
