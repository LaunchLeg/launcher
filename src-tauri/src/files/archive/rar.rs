//! RAR archives (RAR 1.5 to 5), read with RARLAB's UnRAR through the
//! unrar-ng-sys bindings.
//!
//! UnRAR never picks a path here. Each entry's name goes through
//! files::confine like a zip entry's, and the entry is extracted to exactly
//! that file. Entries that are links (symbolic links, junctions, hard links
//! and file copies, which UnRAR would make from a path it works out itself)
//! fail the whole archive.
//!
//! An archive split into volumes (`.part1.rar`, `.part2.rar` or `.rar`,
//! `.r00`) is unpacked from its first one, with the others listed in order.
//! UnRAR opens the next volume by a name it works out from the current one,
//! and asks when there is no such file: it is then given the next one listed.
//! Whatever it opened has to be that next volume, or the archive fails; so
//! it never reads past the volumes it was given.
//!
//! `password` opens encrypted entries and encrypted file names. RAR 5 tells
//! a wrong password apart; RAR 4 only shows it as data that does not check
//! out, so the file it was being written to is removed again.
//!
//! UnRAR's license asks for this paragraph in the source comments of
//! software that ships its (modified) source:
//!
//! UnRAR source code may be used in any software to handle RAR archives
//! without limitations free of charge, but cannot be used to develop RAR
//! (WinRAR) compatible archiver and to re-create RAR compression algorithm,
//! which is proprietary. Distribution of modified UnRAR source code in
//! separate form or as a part of other software is permitted, provided that
//! full text of this paragraph, starting from "UnRAR source code" words, is
//! included in license, or in documentation if license is not available, and
//! in source code comments of resulting package.

use std::{
    cell::{Cell, RefCell},
    ffi::{c_int, c_uint},
    path::{Path, PathBuf},
    ptr,
};

use sha2::{Digest, Sha256};
use unrar_ng_sys as native;

use super::{
    single_root_folder, Unpacked, EXTRACT_FAILED, MISSING_PART, NOT_SPLIT, PASSWORD_REQUIRED,
    WRONG_PASSWORD,
};
use crate::download::checksum::sha256_hex;
use crate::files::disk::WRITE_FAILED;
use crate::{
    download::work::{self, Phase},
    files::confine::{confined_dir, prepare_file, relative_segments, UNSAFE_PATH},
};

// What UnRAR reports as an entry's system, RAR 4 and 5 alike
const HOST_UNIX: c_uint = 3;
// The size of the buffer UnRAR asks for the next volume's name in, in
// characters (MAXPATHSIZE in its rardefs.hpp)
const VOLUME_NAME_SIZE: usize = 0x10000;

/// A nul-terminated wide string: UTF-16 on Windows, UTF-32 elsewhere
type Wide = Vec<native::WCHAR>;

fn wide(text: &str) -> Wide {
    #[cfg(windows)]
    let units = text.encode_utf16();
    #[cfg(not(windows))]
    let units = text.chars().map(|c| c as u32 as native::WCHAR);
    units.chain(std::iter::once(0)).collect()
}

fn wide_path(path: &Path) -> Result<Wide, String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        Ok(path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect())
    }
    #[cfg(not(windows))]
    {
        path.to_str()
            .map(wide)
            .ok_or_else(|| EXTRACT_FAILED.to_string())
    }
}

/// The text before the first nul, if it is valid
// WCHAR is i32 on x64 Linux and u32 on ARM, where the cast changes nothing
#[allow(clippy::unnecessary_cast)]
fn from_wide(units: &[native::WCHAR]) -> Option<String> {
    let end = units
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(units.len());
    let units = &units[..end];
    #[cfg(windows)]
    {
        String::from_utf16(units).ok()
    }
    #[cfg(not(windows))]
    {
        units
            .iter()
            .map(|&unit| char::from_u32(unit as u32))
            .collect()
    }
}

/// A volume after the first: its name for UnRAR, and as text to tell it by
struct Volume {
    wide: Wide,
    name: String,
}

impl Volume {
    fn new(path: &Path) -> Result<Self, String> {
        Ok(Volume {
            wide: wide_path(path)?,
            name: path_key(path.to_str().ok_or(EXTRACT_FAILED)?),
        })
    }
}

/// A path as compared with the one UnRAR opened: Windows ignores case
fn path_key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_string()
    }
}

