//! Compressed tar archives, `.tar.gz` and `.tar.xz`, read with the tar crate.
//!
//! Each entry's name goes through files::confine like a zip entry's. Native
//! Linux programs bring symbolic links (`libfoo.so` to `libfoo.so.1`), so
//! those are made on unix when they stay inside the instance folder, after
//! everything else is written: nothing is ever unpacked through one of them.
//! A link that leaves, and any link on Windows, fails the whole archive.

use std::{
    fs::File,
    io::{BufReader, Read},
    path::{Component, Path, PathBuf},
};

use tar::{Archive, Entry, EntryType};

use super::{
    single_root_folder,
    unpacked::{relative, Hashed},
    Unpacked, EXTRACT_FAILED,
};
use crate::files::disk::{write_error, WRITE_FAILED};
use crate::{
    download::work::{self, Counted, Phase},
    files::confine::{confined_dir, existing_file, prepare_file, relative_segments, UNSAFE_PATH},
};

#[derive(Clone, Copy)]
pub enum Compression {
    Gzip,
    Xz,
}

/// A symbolic link to make once the files are there
struct Link {
    folder: PathBuf,
    name: String,
    target: PathBuf,
}

fn failed<E>(_: E) -> String {
    EXTRACT_FAILED.into()
}

fn open<'a>(input: impl Read + 'a, compression: Compression) -> Archive<Box<dyn Read + 'a>> {
    let input = BufReader::new(input);
    Archive::new(match compression {
        // Either format may come as several streams, one after another
        Compression::Gzip => Box::new(flate2::read::MultiGzDecoder::new(input)),
        Compression::Xz => Box::new(lzma_rust2::XzReader::new(input, true)),
    })
}

/// Unpacks a compressed tar archive into `dest`, a folder inside the
/// instance folder `root` (both canonical). With `strip_root`, the archive's
/// single top-level folder is left out: finding it reads the archive once
/// more, as a tar has no list of its entries.
pub fn extract_tar_into(
    input: &Path,
    compression: Compression,
    root: &Path,
    dest: &Path,
    strip_root: bool,
) -> Result<Unpacked, String> {
    let open_file = || File::open(input).map_err(failed);
    let top = if strip_root {
        tar_root_folder(open(open_file()?, compression))?
    } else {
        None
    };

    // How much it unpacks to is not known, so what is read of it counts
    let file = open_file()?;
    work::begin(Phase::Unpacking, file.metadata().map_err(failed)?.len());
    let mut archive = open(Counted(file), compression);
    let mut links = Vec::new();
    let mut unpacked = Unpacked::default();
    for entry in archive.entries().map_err(failed)? {
        let mut entry = entry.map_err(failed)?;
        links.extend(unpack_entry(
            &mut entry,
            root,
            dest,
            top.as_deref(),
            &mut unpacked,
        )?);
    }
    // What follows the last entry holds the checksum of the whole
    std::io::copy(&mut archive.into_inner(), &mut std::io::sink()).map_err(failed)?;

    for link in links {
        unpacked.more = true;
        if !stays_inside(root, &link.folder, &link.target) {
            return Err(UNSAFE_PATH.into());
        }
        let path = prepare_file(&link.folder, &link.name)?;
        make_link(&link.target, &path)?;
    }
    Ok(unpacked)
}

/// The path of an entry, or of the entry a hard link names, without `top`
fn entry_segments(path: &[u8], top: Option<&str>) -> Result<Vec<String>, String> {
    let path = std::str::from_utf8(path).map_err(failed)?;
    let mut segments = relative_segments(path)?;
    // "./" is an entry of its own in many archives
    if let (Some(top), false) = (top, segments.is_empty()) {
        if segments[0] != top {
            return Err(UNSAFE_PATH.into());
        }
        segments.remove(0);
    }
    Ok(segments)
}

