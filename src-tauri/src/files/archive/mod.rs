//! Unpacking the archives a registry lists: zip, RAR, 7z, .tar.gz and .tar.xz.
//! Which one a file is comes from its first bytes, not its name: a download is unpacked from its
//! `.part` file, and a page download's name is the host's.
//!
//! Every entry has to stay inside the instance folder: an entry with `..` or
//! an absolute path fails the whole archive, and folders are resolved before
//! anything is written into them (see files::confine).

pub(crate) mod rar;
mod sevenz;
mod tar;
mod unpacked;
mod volumes;
mod zip;

use std::{
    collections::BTreeMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

pub use self::{unpacked::Unpacked, zip::extract_zip_into};

pub const EXTRACT_FAILED: &str = "errors.download.extract_failed";
pub const PASSWORD_REQUIRED: &str = "errors.download.password_required";
pub const WRONG_PASSWORD: &str = "errors.download.wrong_password";
// None of the archives read here (a web page a site sent instead of the file, say)
pub const UNKNOWN_ARCHIVE: &str = "errors.download.unknown_archive";
// A RAR or 7z archive split into volumes (.part1.rar, .part2.rar, ... or
// .7z.001, .7z.002, ...) without all of them, or not from its first
pub const MISSING_PART: &str = "errors.download.missing_part";
// Volumes were given for an archive that is not split
pub const NOT_SPLIT: &str = "errors.download.not_split";

const ZIP_MAGIC: &[&[u8]] = &[b"PK\x03\x04", b"PK\x05\x06"];
// RAR 1.5 to 4.x, and RAR 5
const RAR_MAGIC: &[u8] = b"Rar!\x1a\x07";
const SEVENZ_MAGIC: &[u8] = b"7z\xbc\xaf\x27\x1c";
// Taken to hold a tar: nothing else a registry lists comes in them
const GZIP_MAGIC: &[u8] = b"\x1f\x8b";
const XZ_MAGIC: &[u8] = b"\xfd7zXZ\x00";

/// Unpacks the archive `input` (see the top of this file) into `dest`, a folder inside the
/// instance folder `root` (both canonical). With `strip_root`, the archive's
/// single top-level folder is left out. `password` opens encrypted entries.
/// Resolves with what it wrote.
pub fn extract_archive_into(
    input: &Path,
    root: &Path,
    dest: &Path,
    strip_root: bool,
    password: Option<&str>,
) -> Result<Unpacked, String> {
    extract_split_archive_into(input, &[], root, dest, strip_root, password)
}

/// `extract_archive_into` for a RAR or 7z archive split into volumes:
/// `input` is the first, `volumes` the others in order. Only RAR and 7z
/// archives split: with `volumes` given, any other fails.
pub fn extract_split_archive_into(
    input: &Path,
    volumes: &[PathBuf],
    root: &Path,
    dest: &Path,
    strip_root: bool,
    password: Option<&str>,
) -> Result<Unpacked, String> {
    let mut start = [0u8; 8];
    let read = File::open(input)
        .and_then(|mut file| file.read(&mut start))
        .map_err(|_| EXTRACT_FAILED.to_string())?;
    let start = &start[..read];
    let password = password.filter(|password| !password.is_empty());
    if start.starts_with(RAR_MAGIC) {
        rar::extract_rar_into(input, volumes, root, dest, strip_root, password)
    } else if start.starts_with(SEVENZ_MAGIC) {
        sevenz::extract_7z_into(input, volumes, root, dest, strip_root, password)
    } else {
        let is_zip = ZIP_MAGIC.iter().any(|magic| start.starts_with(magic));
        let compression = if start.starts_with(GZIP_MAGIC) {
            Some(tar::Compression::Gzip)
        } else if start.starts_with(XZ_MAGIC) {
            Some(tar::Compression::Xz)
        } else {
            None
        };
        if !is_zip && compression.is_none() {
            return Err(UNKNOWN_ARCHIVE.into());
        }
        if !volumes.is_empty() {
            return Err(NOT_SPLIT.into());
        }
        match compression {
            Some(compression) => tar::extract_tar_into(input, compression, root, dest, strip_root),
            None => extract_zip_into(input, root, dest, strip_root, password),
        }
    }
}

/// Before an archive that is kept (a registry's `keepArchive`) unpacks
/// into `dest`: removes the copy of it kept there last time, so what the
/// archive itself holds under that name is told apart afterwards. Nothing
/// that is not a plain file is touched.
pub fn forget_kept(dest: &Path, name: &str) {
    let Ok(path) = crate::files::confine::prepare_file(dest, name) else {
        return;
    };
    if path.is_file() {
        let _ = std::fs::remove_file(path);
    }
}

/// After an archive unpacked into `dest`: moves it from `from` to
/// `dest/<name>`, where it stays. When the archive put something there
/// itself, that stays and the archive is not kept. Whether it was.
pub fn keep_archive(from: &Path, dest: &Path, name: &str) -> bool {
    let Ok(path) = crate::files::confine::prepare_file(dest, name) else {
        return false;
    };
    if std::fs::symlink_metadata(&path).is_ok() {
        eprintln!("Not keeping the archive {name}: it holds a file of that name");
        return false;
    }
    std::fs::rename(from, &path).is_ok()
}

/// The archives among the files of one folder, by their names: each one's
/// first file, then the other volumes of a split archive in order. A zip
/// is `.zip`, a 7z archive `.7z`, split as `.7z.001`, `.7z.002`... A RAR
/// archive is `.rar`, split as `.part1.rar`, `.part2.rar`... or as `.rar`,
/// `.r00`, `.r01`... (then `.s00` after `.r99`). RAR volumes without their
/// `.rar` are left alone; `.part2.rar` and on without `.part1.rar` start
/// there, so unpacking says one is missing, and so do 7z volumes without
/// their `.7z.001`.
pub fn archive_sets(names: &[String]) -> Vec<Vec<String>> {
    let mut sets = Vec::new();
    // Volumes by archive (its name without the volume's part, and whether
    // it is named the `.partN.rar` way), with their numbers
    let mut volumes: BTreeMap<(String, bool), Vec<(u32, String)>> = BTreeMap::new();
    let mut sevenz_volumes: BTreeMap<String, Vec<(u32, String)>> = BTreeMap::new();
    for name in names {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".zip") || lower.ends_with(".7z") {
            sets.push(vec![name.clone()]);
        } else if let Some((stem, number)) = sevenz_volume(&lower) {
            sevenz_volumes
                .entry(stem)
                .or_default()
                .push((number, name.clone()));
        } else if let Some((stem, parts, number)) = rar_volume(&lower) {
            volumes
                .entry((stem, parts))
                .or_default()
                .push((number, name.clone()));
        }
    }
    for ((_, parts), mut set) in volumes {
        set.sort();
        // `.r00` and the like are other files when there is no `.rar`
        if !parts && set[0].0 != 0 {
            continue;
        }
        sets.push(set.into_iter().map(|(_, name)| name).collect());
    }
    for (_, mut set) in sevenz_volumes {
        set.sort();
        sets.push(set.into_iter().map(|(_, name)| name).collect());
    }
    sets
}