/// What UnRAR's callback answers with, and what it was asked
struct Session {
    password: Option<Wide>,
    password_asked: Cell<bool>,
    // The volumes after the first, in order
    volumes: Vec<Volume>,
    // Which of `volumes` comes next, for the archive open now
    next_volume: Cell<usize>,
    // The volume last given when UnRAR asked: asked again, it is not there
    volume_given: Cell<Option<usize>>,
    // A volume was missing, or UnRAR opened another file than the next one
    volume_failed: Cell<bool>,
    // Of what came out of the entry extracted now
    hasher: RefCell<Sha256>,
}

impl Session {
    fn new(password: Option<&str>, volumes: &[PathBuf]) -> Result<Self, String> {
        Ok(Session {
            password: password.map(wide),
            password_asked: Cell::new(false),
            volumes: volumes
                .iter()
                .map(|path| Volume::new(path))
                .collect::<Result<_, _>>()?,
            next_volume: Cell::new(0),
            volume_given: Cell::new(None),
            volume_failed: Cell::new(false),
            hasher: RefCell::default(),
        })
    }

    /// UnRAR found no file by the next volume's name: the next one listed is
    /// written into `buffer`. Not again for the same volume: UnRAR would ask
    /// forever for one it cannot open.
    fn give_volume(&self, buffer: *mut native::WCHAR) -> c_int {
        let next = self.next_volume.get();
        let volume = self.volumes.get(next);
        match volume {
            Some(volume)
                if self.volume_given.get() != Some(next)
                    && volume.wide.len() <= VOLUME_NAME_SIZE =>
            {
                // SAFETY: `buffer` holds VOLUME_NAME_SIZE characters, and the
                // name with its nul fits in it
                unsafe {
                    ptr::copy_nonoverlapping(volume.wide.as_ptr(), buffer, volume.wide.len());
                }
                self.volume_given.set(Some(next));
                1
            }
            _ => {
                self.volume_failed.set(true);
                -1
            }
        }
    }

    /// UnRAR opened `name` as the next volume: only the next one listed goes
    fn opened_volume(&self, name: *const native::WCHAR) -> c_int {
        // SAFETY: `name` is UnRAR's nul-terminated name of the volume, at
        // most VOLUME_NAME_SIZE characters with the nul
        let units = unsafe {
            let length = (0..VOLUME_NAME_SIZE)
                .find(|&index| *name.add(index) == 0)
                .unwrap_or(VOLUME_NAME_SIZE);
            std::slice::from_raw_parts(name, length)
        };
        let next = self.next_volume.get();
        let expected = self.volumes.get(next);
        match (from_wide(units), expected) {
            (Some(opened), Some(expected)) if path_key(&opened) == expected.name => {
                self.next_volume.set(next + 1);
                self.volume_given.set(None);
                1
            }
            _ => {
                self.volume_failed.set(true);
                -1
            }
        }
    }
}

/// UnRAR asks for the password and for the next volume through this, and
/// tells which volume it opened. It is called on the thread that called into
/// UnRAR, with the `Session` the archive was opened with as `user_data`.
extern "C" fn callback(
    message: native::UINT,
    user_data: native::LPARAM,
    p1: native::LPARAM,
    p2: native::LPARAM,
) -> c_int {
    // SAFETY: `user_data` is the address of the `Session` an `Archive` was
    // opened with, which outlives it (see `Archive`)
    let session = unsafe { &*(user_data as *const Session) };
    match message {
        native::UCM_NEEDPASSWORDW => {
            session.password_asked.set(true);
            let Some(password) = &session.password else {
                return -1;
            };
            // `p2` is the buffer's size in characters, nul included
            if password.len() > p2 as usize {
                return -1;
            }
            // SAFETY: `p1` points to a buffer of `p2` characters, and the
            // password with its nul fits in it
            unsafe {
                ptr::copy_nonoverlapping(
                    password.as_ptr(),
                    p1 as *mut native::WCHAR,
                    password.len(),
                );
            }
            1
        }
        // Only asked when the wide form gave nothing
        native::UCM_NEEDPASSWORD => -1,
        native::UCM_CHANGEVOLUMEW if p2 == native::RAR_VOL_ASK => {
            session.give_volume(p1 as *mut native::WCHAR)
        }
        native::UCM_CHANGEVOLUMEW => session.opened_volume(p1 as *const native::WCHAR),
        // `p2` bytes more came out of the archive, at `p1`
        native::UCM_PROCESSDATA => {
            if let (Ok(mut hasher), Ok(length)) =
                (session.hasher.try_borrow_mut(), usize::try_from(p2))
            {
                if p1 != 0 && length > 0 {
                    // SAFETY: UnRAR gives the address of `p2` bytes it just
                    // unpacked, which stay as they are through the call
                    hasher.update(unsafe { std::slice::from_raw_parts(p1 as *const u8, length) });
                }
            }
            work::add(u64::try_from(p2).unwrap_or(0));
            1
        }
        // The narrow forms: told right after the wide one, which decided.
        // Asked only when the wide form gave the name UnRAR had already
        // failed to open.
        native::UCM_CHANGEVOLUME if p2 == native::RAR_VOL_ASK => {
            session.volume_failed.set(true);
            -1
        }
        native::UCM_CHANGEVOLUME => 1,
        // A dictionary over 4 GB: more memory than unpacking a game needs
        native::UCM_LARGEDICT => -1,
        _ => 0,
    }
}

