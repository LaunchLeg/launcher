use std::{collections::HashSet, path::Path};

use crate::patches::{backup::Track, config::PatchError, replacements::Rules, Changes};
use dotscope::{metadata::tables::ConstantRaw, CilAssembly, CilAssemblyView};

/// `ELEMENT_TYPE_STRING`: the Constant row type of a `const string` field.
const ELEMENT_TYPE_STRING: u8 = 0x0E;

/// Patches the strings of a .NET (Mono) assembly, such as Unity's
/// `Assembly-CSharp.dll`. Two places hold them:
///
/// - the `#US` heap, the literals that `ldstr` loads at runtime;
/// - the Constant table, the values of `const string` fields, stored as
///   UTF-16LE blobs in `#Blob`. The runtime reads them only through reflection,
///   but they keep the stock values (the master key, `internal/` paths) in the
///   file, so they get the same rules.
///
/// Returns the number of strings changed across both. The file is only
/// written when one did.
pub fn patch_assembly(
    root: &Path,
    path: &Path,
    rules: &Rules,
    track: &mut Track,
) -> Result<usize, PatchError> {
    let (changes, assembly) = edit(path, rules)?;
    if changes.is_empty() {
        return Ok(0);
    }
    track.changing_file(root, path, || Ok(save(assembly, path)?))?;
    Ok(changes.len())
}

/// The strings the rules change in the assembly at `path`. Nothing is written.
pub fn changes(path: &Path, rules: &Rules) -> Result<Changes, String> {
    edit(path, rules).map(|(changes, _)| changes)
}

fn edit(path: &Path, rules: &Rules) -> Result<(Changes, CilAssembly), String> {
    let apply = |original: &str| rules.apply(original);

    // -----------------------------
    // Load assembly
    // -----------------------------
    let view = CilAssemblyView::from_path(path)
        .map_err(|_| "errors.patch.parse_assembly_failed".to_string())?;

    let mut assembly = CilAssembly::new(view);

    let mut changes = Changes::new();

    // -----------------------------
    // #US heap patch
    // -----------------------------
    let us_updates: Vec<(u32, String, String)> = assembly
        .view()
        .userstrings()
        .map(|us| {
            us.iter()
                .filter_map(|(i, v)| v.to_string().ok().map(|s| (i as u32, s)))
                .filter_map(|(i, original)| {
                    let updated = apply(&original);
                    (updated != original).then_some((i, original, updated))
                })
                .collect()
        })
        .unwrap_or_default();

    for (idx, original, updated) in us_updates {
        assembly
            .userstring_update(idx, &updated)
            .map_err(|_| "errors.patch.save_assembly_failed".to_string())?;
        changes.push((original, updated));
    }

    // -----------------------------
    // Constant table (const string fields) patch
    // -----------------------------
    let mut blob_updates: Vec<(u32, Vec<u8>)> = Vec::new();
    if let (Some(tables), Some(blobs)) = (assembly.view().tables(), assembly.view().blobs()) {
        if let Some(constants) = tables.table::<ConstantRaw>() {
            // Identical values share one blob; patch each blob once.
            let mut seen: HashSet<u32> = HashSet::new();
            for row in constants {
                let Ok(row) = row else { continue };
                if row.base != ELEMENT_TYPE_STRING || !seen.insert(row.value) {
                    continue;
                }
                let Ok(data) = blobs.get(row.value as usize) else {
                    continue;
                };
                if data.is_empty() || data.len() % 2 != 0 {
                    continue;
                }
                let units: Vec<u16> = data
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|unit| u16::from_le_bytes(*unit))
                    .collect();
                let Ok(original) = String::from_utf16(&units) else {
                    continue;
                };
                let updated = apply(&original);
                if updated != original {
                    let bytes = updated.encode_utf16().flat_map(u16::to_le_bytes).collect();
                    blob_updates.push((row.value, bytes));
                    changes.push((original, updated));
                }
            }
        }
    }

    for (idx, bytes) in blob_updates {
        assembly
            .blob_update(idx, &bytes)
            .map_err(|_| "errors.patch.save_assembly_failed".to_string())?;
    }
    Ok((changes, assembly))
}

/// Writes the edited assembly next to `path`, then puts it in its place
fn save(mut assembly: CilAssembly, path: &Path) -> Result<(), String> {
    let mut tmp_path = path.as_os_str().to_owned();
    tmp_path.push(".tmp.dll");
    let tmp_path = std::path::PathBuf::from(tmp_path);

    assembly
        .to_file(&tmp_path)
        .map_err(|_| "errors.patch.save_assembly_failed".to_string())?;

    // IMPORTANT: ensure mmap is dropped before rename
    drop(assembly);

    std::fs::rename(&tmp_path, path).map_err(|_| {
        let _ = std::fs::remove_file(&tmp_path);
        "errors.patch.replace_file_failed".to_string()
    })
}