/// The archive a 7z volume (`.7z.001`...) belongs to and its number, from
/// its lowercase name
fn sevenz_volume(name: &str) -> Option<(String, u32)> {
    let (stem, digits) = name.rsplit_once('.')?;
    if digits.len() < 3 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let stem = stem.strip_suffix(".7z")?;
    Some((stem.to_string(), digits.parse().ok()?))
}

/// The archive a RAR volume belongs to, whether it is named the `.partN.rar`
/// way, and its number, from its lowercase name. A `.rar` that is not a
/// `.partN.rar` is number 0 and `.r00` number 1.
fn rar_volume(name: &str) -> Option<(String, bool, u32)> {
    if let Some(rest) = name.strip_suffix(".rar") {
        if let Some((stem, digits)) = rest.rsplit_once(".part") {
            if !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()) {
                return Some((stem.to_string(), true, digits.parse().ok()?));
            }
        }
        return Some((rest.to_string(), false, 0));
    }
    let (stem, extension) = name.rsplit_once('.')?;
    let &[letter, tens, ones] = extension.as_bytes() else {
        return None;
    };
    if !(b'r'..=b'z').contains(&letter) || !tens.is_ascii_digit() || !ones.is_ascii_digit() {
        return None;
    }
    let number =
        u32::from(letter - b'r') * 100 + u32::from(tens - b'0') * 10 + u32::from(ones - b'0');
    Some((stem.to_string(), false, number + 1))
}