/// The error key for an UnRAR result code
fn error_of(code: c_int, session: &Session) -> String {
    if session.volume_failed.get() {
        return MISSING_PART.into();
    }
    let has_password = session.password.is_some();
    match code {
        native::ERAR_MISSING_PASSWORD => PASSWORD_REQUIRED,
        native::ERAR_BAD_PASSWORD => WRONG_PASSWORD,
        // RAR 4 has no password check: a wrong one makes data or names that
        // do not check out
        native::ERAR_BAD_DATA | native::ERAR_BAD_ARCHIVE
            if has_password && session.password_asked.get() =>
        {
            WRONG_PASSWORD
        }
        _ if !has_password && session.password_asked.get() => PASSWORD_REQUIRED,
        // Its text says to check the free space: UnRAR doesn't say why
        native::ERAR_ECREATE | native::ERAR_EWRITE => WRITE_FAILED,
        _ => EXTRACT_FAILED,
    }
    .into()
}

/// An open archive, closed when dropped. It holds on to the `Session` it
/// calls back with.
struct Archive<'a> {
    handle: *const native::Handle,
    session: &'a Session,
}

impl Drop for Archive<'_> {
    fn drop(&mut self) {
        // SAFETY: the handle came from RAROpenArchiveEx and is closed once
        unsafe {
            native::RARCloseArchive(self.handle);
        }
    }
}

/// One entry, as its header describes it
struct Entry {
    name: String,
    is_dir: bool,
    // A link or a copy of another entry, not a file of its own
    link: bool,
    // Once unpacked
    size: u64,
    // The permissions an archive made on Unix keeps
    unix_mode: Option<u32>,
}

impl<'a> Archive<'a> {
    /// Opens `input` to list (`RAR_OM_LIST`) or extract (`RAR_OM_EXTRACT`).
    /// A split archive opens only from its first volume, and only with the
    /// others listed in `session`.
    fn open(input: &Path, mode: c_uint, session: &'a Session) -> Result<Self, String> {
        // Each pass goes through the volumes from the start
        session.next_volume.set(0);
        session.volume_given.set(None);
        let name = wide_path(input)?;
        let mut data = native::OpenArchiveDataEx {
            archive_name: ptr::null(),
            archive_name_w: name.as_ptr(),
            open_mode: mode,
            open_result: 0,
            comment_buffer: ptr::null_mut(),
            comment_buffer_size: 0,
            comment_size: 0,
            comment_state: 0,
            flags: 0,
            callback: Some(callback),
            user_data: session as *const Session as native::LPARAM,
            op_flags: 0,
            comment_buffer_w: ptr::null_mut(),
            mark_of_the_web: ptr::null_mut(),
            reserved: [0; 23],
        };
        // UnRAR writes the result and flags into `data`, though the binding
        // takes a const pointer: it has to come from a mutable place
        let data_ptr = (&raw mut data).cast_const();
        // SAFETY: `data` and the name it points to live through the call;
        // UnRAR keeps the callback and `session`, which outlives the archive
        let handle = unsafe { native::RAROpenArchiveEx(data_ptr) };
        let (result, flags) = (data.open_result, data.flags);
        if handle.is_null() {
            return Err(error_of(result as c_int, session));
        }
        let archive = Archive { handle, session };
        if result != 0 as c_uint {
            return Err(error_of(result as c_int, session));
        }
        let split = flags & native::ROADF_VOLUME != 0;
        if split && (session.volumes.is_empty() || flags & native::ROADF_FIRSTVOLUME == 0) {
            return Err(MISSING_PART.into());
        }
        if !split && !session.volumes.is_empty() {
            return Err(NOT_SPLIT.into());
        }
        Ok(archive)
    }

