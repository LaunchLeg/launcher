//! Zip archives, read with the zip crate.

use std::fs::File;
use std::path::Path;

use zip::{read::ZipFile, result::ZipError, ZipArchive};

use super::{
    single_root_folder, unpacked::Hashed, Unpacked, EXTRACT_FAILED, PASSWORD_REQUIRED,
    WRONG_PASSWORD,
};
use crate::files::disk::{write_error, WRITE_FAILED};
use crate::{
    download::work::{self, Counted, Phase},
    files::confine::{confined_dir, prepare_file, relative_segments, UNSAFE_PATH},
};

/// Unpacks a zip archive into `dest`, a folder inside the instance folder
/// `root` (both canonical). Every entry has to stay inside `root`: an entry
/// with `..` or an absolute path fails the whole archive, and folders are
/// resolved before anything is written into them (see files::confine).
/// With `strip_root`, the archive's single top-level folder is left out.
///
/// `password` opens encrypted entries (ZipCrypto or AES); entries that are
/// not encrypted ignore it. An encrypted entry without one fails with
/// `PASSWORD_REQUIRED`, a password that does not open it with
/// `WRONG_PASSWORD`. ZipCrypto can only tell some wrong passwords apart once
/// the entry is read (its CRC no longer matches), so the file it was being
/// written to is removed again.
pub fn extract_zip_into(
    input: &Path,
    root: &Path,
    dest: &Path,
    strip_root: bool,
    password: Option<&str>,
) -> Result<Unpacked, String> {
    let file = File::open(input).map_err(|_| EXTRACT_FAILED.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|_| EXTRACT_FAILED.to_string())?;
    let password = password.filter(|password| !password.is_empty());
    let top = if strip_root {
        zip_root_folder(&mut archive)?
    } else {
        None
    };

    let mut unpacked = Unpacked::default();
    work::begin(Phase::Unpacking, unpacked_size(&mut archive)?);
    for index in 0..archive.len() {
        // Names and kinds come from the raw entry: an encrypted one cannot be
        // opened before its password is known to be there
        let (name, is_dir, encrypted) = {
            let entry = archive
                .by_index_raw(index)
                .map_err(|_| EXTRACT_FAILED.to_string())?;
            (entry_name(&entry)?, entry.is_dir(), entry.encrypted())
        };
        let mut segments = relative_segments(&name)?;
        if let Some(top) = &top {
            if segments.first() != Some(top) {
                return Err(UNSAFE_PATH.into());
            }
            segments.remove(0);
        }
        let Some(name) = segments.pop() else {
            continue;
        };

        if is_dir {
            segments.push(name);
            unpacked.folder(root, &confined_dir(root, dest, &segments)?);
            continue;
        }
        work::file(&name);
        let mut entry = match password {
            Some(password) if encrypted => archive.by_index_decrypt(index, password.as_bytes()),
            _ => archive.by_index(index),
        }
        .map_err(|error| open_error(&error))?;
        let folder = confined_dir(root, dest, &segments)?;
        let destination = prepare_file(&folder, &name)?;
        let mut target =
            File::create(&destination).map_err(|error| write_error(&error, WRITE_FAILED))?;
        let mut data = Hashed::new(Counted(&mut entry));
        let copied = std::io::copy(&mut data, &mut target);
        let hash = data.hash();
        drop(target);
        if let Err(error) = copied {
            // Half a file, or garbage from a wrong ZipCrypto password: that
            // one only shows as data that does not check out
            let _ = std::fs::remove_file(&destination);
            let wrong = encrypted && error.kind() == std::io::ErrorKind::InvalidData;
            return Err(write_error(
                &error,
                if wrong {
                    WRONG_PASSWORD
                } else {
                    EXTRACT_FAILED
                },
            ));
        }
        // Keep programs runnable: zip stores the unix permissions, but
        // only the execute permission is taken over from the archive.
        #[cfg(unix)]
        if entry.unix_mode().is_some_and(|mode| mode & 0o111 != 0) {
            let _ = crate::launch::utils::make_executable(&destination);
        }
        unpacked.file(root, &destination, hash);
    }

    Ok(unpacked)
}