/// The archive's only top-level folder, when everything is inside one.
/// `entries` are each entry's path segments and whether it is a folder.
fn single_root_folder(entries: impl IntoIterator<Item = (Vec<String>, bool)>) -> Option<String> {
    let mut root: Option<String> = None;
    for (segments, is_dir) in entries {
        let Some(first) = segments.first() else {
            continue;
        };
        if root.as_ref().is_some_and(|current| current != first) {
            return None;
        }
        if segments.len() == 1 && !is_dir {
            return None;
        }
        root = Some(first.clone());
    }
    root
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::{instance_root, tests::scratch};

    fn segments(path: &str) -> Vec<String> {
        path.split('/').map(String::from).collect()
    }

    #[test]
    fn one_top_folder_is_the_root() {
        let entries = [("Mod", true), ("Mod/a.txt", false), ("Mod/b/c.txt", false)];
        let root = single_root_folder(entries.map(|(path, dir)| (segments(path), dir)));
        assert_eq!(root.as_deref(), Some("Mod"));
        let entries = [("Mod/a.txt", false), ("Other/b.txt", false)];
        assert_eq!(
            single_root_folder(entries.map(|(path, dir)| (segments(path), dir))),
            None
        );
        let entries = [("Mod/a.txt", false), ("readme.txt", false)];
        assert_eq!(
            single_root_folder(entries.map(|(path, dir)| (segments(path), dir))),
            None
        );
    }

    #[test]
    fn archives_are_told_apart_by_their_first_bytes() {
        let dir = scratch("archive-kind");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let page = dir.join("file.rar");
        std::fs::write(&page, b"<!DOCTYPE html><html>").unwrap();
        assert_eq!(
            extract_archive_into(&page, &root, &root, false, None).unwrap_err(),
            UNKNOWN_ARCHIVE
        );
        let empty = dir.join("empty.zip");
        std::fs::write(&empty, b"").unwrap();
        assert_eq!(
            extract_archive_into(&empty, &root, &root, false, None).unwrap_err(),
            UNKNOWN_ARCHIVE
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn archives_and_their_volumes_are_found_by_name() {
        let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
        let sets = |list: &[&str]| archive_sets(&names(list));
        assert_eq!(
            sets(&["readme.txt", "Mod.ZIP", "Game.v1.rar", "Data.7Z"]),
            [
                names(&["Mod.ZIP"]),
                names(&["Data.7Z"]),
                names(&["Game.v1.rar"])
            ]
        );
        // In order, whatever order they come in, padded or not
        assert_eq!(
            sets(&[
                "Game.part10.rar",
                "Game.part02.rar",
                "Game.PART01.RAR",
                "game.part3.rar"
            ]),
            [names(&[
                "Game.PART01.RAR",
                "Game.part02.rar",
                "game.part3.rar",
                "Game.part10.rar"
            ])]
        );
        assert_eq!(
            sets(&["Game.r01", "Game.s00", "Game.rar", "Game.r99", "Game.r00"]),
            [names(&[
                "Game.rar", "Game.r00", "Game.r01", "Game.r99", "Game.s00"
            ])]
        );
        // Two archives side by side; a single .part1.rar is one too
        assert_eq!(
            sets(&["A.part1.rar", "B.part1.rar", "B.part2.rar", "C.part1.rar"]),
            [
                names(&["A.part1.rar"]),
                names(&["B.part1.rar", "B.part2.rar"]),
                names(&["C.part1.rar"])
            ]
        );
        // Volumes without the first: .r00 alone is no archive, .part2.rar
        // starts where it is
        assert!(sets(&["Data.r00", "Data.r01", "notes.txt"]).is_empty());
        assert_eq!(sets(&["Game.part2.rar"]), [names(&["Game.part2.rar"])]);
    }

    #[test]
    fn sevenz_volumes_are_found_by_name() {
        let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
        let sets = |list: &[&str]| archive_sets(&names(list));
        assert_eq!(
            sets(&[
                "Game.7z.010",
                "Game.7Z.002",
                "game.7z.001",
                "Other.7z.001",
                "notes.001",
                "Game.7z.1"
            ]),
            [
                names(&["game.7z.001", "Game.7Z.002", "Game.7z.010"]),
                names(&["Other.7z.001"])
            ]
        );
        // Without the first they start where they are: not an archive then
        assert_eq!(sets(&["Data.7z.002"]), [names(&["Data.7z.002"])]);
    }
}
