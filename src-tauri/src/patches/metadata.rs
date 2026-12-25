// Patches Unity IL2CPP `global-metadata.dat` string literals.
//
// `patch_metadata` reads the file, applies the rules to every string literal
// (`rewrite`) and writes it back in place (through a temporary file). Returns
// the number of literals that changed; the file is only written when one did.
//
// All integers in the file are little-endian.

use std::{fs, path::Path};

use crate::patches::{backup::Track, config::PatchError, replacements::Rules, Changes};

const MAGIC: u32 = 0xFAB1_1BAF;
const FAILED: &str = "errors.patch.patch_metadata_failed";

/// Applies `rules` to the file at `path` of the instance folder `root`
pub fn patch_metadata(
    root: &Path,
    path: &Path,
    rules: &Rules,
    track: &mut Track,
) -> Result<usize, PatchError> {
    let data = fs::read(path).map_err(|_| PatchError::new(FAILED))?;
    let (changes, updated) = rewrite(&data, rules)?;
    if changes.is_empty() {
        return Ok(0);
    }
    track.changing_file(root, path, || {
        let mut tmp = path.as_os_str().to_owned();
        tmp.push(".tmp");
        let tmp = std::path::PathBuf::from(tmp);
        let written = fs::write(&tmp, &updated).map_err(|_| FAILED);
        let placed = written
            .and_then(|()| fs::rename(&tmp, path).map_err(|_| "errors.patch.replace_file_failed"));
        placed.map_err(|key| {
            let _ = fs::remove_file(&tmp);
            PatchError::new(key)
        })
    })?;
    Ok(changes.len())
}

/// The file with the rules applied to every string literal, and the
/// literals that changed. Empty bytes when none did.
pub fn rewrite(data: &[u8], rules: &Rules) -> Result<(Changes, Vec<u8>), String> {
    let rd = |p: usize| -> Result<u32, String> {
        data.get(p..)
            .and_then(|rest| rest.first_chunk::<4>())
            .map(|bytes| u32::from_le_bytes(*bytes))
            .ok_or_else(|| "errors.patch.corrupt_metadata_file".into())
    };

    // Header.
    if rd(0)? != MAGIC {
        return Err("errors.patch.bad_metadata_magic".into());
    }

    let literal_offset = rd(8)? as usize; // string-literal table offset
    let literal_count = if literal_offset > 300 {
        rd(12)? as usize
    } else {
        0
    }; // string-literal table size in bytes
    let entries = if literal_count > 0 {
        literal_count / 4
    } else {
        rd(12)? as usize / 8
    }; // 4 bytes per entry (offset only)

    let mut data_offset = rd(if literal_count > 0 { 20 } else { 16 })? as usize; // string-literal data region (offset 20)
    let data_count = rd(if literal_count > 0 { 24 } else { 20 })?; // string-literal data size (offset 24)

    // Read offsets from the entries table.
    let mut offsets: Vec<usize> = Vec::with_capacity(entries);
    if literal_count > 0 {
        for i in 0..entries {
            offsets.push(rd(literal_offset + i * 4)? as usize);
        }
    }

    // Read each literal's bytes dynamically by offset differences.
    let mut strings: Vec<Vec<u8>> = Vec::with_capacity(entries);
    for i in 0..entries {
        let off = if literal_count > 0 {
            offsets[i]
        } else {
            rd(literal_offset + i * 8 + 4)? as usize
        };
        let len = if literal_count > 0 {
            if i < entries - 1 {
                offsets[i + 1].saturating_sub(off)
            } else {
                (data_count as usize).saturating_sub(off)
            }
        } else {
            rd(literal_offset + i * 8)? as usize
        };
        if data_offset + off + len > data.len() {
            return Err("errors.patch.corrupt_metadata_file".into());
        }
        strings.push(data[data_offset + off..data_offset + off + len].to_vec());
    }

    // Apply rules to every (valid UTF-8) literal, in order.
    let mut changes = Changes::new();
    for s in &mut strings {
        if let Ok(orig) = std::str::from_utf8(s) {
            let t = rules.apply(orig);
            if t != orig {
                changes.push((orig.to_string(), t.clone()));
                *s = t.into_bytes();
            }
        }
    }
    if changes.is_empty() {
        return Ok((changes, Vec::new()));
    }

    // Rebuild the file: copy, rewrite the table, place the data, patch the header.
    let mut out = data.to_vec();
    let put = |buf: &mut Vec<u8>, p: usize, v: u32| buf[p..p + 4].copy_from_slice(&v.to_le_bytes());

    let mut count: u32 = 0;
    for (i, s) in strings.iter().enumerate() {
        let e = literal_offset + i * if literal_count > 0 { 4 } else { 8 };
        if literal_count == 0 {
            put(&mut out, e, s.len() as u32);
        };
        put(&mut out, if literal_count > 0 { e } else { e + 4 }, count); // offset, relative to data_offset
        count += s.len() as u32;
    }

    // 4-byte align the data region (Unity does this).
    let rem = (data_offset as u32 + count) % 4;
    if rem != 0 {
        count += 4 - rem;
    }

    // If the new data won't fit and isn't already at the end of file, relocate
    // the whole region to the end.
    if count > data_count && data_offset as u32 + data_count < data.len() as u32 {
        data_offset = data.len();
    }

    // Write the string bytes, growing the buffer if we ran past the end.
    let mut p = data_offset;
    for s in &strings {
        let end = p + s.len();
        if end > out.len() {
            out.resize(end, 0);
        }
        out[p..end].copy_from_slice(s);
        p = end;
    }

    // Patch the header's data offset/length pair for v39.
    let header_base = if literal_count > 0 { 20 } else { 16 };
    put(&mut out, header_base, data_offset as u32);
    put(&mut out, header_base + 4, count);

    Ok((changes, out))
}