/// The path the archive gives an entry
fn entry_name(entry: &ZipFile<'_, File>) -> Result<String, String> {
    entry
        .name()
        .map(|name| name.into_owned())
        .map_err(|_| EXTRACT_FAILED.to_string())
}

/// The error key for an entry that could not be opened
fn open_error(error: &ZipError) -> String {
    match error {
        ZipError::UnsupportedArchive(message) if *message == ZipError::PASSWORD_REQUIRED => {
            PASSWORD_REQUIRED.into()
        }
        ZipError::InvalidPassword => WRONG_PASSWORD.into(),
        _ => EXTRACT_FAILED.into(),
    }
}

/// How many bytes the archive's files take once unpacked
fn unpacked_size(archive: &mut ZipArchive<File>) -> Result<u64, String> {
    if let Some(size) = archive.decompressed_size() {
        return Ok(u64::try_from(size).unwrap_or(u64::MAX));
    }
    let mut size = 0u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index_raw(index)
            .map_err(|_| EXTRACT_FAILED.to_string())?;
        size = size.saturating_add(entry.size());
    }
    Ok(size)
}

/// The archive's only top-level folder, when everything is inside one
fn zip_root_folder(archive: &mut ZipArchive<File>) -> Result<Option<String>, String> {
    let mut entries = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        // Raw: reading the name needs no password
        let entry = archive
            .by_index_raw(index)
            .map_err(|_| EXTRACT_FAILED.to_string())?;
        entries.push((relative_segments(&entry_name(&entry)?)?, entry.is_dir()));
    }
    Ok(single_root_folder(entries))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        download::work::tests::reports,
        files::archive::unpacked::tests::assert_tells_all,
        files::confine::{instance_root, tests::scratch},
    };
    use std::{fs, io::Write, path::PathBuf};

    fn archive(path: &Path, entries: &[&str]) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for name in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(b"x").unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn unpacks_into_a_subfolder_without_the_top_folder() {
        let dir = scratch("archive-strip");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let input = dir.join("mod.zip");
        archive(&input, &["Mod/plugins/a.dll", "Mod/readme.txt"]);
        let dest = confined_dir(&root, &root, &["BepInEx".to_string()]).unwrap();
        let (result, sent) = reports(|| extract_zip_into(&input, &root, &dest, true, None));
        assert_tells_all(&root, &result.unwrap());
        // One byte in each of the two files
        let end = ("unpacking".into(), "readme.txt".into(), 2, 2);
        assert_eq!(sent.last(), Some(&end));
        assert!(root.join("BepInEx/plugins/a.dll").is_file());
        assert!(root.join("BepInEx/readme.txt").is_file());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unpacks_zstandard_and_bzip2_entries() {
        for (name, method) in [
            ("zstd", zip::CompressionMethod::Zstd),
            ("bzip2", zip::CompressionMethod::Bzip2),
        ] {
            let dir = scratch(&format!("archive-{name}"));
            let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
            let input = dir.join("game.zip");
            let mut zip = zip::ZipWriter::new(File::create(&input).unwrap());
            let options = zip::write::SimpleFileOptions::default().compression_method(method);
            zip.start_file("bin/game.dll", options).unwrap();
            zip.write_all(name.as_bytes()).unwrap();
            zip.finish().unwrap();
            extract_zip_into(&input, &root, &root, false, None).unwrap();
            assert_eq!(
                fs::read(root.join("bin/game.dll")).unwrap(),
                name.as_bytes()
            );
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn refuses_entries_that_leave() {
        let dir = scratch("archive-escape");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let input = dir.join("bad.zip");
        archive(&input, &["../outside.txt"]);
        assert!(extract_zip_into(&input, &root, &root, false, None).is_err());
        assert!(!dir.join("outside.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    /// An archive whose entries are encrypted with `password`: AES or ZipCrypto
    fn encrypted_archive(path: &Path, entries: &[(&str, &[u8])], password: &str, aes: bool) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        let options = if aes {
            options.with_aes_encryption(zip::AesMode::Aes256, password)
        } else {
            zip::unstable::write::FileOptionsExt::with_deprecated_encryption(
                options,
                password.as_bytes(),
            )
            .unwrap()
        };
        for (name, content) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(content).unwrap();
        }
        zip.finish().unwrap();
    }

    // Long enough that a wrong ZipCrypto password slipping past its header
    // check (1 in 256) still fails the CRC
    const SECRET: &[u8] = b"the quick brown fox jumps over the lazy dog, twice over";

    fn unpack(name: &str, aes: bool, password: Option<&str>) -> (Result<(), String>, PathBuf) {
        let dir = scratch(name);
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let input = dir.join("locked.zip");
        encrypted_archive(&input, &[("Game/bin/game.dll", SECRET)], "hunter2", aes);
        let result = extract_zip_into(&input, &root, &root, true, password);
        (result.map(|_| ()), dir)
    }

    #[test]
    fn opens_aes_and_zipcrypto_archives_with_their_password() {
        for aes in [true, false] {
            let (result, dir) = unpack(&format!("archive-pass-{aes}"), aes, Some("hunter2"));
            result.unwrap();
            let root = dir.join("instance");
            assert_eq!(fs::read(root.join("bin/game.dll")).unwrap(), SECRET);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_missing_password_is_reported() {
        for aes in [true, false] {
            let (result, dir) = unpack(&format!("archive-nopass-{aes}"), aes, None);
            assert_eq!(result.unwrap_err(), PASSWORD_REQUIRED);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_wrong_password_is_reported_and_leaves_nothing() {
        for aes in [true, false] {
            for wrong in ["hunter3", "x", "Hunter2"] {
                let name = format!("archive-wrong-{aes}-{wrong}");
                let (result, dir) = unpack(&name, aes, Some(wrong));
                assert_eq!(result.unwrap_err(), WRONG_PASSWORD);
                assert!(!dir.join("instance/bin/game.dll").exists());
                fs::remove_dir_all(dir).unwrap();
            }
        }
    }

    /// An empty entry has no data that would show the change by itself
    #[test]
    fn a_changed_authentication_code_is_refused_for_an_empty_entry() {
        let dir = scratch("archive-aes-code");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let input = dir.join("locked.zip");
        let mut zip = zip::ZipWriter::new(File::create(&input).unwrap());
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored)
            .with_aes_encryption(zip::AesMode::Aes256, "hunter2");
        zip.start_file("empty.txt", options).unwrap();
        zip.finish().unwrap();
        extract_zip_into(&input, &root, &root, false, Some("hunter2")).unwrap();
        fs::remove_file(root.join("empty.txt")).unwrap();

        // The code is the entry's last bytes, right before the central directory
        let mut bytes = fs::read(&input).unwrap();
        let directory = bytes.windows(4).position(|at| at == b"PK\x01\x02").unwrap();
        bytes[directory - 1] ^= 1;
        fs::write(&input, bytes).unwrap();
        assert!(extract_zip_into(&input, &root, &root, false, Some("hunter2")).is_err());
        assert!(!root.join("empty.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_password_is_ignored_by_plain_entries() {
        let dir = scratch("archive-plain-pass");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let input = dir.join("plain.zip");
        archive(&input, &["readme.txt"]);
        extract_zip_into(&input, &root, &root, false, Some("hunter2")).unwrap();
        assert_eq!(fs::read(root.join("readme.txt")).unwrap(), b"x");
        fs::remove_dir_all(dir).unwrap();
    }
}