/// Unpacks one entry, noting it in `unpacked`. A symbolic link is returned instead, for later.
fn unpack_entry(
    entry: &mut Entry<impl Read>,
    root: &Path,
    dest: &Path,
    top: Option<&str>,
    unpacked: &mut Unpacked,
) -> Result<Option<Link>, String> {
    let kind = entry.header().entry_type();
    // Notes on the archive, such as the commit git made it from
    if kind == EntryType::XGlobalHeader {
        return Ok(None);
    }
    let mut segments = entry_segments(&entry.path_bytes(), top)?;
    let Some(name) = segments.pop() else {
        return Ok(None);
    };
    if kind.is_dir() {
        segments.push(name);
        unpacked.folder(root, &confined_dir(root, dest, &segments)?);
        return Ok(None);
    }

    work::file(&name);
    let folder = confined_dir(root, dest, &segments)?;
    if kind.is_symlink() {
        let target = entry.link_name().map_err(failed)?;
        return Ok(Some(Link {
            folder,
            name,
            target: target.ok_or(EXTRACT_FAILED)?.into_owned(),
        }));
    }
    // The same file under a second name: a copy does
    if kind.is_hard_link() {
        let source = entry.link_name_bytes().ok_or(EXTRACT_FAILED)?;
        let source = entry_segments(&source, top)?.join("/");
        let source = existing_file(dest, &source)?.ok_or(EXTRACT_FAILED)?;
        let destination = prepare_file(&folder, &name)?;
        if source != destination {
            std::fs::copy(&source, &destination)
                .map_err(|error| write_error(&error, WRITE_FAILED))?;
        }
        match relative(root, &source).and_then(|path| unpacked.files.get(&path).cloned()) {
            Some(hash) => unpacked.file(root, &destination, hash),
            None => unpacked.more = true,
        }
        return Ok(None);
    }
    // Devices and pipes have no place in a game
    if !(kind.is_file() || kind.is_contiguous() || kind.is_gnu_sparse()) {
        return Err(UNSAFE_PATH.into());
    }

    let destination = prepare_file(&folder, &name)?;
    let mut target =
        File::create(&destination).map_err(|error| write_error(&error, WRITE_FAILED))?;
    let mut data = Hashed::new(&mut *entry);
    let copied = std::io::copy(&mut data, &mut target);
    let hash = data.hash();
    drop(target);
    if copied.is_err() {
        let _ = std::fs::remove_file(&destination);
        return Err(EXTRACT_FAILED.into());
    }
    // Keep programs runnable: only the execute permission is taken over
    #[cfg(unix)]
    if entry.header().mode().is_ok_and(|mode| mode & 0o111 != 0) {
        let _ = crate::launch::utils::make_executable(&destination);
    }
    unpacked.file(root, &destination, hash);
    Ok(None)
}

/// Whether a link in `folder` (canonical) to `target` stays inside `root`.
/// `..` may only come first, where it leaves the folder itself: after a name
/// it would leave whatever that name links to.
fn stays_inside(root: &Path, folder: &Path, target: &Path) -> bool {
    let mut from = folder;
    let mut named = false;
    for component in target.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(_) => named = true,
            Component::ParentDir if !named => match from.parent() {
                Some(parent) => from = parent,
                None => return false,
            },
            _ => return false,
        }
    }
    from.starts_with(root)
}

#[cfg(unix)]
fn make_link(target: &Path, path: &Path) -> Result<(), String> {
    // Links are not written over like files are
    if path.exists() {
        std::fs::remove_file(path).map_err(failed)?;
    }
    std::os::unix::fs::symlink(target, path).map_err(failed)
}

/// Windows lets only some users make links
#[cfg(not(unix))]
fn make_link(_: &Path, _: &Path) -> Result<(), String> {
    Err(UNSAFE_PATH.into())
}

