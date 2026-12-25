//! What a registry's download changes after it arrives: strings in game files
//! (`patch_file`), configuration files (`config`), binary differences
//! (`delta`), files moved, copied and deleted (`files`), scripts (`script`)
//! and programs such as installers (`program`). `backup` keeps the originals, `preview` tells what would change.

pub mod assembly;
pub mod backup;
pub mod config;
pub mod delta;
pub mod files;
pub mod metadata;
pub mod preview;
pub mod program;
pub mod replacements;
pub mod script;

use crate::files::confine::{existing_file, instance_root};
use backup::Track;
use config::PatchError;
use replacements::{Format, Replacement, Rules};

pub const FILE_MISSING: &str = "errors.patch.file_missing";

/// The strings a patch changed: what each was, and what it is now
pub type Changes = Vec<(String, String)>;

/// Applies string rules to `file`, a path in the instance folder `dir`, as
/// `format` reads it. Resolves with the number of strings changed, or `None`
/// when the file isn't there and the patch is `optional` (without it, a
/// missing file fails). The file is never looked for outside the instance
/// folder. `patch` is the patch's id, to keep the file for undoing it
/// (patches::backup).
#[tauri::command]
pub async fn patch_file(
    app: tauri::AppHandle,
    dir: String,
    file: String,
    format: Format,
    replacements: Vec<Replacement>,
    optional: Option<bool>,
    patch: Option<String>,
) -> Result<Option<usize>, PatchError> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    // Big files and a full assembly rewrite: off the main thread
    tauri::async_runtime::spawn_blocking(move || {
        let root = instance_root(&dir)?;
        config::refuse_own(&file)?;
        let Some(path) = existing_file(&root, &file)? else {
            return if optional.unwrap_or(false) {
                Ok(None)
            } else {
                Err(PatchError::new(FILE_MISSING))
            };
        };
        let rules = Rules::compile(&replacements)?;
        let mut track = Track::open(&root, patch.as_deref());
        match format {
            Format::Metadata => metadata::patch_metadata(&root, &path, &rules, &mut track),
            Format::Assembly => assembly::patch_assembly(&root, &path, &rules, &mut track),
        }
        .map(Some)
    })
    .await
    .map_err(|_| PatchError::new("errors.patch.failed"))?
}