    /// The next entry's header, or `None` at the end
    fn next(&self, header: &mut native::HeaderDataEx) -> Result<Option<Entry>, String> {
        // SAFETY: `header` is a whole HeaderDataEx; its pointers are null, so
        // UnRAR fills in only the struct itself
        let code = unsafe { native::RARReadHeaderEx(self.handle, header) };
        match code {
            native::ERAR_SUCCESS => {}
            native::ERAR_END_ARCHIVE => return Ok(None),
            code => return Err(error_of(code, self.session)),
        }
        let name = header.filename_w;
        let flags = header.flags;
        let (size_low, size_high) = (header.unp_size, header.unp_size_high);
        let (redirect, host, attributes) = (header.redir_type, header.host_os, header.file_attr);
        Ok(Some(Entry {
            name: from_wide(&name).ok_or_else(|| UNSAFE_PATH.to_string())?,
            is_dir: flags & native::RHDF_DIRECTORY != 0,
            link: redirect != 0,
            size: u64::from(size_high) << 32 | u64::from(size_low),
            unix_mode: (host == HOST_UNIX).then_some(attributes),
        }))
    }

    /// Goes past the entry whose header was just read
    fn skip(&self) -> Result<(), String> {
        self.process(native::RAR_SKIP, ptr::null())
    }

    /// Extracts the entry whose header was just read into exactly `file`.
    /// The file's hash.
    fn extract_to(&self, file: &Path) -> Result<String, String> {
        let name = wide_path(file)?;
        self.session.hasher.take();
        self.process(native::RAR_EXTRACT, name.as_ptr())?;
        Ok(sha256_hex(self.session.hasher.take()))
    }

    fn process(&self, operation: c_int, dest_name: *const native::WCHAR) -> Result<(), String> {
        // SAFETY: a header was read just before; `dest_name` is null or a
        // nul-terminated wide string that lives through the call
        let code =
            unsafe { native::RARProcessFileW(self.handle, operation, ptr::null(), dest_name) };
        if code == native::ERAR_SUCCESS {
            Ok(())
        } else {
            Err(error_of(code, self.session))
        }
    }
}

/// Unpacks a RAR archive into `dest`, as `extract_archive_into` describes.
/// `volumes` are the ones after `input` when it is split.
pub(super) fn extract_rar_into(
    input: &Path,
    volumes: &[PathBuf],
    root: &Path,
    dest: &Path,
    strip_root: bool,
    password: Option<&str>,
) -> Result<Unpacked, String> {
    let session = Session::new(password, volumes)?;
    let mut header = Box::<native::HeaderDataEx>::default();
    let (entries, size) = list_rar(input, &session, &mut header)?;
    let top = if strip_root {
        single_root_folder(entries)
    } else {
        None
    };
    let mut unpacked = Unpacked::default();
    work::begin(Phase::Unpacking, size);

    let archive = Archive::open(input, native::RAR_OM_EXTRACT, &session)?;
    while let Some(entry) = archive.next(&mut header)? {
        if entry.link {
            return Err(UNSAFE_PATH.into());
        }
        let mut segments = relative_segments(&entry.name)?;
        if let Some(top) = &top {
            if segments.first() != Some(top) {
                return Err(UNSAFE_PATH.into());
            }
            segments.remove(0);
        }
        let Some(name) = segments.pop() else {
            archive.skip()?;
            continue;
        };
        if entry.is_dir {
            segments.push(name);
            unpacked.folder(root, &confined_dir(root, dest, &segments)?);
            archive.skip()?;
            continue;
        }
        work::file(&name);
        let folder = confined_dir(root, dest, &segments)?;
        let destination = prepare_file(&folder, &name)?;
        let hash = archive.extract_to(&destination).inspect_err(|_| {
            // Half a file, or garbage from a wrong RAR 4 password
            let _ = std::fs::remove_file(&destination);
        })?;
        settle_file(&destination, entry.unix_mode);
        unpacked.file(root, &destination, hash);
    }
    Ok(unpacked)
}

/// The path of every entry and whether it is a folder
type Listing = Vec<(Vec<String>, bool)>;