/// The archive's only top-level folder, when everything is inside one
fn tar_root_folder(mut archive: Archive<impl Read>) -> Result<Option<String>, String> {
    let mut entries = Vec::new();
    for entry in archive.entries().map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let kind = entry.header().entry_type();
        if kind != EntryType::XGlobalHeader {
            entries.push((entry_segments(&entry.path_bytes(), None)?, kind.is_dir()));
        }
    }
    Ok(single_root_folder(entries))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::{
        archive::{extract_archive_into, unpacked::tests::assert_tells_all},
        confine::{instance_root, tests::scratch},
    };
    use std::{fs, io::Write};

    enum Kind<'a> {
        File(&'a [u8], u32),
        Folder,
        Symlink(&'a str),
        HardLink(&'a str),
    }

    fn tar_of(entries: &[(&str, Kind)]) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (name, kind) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_mode(0o644);
            let (entry_type, content, link): (_, &[u8], _) = match kind {
                Kind::File(content, mode) => {
                    header.set_mode(*mode);
                    (EntryType::Regular, content, None)
                }
                Kind::Folder => (EntryType::Directory, &[], None),
                Kind::Symlink(target) => (EntryType::Symlink, &[], Some(target)),
                Kind::HardLink(target) => (EntryType::Link, &[], Some(target)),
            };
            header.set_entry_type(entry_type);
            header.set_size(content.len() as u64);
            // Written as is: the crate's own setters refuse ".."
            let raw = header.as_old_mut();
            raw.name[..name.len()].copy_from_slice(name.as_bytes());
            if let Some(link) = link {
                raw.linkname[..link.len()].copy_from_slice(link.as_bytes());
            }
            header.set_cksum();
            builder.append(&header, content).unwrap();
        }
        builder.into_inner().unwrap()
    }

    fn gzip(data: &[u8]) -> Vec<u8> {
        let mut writer = flate2::write::GzEncoder::new(Vec::new(), Default::default());
        writer.write_all(data).unwrap();
        writer.finish().unwrap()
    }

    fn xz(data: &[u8]) -> Vec<u8> {
        let mut writer =
            lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::with_preset(1)).unwrap();
        writer.write_all(data).unwrap();
        writer.finish().unwrap()
    }

    fn setup(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let dir = scratch(name);
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let input = dir.join("game.part");
        (dir, root, input)
    }

    #[test]
    fn unpacks_gzip_and_xz() {
        let data = tar_of(&[
            ("./", Kind::Folder),
            ("./bin/game", Kind::File(b"program", 0o755)),
            ("./bin/copy", Kind::HardLink("./bin/game")),
            ("./readme.txt", Kind::File(b"r", 0o644)),
            ("./saves/", Kind::Folder),
        ]);
        for (name, bytes) in [("gz", gzip(&data)), ("xz", xz(&data))] {
            let (dir, root, input) = setup(&format!("tar-{name}"));
            fs::write(&input, &bytes).unwrap();
            let (result, sent) = crate::download::work::tests::reports(|| {
                extract_archive_into(&input, &root, &root, false, None)
            });
            let unpacked = result.unwrap();
            assert_tells_all(&root, &unpacked);
            assert!(unpacked.folders.contains("saves"));
            let (phase, _, done, total) = sent.last().unwrap();
            let size = bytes.len() as u64;
            assert_eq!((phase.as_str(), *done, *total), ("unpacking", size, size));
            assert_eq!(fs::read(root.join("bin/game")).unwrap(), b"program");
            assert_eq!(fs::read(root.join("bin/copy")).unwrap(), b"program");
            assert_eq!(fs::read(root.join("readme.txt")).unwrap(), b"r");
            assert!(root.join("saves").is_dir());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = |path| fs::metadata(root.join(path)).unwrap().permissions().mode();
                assert_ne!(mode("bin/game") & 0o111, 0);
                assert_eq!(mode("readme.txt") & 0o111, 0);
            }
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn leaves_out_the_top_folder() {
        let (dir, root, input) = setup("tar-strip");
        let data = tar_of(&[
            ("./", Kind::Folder),
            ("./Game/", Kind::Folder),
            ("./Game/bin/a", Kind::File(b"a", 0o644)),
            ("./Game/b", Kind::HardLink("./Game/bin/a")),
        ]);
        fs::write(&input, gzip(&data)).unwrap();
        let dest = confined_dir(&root, &root, &["app".to_string()]).unwrap();
        extract_archive_into(&input, &root, &dest, true, None).unwrap();
        assert_eq!(fs::read(root.join("app/bin/a")).unwrap(), b"a");
        assert_eq!(fs::read(root.join("app/b")).unwrap(), b"a");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_entries_that_leave() {
        let (dir, root, input) = setup("tar-escape");
        fs::write(dir.join("secret"), "s").unwrap();
        for entry in [
            ("../outside.txt", Kind::File(b"x", 0o644)),
            ("/outside.txt", Kind::File(b"x", 0o644)),
            ("link", Kind::Symlink("../outside.txt")),
            ("link", Kind::Symlink("/etc/passwd")),
            ("link", Kind::HardLink("../secret")),
        ] {
            fs::write(&input, gzip(&tar_of(&[entry]))).unwrap();
            assert_eq!(
                extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
                UNSAFE_PATH
            );
        }
        assert!(!dir.join("outside.txt").exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn links_only_inside_the_instance() {
        let root = Path::new("root");
        let inside =
            |folder: &str, target: &str| stays_inside(root, &root.join(folder), Path::new(target));
        assert!(inside("lib", "libfoo.so.1"));
        assert!(inside("lib", "./a/b"));
        assert!(inside("lib", "../bin/game"));
        assert!(!inside("lib", "../../outside"));
        assert!(!inside("lib", "/etc/passwd"));
        // "a" may itself be a link, to somewhere less deep
        assert!(!inside("lib", "a/../b"));
    }

    #[cfg(unix)]
    #[test]
    fn makes_links_and_makes_them_again() {
        let (dir, root, input) = setup("tar-links");
        let data = tar_of(&[
            ("lib/libfoo.so", Kind::Symlink("libfoo.so.1")),
            ("lib/libfoo.so.1", Kind::File(b"lib", 0o755)),
            ("lib64", Kind::Symlink("lib")),
        ]);
        fs::write(&input, gzip(&data)).unwrap();
        // The second time over the links of the first, as an update does
        for _ in 0..2 {
            extract_archive_into(&input, &root, &root, false, None).unwrap();
            assert_eq!(
                fs::read_link(root.join("lib/libfoo.so")).unwrap(),
                Path::new("libfoo.so.1")
            );
            assert_eq!(fs::read(root.join("lib64/libfoo.so")).unwrap(), b"lib");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_damaged_archives() {
        let (dir, root, input) = setup("tar-damaged");
        let whole = gzip(&tar_of(&[("a.bin", Kind::File(&[7; 4096], 0o644))]));
        // Cut short in its checksum, and no tar inside
        for bytes in [whole[..whole.len() - 6].to_vec(), gzip(&[b'x'; 2048])] {
            fs::write(&input, bytes).unwrap();
            assert_eq!(
                extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
                EXTRACT_FAILED
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
