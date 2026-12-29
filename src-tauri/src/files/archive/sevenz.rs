//! 7z archives, read with the sevenz-rust2 crate (pure Rust): LZMA, LZMA2,
//! PPMd, bzip2, deflate and the BCJ filters, solid or not, with AES-256
//! encrypted contents and file names.
//!
//! An archive split into volumes (`.7z.001`, `.7z.002`...) is read from all
//! of them as one (see volumes.rs).
//!
//! Each entry's name goes through files::confine like a zip entry's. Entries
//! that are symbolic links (p7zip stores them as files holding the target)
//! fail the whole archive, as in a RAR archive.

use std::{
    borrow::Cow,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use sevenz_rust2::{ArchiveEntry, ArchiveReader, Error, Password};

use super::{
    single_root_folder, unpacked::Hashed, volumes::Volumes, Unpacked, EXTRACT_FAILED, MISSING_PART,
    PASSWORD_REQUIRED, WRONG_PASSWORD,
};
use crate::files::disk::{write_error, WRITE_FAILED};
use crate::{
    download::work::{self, Counted, Phase},
    files::confine::{confined_dir, prepare_file, relative_segments, UNSAFE_PATH},
};

// Set in an entry's attributes when their high 16 bits are its unix mode
const UNIX_EXTENSION: u32 = 0x8000;
const S_IFMT: u32 = 0o170_000;
const S_IFLNK: u32 = 0o120_000;

/// Unpacks a 7z archive into `dest`, a folder inside the instance folder
/// `root` (both canonical). With `strip_root`, the archive's single
/// top-level folder is left out. `volumes` are the ones after `input` when
/// it is split; too few of them fail with `MISSING_PART`.
///
/// `password` opens encrypted contents and encrypted file names. An
/// encrypted archive without one fails with `PASSWORD_REQUIRED`; a wrong one
/// shows only as data that does not check out, `WRONG_PASSWORD`, and the
/// file it was being written to is removed again.
pub fn extract_7z_into(
    input: &Path,
    volumes: &[PathBuf],
    root: &Path,
    dest: &Path,
    strip_root: bool,
    password: Option<&str>,
) -> Result<Unpacked, String> {
    let password = password.filter(|password| !password.is_empty());
    let mut paths = Vec::with_capacity(volumes.len() + 1);
    paths.push(input.to_path_buf());
    paths.extend_from_slice(volumes);
    let mut source = Volumes::open(&paths).map_err(|_| EXTRACT_FAILED.to_string())?;
    if !volumes.is_empty() && source.len() < archive_size(&mut source)? {
        return Err(MISSING_PART.into());
    }
    let mut reader = ArchiveReader::new(
        source,
        password.map_or_else(Password::empty, Password::from),
    )
    .map_err(|error| error_key(&error))?;
    let archive = reader.archive();
    let encrypted = (0..archive.files.len()).any(|index| archive.is_file_encrypted(index));
    if encrypted && password.is_none() {
        return Err(PASSWORD_REQUIRED.into());
    }
    let top = if strip_root {
        let mut entries = Vec::with_capacity(archive.files.len());
        for entry in archive.files.iter().filter(|entry| !entry.is_anti_item) {
            entries.push((relative_segments(&entry.name)?, entry.is_directory));
        }
        single_root_folder(entries)
    } else {
        None
    };

    let size = archive
        .files
        .iter()
        .fold(0u64, |sum, entry| sum.saturating_add(entry.size));
    work::begin(Phase::Unpacking, size);

    // What failed in an entry, and the last file written: a wrong password
    // or damaged data can show only once that file is checked, after it
    let mut failure = None;
    let mut written: Option<PathBuf> = None;
    let mut unpacked = Unpacked::default();
    let result = reader.for_each_entries(|entry, data| {
        written = None;
        let entry = unpack_entry(
            entry,
            data,
            root,
            dest,
            top.as_deref(),
            encrypted,
            &mut unpacked,
        );
        match entry {
            Ok(path) => {
                written = path;
                Ok(true)
            }
            Err(key) => {
                failure = Some(key);
                Err(Error::Other(Cow::Borrowed("stopped")))
            }
        }
    });
    if let Err(error) = result {
        if let Some(path) = written {
            let _ = std::fs::remove_file(path);
        }
        return Err(failure.unwrap_or_else(|| match error {
            Error::ChecksumVerificationFailed if encrypted => WRONG_PASSWORD.into(),
            _ => error_key(&error),
        }));
    }
    Ok(unpacked)
}

/// The size the archive's start header gives it: the volumes have to add up
/// to at least that much, or one is missing
fn archive_size(source: &mut Volumes) -> Result<u64, String> {
    let mut header = [0u8; 32];
    source
        .read_exact(&mut header)
        .map_err(|_| MISSING_PART.to_string())?;
    source
        .seek(SeekFrom::Start(0))
        .map_err(|_| EXTRACT_FAILED.to_string())?;
    let field = |at: usize| u64::from_le_bytes(header[at..at + 8].try_into().unwrap());
    // The next header's offset (after the start header) and size
    Ok(32u64.saturating_add(field(12)).saturating_add(field(20)))
}

/// Unpacks one entry, noting it in `unpacked`. The file it wrote, if any.
fn unpack_entry(
    entry: &ArchiveEntry,
    data: &mut dyn Read,
    root: &Path,
    dest: &Path,
    top: Option<&str>,
    encrypted: bool,
    unpacked: &mut Unpacked,
) -> Result<Option<PathBuf>, String> {
    // Left over from updating an archive: marks a deleted file
    if entry.is_anti_item {
        return Ok(None);
    }
    let mode = unix_mode(entry);
    if mode.is_some_and(|mode| mode & S_IFMT == S_IFLNK) {
        return Err(UNSAFE_PATH.into());
    }
    let mut segments = relative_segments(&entry.name)?;
    if let Some(top) = top {
        if segments.first().map(String::as_str) != Some(top) {
            return Err(UNSAFE_PATH.into());
        }
        segments.remove(0);
    }
    let Some(name) = segments.pop() else {
        return Ok(None);
    };
    if entry.is_directory {
        segments.push(name);
        unpacked.folder(root, &confined_dir(root, dest, &segments)?);
        return Ok(None);
    }

    work::file(&name);
    let folder = confined_dir(root, dest, &segments)?;
    let destination = prepare_file(&folder, &name)?;
    let mut target =
        File::create(&destination).map_err(|error| write_error(&error, WRITE_FAILED))?;
    let mut data = Hashed::new(Counted(data));
    let copied = std::io::copy(&mut data, &mut target);
    let hash = data.hash();
    drop(target);
    if let Err(error) = copied {
        let _ = std::fs::remove_file(&destination);
        return Err(write_error(
            &error,
            if encrypted {
                WRONG_PASSWORD
            } else {
                EXTRACT_FAILED
            },
        ));
    }
    // Keep programs runnable: only the execute permission is taken over
    #[cfg(unix)]
    if mode.is_some_and(|mode| mode & 0o111 != 0) {
        let _ = crate::launch::utils::make_executable(&destination);
    }
    unpacked.file(root, &destination, hash);
    Ok(Some(destination))
}

/// The entry's unix mode, when the archive was made where there is one
fn unix_mode(entry: &ArchiveEntry) -> Option<u32> {
    let attributes = entry.windows_attributes;
    (entry.has_windows_attributes && attributes & UNIX_EXTENSION != 0).then_some(attributes >> 16)
}

/// The error key for an archive that could not be read
fn error_key(error: &Error) -> String {
    match error {
        Error::PasswordRequired => PASSWORD_REQUIRED.into(),
        Error::MaybeBadPassword(_) => WRONG_PASSWORD.into(),
        _ => EXTRACT_FAILED.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::archive::unpacked::tests::assert_tells_all;
    use crate::files::confine::{instance_root, tests::scratch};
    use sevenz_rust2::{encoder_options::AesEncoderOptions, ArchiveWriter, EncoderMethod};
    use std::fs;

    enum Kind<'a> {
        File(&'a [u8]),
        Folder,
        // A unix symbolic link to the given target, the way p7zip stores one
        Link(&'a str),
    }

    /// A 7z archive of these entries, solid or not, encrypted with
    /// `password` (contents, and the header with `encrypt_header`)
    fn archive(path: &Path, entries: &[(&str, Kind)], password: Option<&str>, solid: bool) {
        archive_with(path, entries, password, solid, true);
    }

    fn archive_with(
        path: &Path,
        entries: &[(&str, Kind)],
        password: Option<&str>,
        solid: bool,
        encrypt_header: bool,
    ) {
        let mut writer = ArchiveWriter::create(path).unwrap();
        if let Some(password) = password {
            writer.set_content_methods(vec![
                AesEncoderOptions::new(Password::from(password)).into(),
                EncoderMethod::LZMA2.into(),
            ]);
            writer.set_encrypt_header(encrypt_header);
        }
        let mut files = Vec::new();
        for (name, kind) in entries {
            let (mut entry, content): (_, &[u8]) = match kind {
                Kind::File(content) => (ArchiveEntry::new_file(name), content),
                Kind::Folder => (ArchiveEntry::new_directory(name), &[]),
                Kind::Link(target) => (ArchiveEntry::new_file(name), target.as_bytes()),
            };
            if let Kind::Link(_) = kind {
                entry.has_windows_attributes = true;
                entry.windows_attributes = UNIX_EXTENSION | (0o120_777 << 16);
            }
            if let Kind::Folder = kind {
                writer.push_archive_entry::<&[u8]>(entry, None).unwrap();
            } else if solid {
                files.push((entry, content));
            } else {
                writer.push_archive_entry(entry, Some(content)).unwrap();
            }
        }
        if !files.is_empty() {
            let (entries, readers): (Vec<_>, Vec<_>) = files.into_iter().unzip();
            writer
                .push_archive_entries(entries, readers.into_iter().map(Into::into).collect())
                .unwrap();
        }
        writer.finish().unwrap();
    }

    fn setup(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let dir = scratch(name);
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let input = dir.join("game.7z");
        (dir, root, input)
    }

    const SECRET: &[u8] = b"the quick brown fox jumps over the lazy dog, twice over";

    #[test]
    fn unpacks_files_and_folders_solid_or_not() {
        for solid in [false, true] {
            let (dir, root, input) = setup(&format!("7z-plain-{solid}"));
            let entries = [
                ("Game", Kind::Folder),
                ("Game/bin", Kind::Folder),
                ("Game/bin/game.dll", Kind::File(SECRET)),
                ("Game/empty.txt", Kind::File(b"")),
                ("Game/data/a.cfg", Kind::File(b"a")),
                ("Game/saves", Kind::Folder),
            ];
            archive(&input, &entries, None, solid);
            let (result, sent) = crate::download::work::tests::reports(|| {
                super::super::extract_archive_into(&input, &root, &root, false, None)
            });
            let unpacked = result.unwrap();
            assert_tells_all(&root, &unpacked);
            assert!(unpacked.folders.contains("Game/saves"));
            let (phase, _, done, total) = sent.last().unwrap();
            let size = SECRET.len() as u64 + 1;
            assert_eq!((phase.as_str(), *done, *total), ("unpacking", size, size));
            assert_eq!(fs::read(root.join("Game/bin/game.dll")).unwrap(), SECRET);
            assert_eq!(fs::read(root.join("Game/empty.txt")).unwrap(), b"");
            assert_eq!(fs::read(root.join("Game/data/a.cfg")).unwrap(), b"a");
            assert!(root.join("Game/saves").is_dir());
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn leaves_out_the_top_folder() {
        let (dir, root, input) = setup("7z-strip");
        let entries = [
            ("Mod/plugins/a.dll", Kind::File(b"x")),
            ("Mod/readme.txt", Kind::File(b"r")),
        ];
        archive(&input, &entries, None, true);
        let dest = confined_dir(&root, &root, &["BepInEx".to_string()]).unwrap();
        let unpacked = extract_7z_into(&input, &[], &root, &dest, true, None).unwrap();
        assert_tells_all(&root, &unpacked);
        assert!(root.join("BepInEx/plugins/a.dll").is_file());
        assert!(root.join("BepInEx/readme.txt").is_file());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_entries_that_leave_and_links() {
        let (dir, root, input) = setup("7z-escape");
        archive(&input, &[("../outside.txt", Kind::File(b"x"))], None, false);
        assert_eq!(
            extract_7z_into(&input, &[], &root, &root, false, None).unwrap_err(),
            UNSAFE_PATH
        );
        assert!(!dir.join("outside.txt").exists());
        archive(
            &input,
            &[("Game/outside", Kind::Link("../../"))],
            None,
            false,
        );
        assert_eq!(
            extract_7z_into(&input, &[], &root, &root, false, None).unwrap_err(),
            UNSAFE_PATH
        );
        assert!(fs::symlink_metadata(root.join("Game/outside")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn opens_encrypted_archives_with_their_password() {
        for encrypt_header in [true, false] {
            let (dir, root, input) = setup(&format!("7z-pass-{encrypt_header}"));
            let entries = [("Game/bin/game.dll", Kind::File(SECRET))];
            archive_with(&input, &entries, Some("hunter2"), false, encrypt_header);
            extract_7z_into(&input, &[], &root, &root, true, Some("hunter2")).unwrap();
            assert_eq!(fs::read(root.join("bin/game.dll")).unwrap(), SECRET);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_missing_or_wrong_password_is_reported_and_leaves_nothing() {
        for encrypt_header in [true, false] {
            for solid in [false, true] {
                let (dir, root, input) = setup(&format!("7z-wrong-{encrypt_header}-{solid}"));
                let entries = [
                    ("Game/bin/game.dll", Kind::File(SECRET)),
                    ("Game/readme.txt", Kind::File(SECRET)),
                ];
                archive_with(&input, &entries, Some("hunter2"), solid, encrypt_header);
                assert_eq!(
                    extract_7z_into(&input, &[], &root, &root, false, None).unwrap_err(),
                    PASSWORD_REQUIRED
                );
                for wrong in ["hunter3", "x", "Hunter2"] {
                    assert_eq!(
                        extract_7z_into(&input, &[], &root, &root, false, Some(wrong)).unwrap_err(),
                        WRONG_PASSWORD
                    );
                    assert!(!root.join("Game/bin/game.dll").exists());
                    assert!(!root.join("Game/readme.txt").exists());
                }
                fs::remove_dir_all(dir).unwrap();
            }
        }
    }

    #[test]
    fn a_password_is_ignored_by_a_plain_archive() {
        let (dir, root, input) = setup("7z-plain-pass");
        archive(&input, &[("readme.txt", Kind::File(b"x"))], None, false);
        extract_7z_into(&input, &[], &root, &root, false, Some("hunter2")).unwrap();
        assert_eq!(fs::read(root.join("readme.txt")).unwrap(), b"x");
        fs::remove_dir_all(dir).unwrap();
    }

    /// Cuts the archive at `input` into `count` volumes beside it,
    /// `game.7z.001`..., and removes it
    fn split(input: &Path, count: usize) -> Vec<PathBuf> {
        let bytes = fs::read(input).unwrap();
        fs::remove_file(input).unwrap();
        let size = bytes.len().div_ceil(count);
        bytes
            .chunks(size)
            .enumerate()
            .map(|(index, chunk)| {
                let path = input.with_extension(format!("7z.{:03}", index + 1));
                fs::write(&path, chunk).unwrap();
                path
            })
            .collect()
    }

    #[test]
    fn a_split_archive_unpacks_from_its_volumes() {
        for password in [None, Some("hunter2")] {
            let (dir, root, input) = setup(&format!("7z-split-{}", password.is_some()));
            let big: Vec<u8> = (0..20_000u32).map(|n| (n * 7 % 251) as u8).collect();
            let entries = [
                ("Game/bin/game.dll", Kind::File(&big)),
                ("Game/readme.txt", Kind::File(SECRET)),
            ];
            archive(&input, &entries, password, false);
            let paths = split(&input, 4);
            assert_eq!(paths.len(), 4);
            super::super::extract_split_archive_into(
                &paths[0],
                &paths[1..],
                &root,
                &root,
                true,
                password,
            )
            .unwrap();
            assert_eq!(fs::read(root.join("bin/game.dll")).unwrap(), big);
            assert_eq!(fs::read(root.join("readme.txt")).unwrap(), SECRET);
            if password.is_some() {
                assert_eq!(
                    extract_7z_into(&paths[0], &paths[1..], &root, &root, false, Some("x"))
                        .unwrap_err(),
                    WRONG_PASSWORD
                );
            }
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_split_archive_without_all_its_volumes_fails() {
        let (dir, root, input) = setup("7z-split-missing");
        let big: Vec<u8> = (0..20_000u32).map(|n| (n * 13 % 253) as u8).collect();
        archive(&input, &[("game.dll", Kind::File(&big))], None, false);
        let paths = split(&input, 3);
        for given in [&[&paths[1]][..], &[&paths[2]][..]] {
            let given: Vec<PathBuf> = given.iter().map(|path| path.to_path_buf()).collect();
            assert_eq!(
                extract_7z_into(&paths[0], &given, &root, &root, false, None).unwrap_err(),
                MISSING_PART
            );
        }
        assert!(!root.join("game.dll").exists());
        // In the wrong order the data does not check out
        let swapped = [paths[2].clone(), paths[1].clone()];
        assert!(extract_7z_into(&paths[0], &swapped, &root, &root, false, None).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