/// What the archive holds, and how many bytes its files take once unpacked
fn list_rar(
    input: &Path,
    session: &Session,
    header: &mut native::HeaderDataEx,
) -> Result<(Listing, u64), String> {
    let archive = Archive::open(input, native::RAR_OM_LIST, session)?;
    let mut entries = Vec::new();
    let mut size = 0u64;
    while let Some(entry) = archive.next(header)? {
        size = size.saturating_add(entry.size);
        entries.push((relative_segments(&entry.name)?, entry.is_dir));
        archive.skip()?;
    }
    Ok((entries, size))
}

/// Gives an extracted file the permissions a zip entry gets: UnRAR takes
/// over the archive's own, but only being runnable (Unix) is kept, and a
/// read-only file (Windows) could not be updated later.
fn settle_file(path: &Path, unix_mode: Option<u32>) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644));
        if unix_mode.is_some_and(|mode| mode & 0o111 != 0) {
            let _ = crate::launch::utils::make_executable(path);
        }
    }
    #[cfg(windows)]
    {
        let _ = unix_mode;
        if let Ok(meta) = std::fs::metadata(path) {
            let mut permissions = meta.permissions();
            if permissions.readonly() {
                // Windows: clears the read-only attribute, nothing more
                #[allow(clippy::permissions_set_readonly_false)]
                permissions.set_readonly(false);
                let _ = std::fs::set_permissions(path, permissions);
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::files::{
        archive::{
            extract_archive_into, extract_split_archive_into, unpacked::tests::assert_tells_all,
        },
        confine::{instance_root, tests::scratch},
    };
    use std::{fs, path::PathBuf};

    const CRYPTED: &[u8] = include_bytes!("testdata/crypted.rar");
    const ENCRYPTED_NAMES: &[u8] = include_bytes!("testdata/encrypted-names.rar");
    const SOLID: &[u8] = include_bytes!("testdata/solid.rar");
    const VOLUME: &[u8] = include_bytes!("testdata/volume.part1.rar");
    // What the sample archives' .gitignore holds
    const GITIGNORE: &str = "target\nCargo.lock\n";

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = !0u32;
        for &byte in bytes {
            crc ^= byte as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ 0xEDB8_8320
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }

    /// A RAR 4 header: its CRC (low 16 bits of the CRC-32 of what follows)
    /// in front of `body`
    fn block(body: &[u8]) -> Vec<u8> {
        let mut out = (crc32(body) as u16).to_le_bytes().to_vec();
        out.extend_from_slice(body);
        out
    }

    enum Kind<'a> {
        File(&'a [u8]),
        Dir,
        // A Unix symbolic link to the given target
        Link(&'a str),
    }

    /// A RAR 4 archive with stored (uncompressed) entries
    fn rar4(entries: &[(&str, Kind)]) -> Vec<u8> {
        let mut out = b"Rar!\x1a\x07\x00".to_vec();
        // Main header: no flags, 13 bytes
        out.extend(block(&[0x73, 0, 0, 13, 0, 0, 0, 0, 0, 0, 0]));
        for (name, kind) in entries {
            let (data, flags, host, attributes): (&[u8], u16, u8, u32) = match kind {
                Kind::File(data) => (data, 0x8000, 2, 0x20),
                // A folder's dictionary bits are all set
                Kind::Dir => (&[], 0x80E0, 2, 0x10),
                Kind::Link(target) => (target.as_bytes(), 0x8000, 3, 0o120_777),
            };
            let header = FileHeader {
                flags,
                packed: data.len(),
                unpacked: data.len(),
                host,
                crc: crc32(data),
                attributes,
            };
            out.extend(header.block(name));
            out.extend_from_slice(data);
        }
        // End of archive
        out.extend(block(&[0x7B, 0x00, 0x40, 7, 0]));
        out
    }

    struct FileHeader {
        flags: u16,
        packed: usize,
        unpacked: usize,
        host: u8,
        crc: u32,
        attributes: u32,
    }

    impl FileHeader {
        fn block(&self, name: &str) -> Vec<u8> {
            let mut body = vec![0x74];
            body.extend(self.flags.to_le_bytes());
            body.extend((32 + name.len() as u16).to_le_bytes());
            body.extend((self.packed as u32).to_le_bytes());
            body.extend((self.unpacked as u32).to_le_bytes());
            body.push(self.host);
            body.extend(self.crc.to_le_bytes());
            body.extend(0x5821_0000u32.to_le_bytes()); // 2024-01-01
            body.push(20); // version 2.0 to unpack
            body.push(0x30); // stored
            body.extend((name.len() as u16).to_le_bytes());
            body.extend(self.attributes.to_le_bytes());
            body.extend(name.as_bytes());
            block(&body)
        }
    }

    /// A RAR 4 archive split into volumes, one stored file across them all.
    /// `new_numbering` names them `.part1.rar`, `.part2.rar`, otherwise
    /// `.rar`, `.r00`.
    pub(crate) fn rar4_volumes(
        name: &str,
        data: &[u8],
        count: usize,
        new_numbering: bool,
    ) -> Vec<Vec<u8>> {
        let pieces: Vec<&[u8]> = data.chunks(data.len().div_ceil(count)).collect();
        let last = pieces.len() - 1;
        pieces
            .iter()
            .enumerate()
            .map(|(index, piece)| {
                let mut out = b"Rar!\x1a\x07\x00".to_vec();
                // A volume, the first, named the new way
                let mut main = 0x0001u16;
                if index == 0 {
                    main |= 0x0100;
                }
                if new_numbering {
                    main |= 0x0010;
                }
                let [low, high] = main.to_le_bytes();
                out.extend(block(&[0x73, low, high, 13, 0, 0, 0, 0, 0, 0, 0]));
                // Goes on from the volume before, goes on in the next
                let mut flags = 0x8000u16;
                if index > 0 {
                    flags |= 0x0001;
                }
                if index < last {
                    flags |= 0x0002;
                }
                let header = FileHeader {
                    flags,
                    packed: piece.len(),
                    unpacked: data.len(),
                    host: 2,
                    // A piece's own CRC, and the whole file's in the last
                    crc: crc32(if index < last { piece } else { data }),
                    attributes: 0x20,
                };
                out.extend(header.block(name));
                out.extend_from_slice(piece);
                // End of this volume: another one follows
                let more = u8::from(index < last);
                out.extend(block(&[0x7B, more, 0x40, 7, 0]));
                out
            })
            .collect()
    }

    /// Writes volumes as `<stem>.part1.rar`... or `<stem>.rar`, `<stem>.r00`...
    /// in `folder`, returning their paths in order
    fn write_volumes(
        folder: &Path,
        stem: &str,
        volumes: &[Vec<u8>],
        new_numbering: bool,
    ) -> Vec<PathBuf> {
        volumes
            .iter()
            .enumerate()
            .map(|(index, volume)| {
                let name = match (new_numbering, index) {
                    (true, _) => format!("{stem}.part{}.rar", index + 1),
                    (false, 0) => format!("{stem}.rar"),
                    (false, _) => format!("{stem}.r{:02}", index - 1),
                };
                let path = folder.join(name);
                fs::write(&path, volume).unwrap();
                path
            })
            .collect()
    }

    // What the split archives' file holds: enough to span a few volumes
    pub(crate) fn content() -> Vec<u8> {
        (0..3000u32).flat_map(|n| n.to_le_bytes()).collect()
    }

    /// A folder for a test, with an instance folder in it and the archive
    /// written next to that
    fn setup(name: &str, archive: &[u8]) -> (PathBuf, PathBuf, PathBuf) {
        let dir = scratch(name);
        let instance = dir.join("instance");
        fs::create_dir_all(&instance).unwrap();
        let root = instance_root(instance.to_str().unwrap()).unwrap();
        let input = dir.join("archive.part");
        fs::write(&input, archive).unwrap();
        (dir, root, input)
    }

    #[test]
    fn unpacks_files_and_folders() {
        let archive = rar4(&[
            ("Game", Kind::Dir),
            ("Game\\Data", Kind::Dir),
            ("Game\\Data\\level.dat", Kind::File(b"level")),
            ("Game\\game.exe", Kind::File(b"exe")),
            ("Game\\Empty", Kind::Dir),
        ]);
        let (dir, root, input) = setup("rar-plain", &archive);
        let unpacked = extract_archive_into(&input, &root, &root, false, None).unwrap();
        assert_tells_all(&root, &unpacked);
        assert!(unpacked.folders.contains("Game/Empty"));
        assert_eq!(
            fs::read(root.join("Game/Data/level.dat")).unwrap(),
            b"level"
        );
        assert_eq!(fs::read(root.join("Game/game.exe")).unwrap(), b"exe");
        assert!(root.join("Game/Empty").is_dir());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn strip_root_leaves_out_the_top_folder() {
        let archive = rar4(&[
            ("Game", Kind::Dir),
            ("Game\\Data\\level.dat", Kind::File(b"level")),
            ("Game\\game.exe", Kind::File(b"exe")),
        ]);
        let (dir, root, input) = setup("rar-strip", &archive);
        let dest = root.join("bin");
        fs::create_dir(&dest).unwrap();
        extract_archive_into(&input, &root, &dest, true, None).unwrap();
        assert_eq!(fs::read(dest.join("Data/level.dat")).unwrap(), b"level");
        assert_eq!(fs::read(dest.join("game.exe")).unwrap(), b"exe");
        assert!(!dest.join("Game").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_entry_outside_the_folder_fails_the_archive() {
        for name in ["..\\escape.txt", "Game\\..\\..\\escape.txt", "\\escape.txt"] {
            let archive = rar4(&[
                ("Game\\ok.txt", Kind::File(b"ok")),
                (name, Kind::File(b"x")),
            ]);
            let (dir, root, input) = setup("rar-escape", &archive);
            assert_eq!(
                extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
                UNSAFE_PATH,
                "{name}"
            );
            assert!(!dir.join("escape.txt").exists(), "{name}");
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_drive_in_a_name_stays_inside_the_folder() {
        let archive = rar4(&[("C:\\escape.txt", Kind::File(b"x"))]);
        let (dir, root, input) = setup("rar-drive", &archive);
        let extracted = extract_archive_into(&input, &root, &root, false, None);
        // UnRAR turns a drive's colon into an underscore, but only on Windows
        if cfg!(windows) {
            extracted.unwrap();
            assert_eq!(fs::read(root.join("C_/escape.txt")).unwrap(), b"x");
        } else {
            assert_eq!(extracted.unwrap_err(), UNSAFE_PATH);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_link_fails_the_archive() {
        let archive = rar4(&[
            ("Game\\ok.txt", Kind::File(b"ok")),
            ("Game\\outside", Kind::Link("../../")),
        ]);
        let (dir, root, input) = setup("rar-link", &archive);
        assert_eq!(
            extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
            UNSAFE_PATH
        );
        assert!(fs::symlink_metadata(root.join("Game/outside")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rar_4_entries_open_with_their_password() {
        let (dir, root, input) = setup("rar4-password", CRYPTED);
        assert_eq!(
            extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
            PASSWORD_REQUIRED
        );
        assert_eq!(
            extract_archive_into(&input, &root, &root, false, Some("wrong")).unwrap_err(),
            WRONG_PASSWORD
        );
        // A wrong password's garbage is not left behind
        assert!(!root.join(".gitignore").exists());
        extract_archive_into(&input, &root, &root, false, Some("unrar")).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(".gitignore")).unwrap(),
            GITIGNORE
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rar_5_encrypted_names_open_with_their_password() {
        let (dir, root, input) = setup("rar5-password", ENCRYPTED_NAMES);
        assert_eq!(
            extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
            PASSWORD_REQUIRED
        );
        assert_eq!(
            extract_archive_into(&input, &root, &root, false, Some("wrong")).unwrap_err(),
            WRONG_PASSWORD
        );
        extract_archive_into(&input, &root, &root, false, Some("password")).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(".gitignore")).unwrap(),
            GITIGNORE
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_password_is_ignored_by_an_archive_without_one() {
        let (dir, root, input) = setup("rar5-solid", SOLID);
        extract_archive_into(&input, &root, &root, false, Some("unused")).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(".gitignore")).unwrap(),
            GITIGNORE
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_split_archive_without_its_other_volumes_fails() {
        let (dir, root, input) = setup("rar-split", VOLUME);
        assert_eq!(
            extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
            MISSING_PART
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_split_archive_unpacks_from_volumes_named_either_way() {
        for new_numbering in [true, false] {
            let dir = scratch("rar-volumes");
            let root = instance_root(dir.to_str().unwrap()).unwrap();
            let volumes = rar4_volumes("Game\\data.bin", &content(), 3, new_numbering);
            let paths = write_volumes(&root, "Game", &volumes, new_numbering);
            let (result, sent) = crate::download::work::tests::reports(|| {
                extract_split_archive_into(&paths[0], &paths[1..], &root, &root, false, None)
            });
            result.unwrap();
            let size = content().len() as u64;
            let end = ("unpacking".into(), "data.bin".into(), size, size);
            assert_eq!(sent.last(), Some(&end));
            assert_eq!(fs::read(root.join("Game/data.bin")).unwrap(), content());
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn volumes_may_have_any_names() {
        // As a download keeps them: UnRAR finds none by its own names
        let dir = scratch("rar-volume-names");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let staged = root.join("Game.rar.parts");
        fs::create_dir(&staged).unwrap();
        let paths: Vec<PathBuf> = rar4_volumes("Game\\data.bin", &content(), 3, true)
            .iter()
            .enumerate()
            .map(|(index, volume)| {
                let path = staged.join(format!("part{}", index + 1));
                fs::write(&path, volume).unwrap();
                path
            })
            .collect();
        let unpacked =
            extract_split_archive_into(&paths[0], &paths[1..], &root, &root, true, None).unwrap();
        // The parts are in the folder too, and none of the archive's files
        let hash = crate::download::checksum::sha256_file(&root.join("data.bin")).unwrap();
        assert_eq!(unpacked.files, [("data.bin".to_string(), hash)].into());
        // With strip_root, read through every volume twice
        assert_eq!(fs::read(root.join("data.bin")).unwrap(), content());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_volume_missing_or_out_of_place_fails() {
        let dir = scratch("rar-volume-missing");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let volumes = rar4_volumes("Game\\data.bin", &content(), 3, true);
        let paths = write_volumes(&root, "Game", &volumes, true);
        let unpack = |first: &PathBuf, rest: &[PathBuf]| {
            extract_split_archive_into(first, rest, &root, &root, false, None).unwrap_err()
        };
        // Not given at all
        assert_eq!(unpack(&paths[0], &[]), MISSING_PART);
        // The last one left out: UnRAR finds Game.part3.rar, which is not listed
        assert_eq!(unpack(&paths[0], &paths[1..2]), MISSING_PART);
        // Listed out of order
        assert_eq!(
            unpack(&paths[0], &[paths[2].clone(), paths[1].clone()]),
            MISSING_PART
        );
        // Not from the first one
        assert_eq!(unpack(&paths[1], &paths[2..]), MISSING_PART);
        // Gone from the disk
        fs::remove_file(&paths[2]).unwrap();
        assert_eq!(unpack(&paths[0], &paths[1..]), MISSING_PART);
        assert!(!root.join("Game/data.bin").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn another_file_by_a_volume_name_is_refused() {
        // UnRAR's own name for the next volume holds something else: the
        // volume listed is never asked for, and the other file fails it
        let dir = scratch("rar-volume-foreign");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let volumes = rar4_volumes("Game\\data.bin", &content(), 2, true);
        let paths = write_volumes(&root, "Game", &volumes, true);
        let elsewhere = root.join("second");
        fs::rename(&paths[1], &elsewhere).unwrap();
        fs::write(&paths[1], &volumes[0]).unwrap();
        assert_eq!(
            extract_split_archive_into(&paths[0], &[elsewhere], &root, &root, false, None)
                .unwrap_err(),
            MISSING_PART
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn volumes_for_an_archive_that_is_not_split_fail() {
        let dir = scratch("rar-not-split");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let whole = root.join("whole.rar");
        fs::write(&whole, rar4(&[("a.txt", Kind::File(b"a"))])).unwrap();
        let extra = root.join("extra");
        fs::write(&extra, b"x").unwrap();
        assert_eq!(
            extract_split_archive_into(
                &whole,
                std::slice::from_ref(&extra),
                &root,
                &root,
                false,
                None
            )
            .unwrap_err(),
            NOT_SPLIT
        );
        // Nor does a zip split
        let zip = root.join("whole.zip");
        fs::write(&zip, b"PK\x03\x04").unwrap();
        assert_eq!(
            extract_split_archive_into(&zip, &[extra], &root, &root, false, None).unwrap_err(),
            NOT_SPLIT
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_archive_fails() {
        let mut archive = rar4(&[("Game\\a.txt", Kind::File(b"abc"))]);
        let at = archive.len() - 9;
        archive[at] ^= 0xFF; // the stored data
        let (dir, root, input) = setup("rar-damaged", &archive);
        assert_eq!(
            extract_archive_into(&input, &root, &root, false, None).unwrap_err(),
            EXTRACT_FAILED
        );
        assert!(!root.join("Game/a.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
