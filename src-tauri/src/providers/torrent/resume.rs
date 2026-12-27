//! What a stopped torrent download had, so the next one goes on without
//! checking every file again.
//!
//! librqbit can trust a saved list of the pieces a torrent has (it still
//! checks a sample of them), but forgets it once the torrent is taken out of
//! the client. So the launcher keeps its own copy when a download stops, with
//! the size and time of every file, and hands it back when the same torrent
//! goes into the same folder. Any file changed since: the note is not used,
//! and the client checks everything as it does for a new torrent.

use std::{
    ops::Range,
    path::{Path, PathBuf},
    sync::Arc,
    time::UNIX_EPOCH,
};

use librqbit::{api::TorrentIdOrHash, dht::Id20, Api, ManagedTorrent, Session};
use serde::{Deserialize, Serialize};

use super::metadata::TorrentFile;

/// A file's size and when it was written; `None` when it isn't there
type Stamp = Option<(u64, u64)>;

#[derive(Serialize, Deserialize)]
struct Note {
    folder: PathBuf,
    /// In the torrent's order
    files: Vec<Stamp>,
    /// One bit for each piece, the first in the highest bit
    pieces: Vec<u8>,
}

/// The pieces a torrent has, and which of them each file is in
pub(super) struct Pieces {
    have: Vec<u8>,
    of_files: Vec<Range<u32>>,
}

/// Where the client keeps its own state, in its folder `scratch`. Emptied
/// before each start (see client::start_session).
pub(super) fn session_dir(scratch: &Path) -> PathBuf {
    scratch.join("session")
}

fn note_path(scratch: &Path, info_hash: Id20) -> PathBuf {
    scratch.join("resume").join(format!("{info_hash:?}.json"))
}

fn stamps(folder: &Path, files: &[Option<TorrentFile>]) -> Vec<Stamp> {
    files
        .iter()
        .map(|file| {
            let path = folder.join(file.as_ref()?.segments.iter().collect::<PathBuf>());
            let meta = std::fs::symlink_metadata(path).ok()?;
            let written = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
            Some((meta.len(), u64::try_from(written.as_nanos()).ok()?))
        })
        .collect()
}

/// The pieces the torrent `handle` has now; `None` while it is still being
/// checked
pub(super) fn pieces(session: &Arc<Session>, handle: &ManagedTorrent) -> Option<Pieces> {
    let api = Api::new(Arc::clone(session), None);
    let (have, _) = api.api_dump_haves(TorrentIdOrHash::Id(handle.id())).ok()?;
    let metadata = handle.metadata.load_full()?;
    Some(Pieces {
        have: have.as_raw_slice().to_vec(),
        of_files: metadata
            .file_infos
            .iter()
            .map(|file| file.piece_range.clone())
            .collect(),
    })
}

/// Notes what the stopped torrent has. Call it once its files are closed and
/// its placeholders gone: a piece partly in a file that isn't there is not
/// whole any more.
pub(super) fn save(
    scratch: &Path,
    info_hash: Id20,
    folder: &Path,
    files: &[Option<TorrentFile>],
    pieces: Pieces,
) {
    let stamps = stamps(folder, files);
    let mut have = pieces.have;
    for ((file, stamp), range) in files.iter().zip(&stamps).zip(pieces.of_files) {
        if file.is_some() && stamp.is_none() {
            clear(&mut have, range);
        }
    }
    let note = Note {
        folder: folder.to_path_buf(),
        files: stamps,
        pieces: have,
    };
    let path = note_path(scratch, info_hash);
    let saved = serde_json::to_vec(&note)
        .map_err(std::io::Error::from)
        .and_then(|json| {
            std::fs::create_dir_all(scratch.join("resume"))?;
            std::fs::write(&path, json)
        });
    if let Err(error) = saved {
        eprintln!("Noting what the torrent has failed: {error}");
        // An older note could be left, or half of this one
        let _ = std::fs::remove_file(&path);
    }
}

fn clear(have: &mut [u8], range: Range<u32>) {
    for piece in range {
        if let Some(byte) = have.get_mut(piece as usize / 8) {
            *byte &= !(0x80 >> (piece % 8));
        }
    }
}

/// Gives the client the note of a torrent about to be added, when its files
/// are still as the note has them. Returns whether it did.
pub(super) fn offer(
    scratch: &Path,
    info_hash: Id20,
    folder: &Path,
    files: &[Option<TorrentFile>],
) -> bool {
    let given = session_dir(scratch).join(format!("{info_hash:?}.bitv"));
    let note = std::fs::read(note_path(scratch, info_hash))
        .ok()
        .and_then(|json| serde_json::from_slice::<Note>(&json).ok())
        .filter(|note| note.folder == folder && note.files == stamps(folder, files));
    let offered = note.is_some_and(|note| std::fs::write(&given, note.pieces).is_ok());
    if !offered {
        let _ = std::fs::remove_file(&given);
    }
    offered
}

/// Drops the note of a torrent that finished or failed
pub(super) fn forget(scratch: &Path, info_hash: Id20) {
    let _ = std::fs::remove_file(note_path(scratch, info_hash));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn file(name: &str) -> Option<TorrentFile> {
        Some(TorrentFile {
            segments: vec![name.to_string()],
            len: 4,
            selected: true,
        })
    }

    #[test]
    fn a_note_is_offered_only_while_the_files_stay_as_they_were() {
        let dir = scratch("torrent-resume-note");
        let folder = dir.join("game");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::create_dir_all(session_dir(&dir)).unwrap();
        std::fs::write(folder.join("a"), b"aaaa").unwrap();
        std::fs::write(folder.join("b"), b"bbbb").unwrap();
        // The last one was left out of the download
        let files = [file("a"), file("b"), file("left-out")];
        let hash = Id20::new([7; 20]);
        assert!(!offer(&dir, hash, &folder, &files));

        let pieces = Pieces {
            have: vec![0b1111_1111, 0b1100_0000],
            of_files: vec![0..4, 3..8, 7..10],
        };
        save(&dir, hash, &folder, &files, pieces);
        assert!(offer(&dir, hash, &folder, &files));
        // Without the pieces that need the file left out
        let given = session_dir(&dir).join(format!("{hash:?}.bitv"));
        assert_eq!(std::fs::read(&given).unwrap(), [0b1111_1110, 0]);

        // Another folder, then a changed file: everything is checked
        assert!(!offer(&dir, hash, &dir, &files));
        assert!(!given.exists());
        std::fs::write(folder.join("b"), b"changed").unwrap();
        assert!(!offer(&dir, hash, &folder, &files));

        std::fs::write(folder.join("b"), b"bbbb").unwrap();
        forget(&dir, hash);
        assert!(!offer(&dir, hash, &folder, &files));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
