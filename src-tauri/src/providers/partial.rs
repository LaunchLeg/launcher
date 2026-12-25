//! What is there of a file that a stopped download brought in pieces (see
//! providers::ranges), so that the next try fetches only the rest.
//!
//! The `.part` file has its full size from the start, so its size tells
//! nothing. A record of its own, in
//! `<app cache>/downloads/<hash of the download's id>.partial.json`, says
//! which version of the file the pieces are from and how far each one got.
//! It only ever claims bytes that are on the disk already.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::{download::checksum::sha256_hex, error::CommandError, registry::assets::write_whole};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Partial {
    /// The unfinished file
    pub part: PathBuf,
    /// Its tag on the server, or when it last changed there
    pub version: String,
    pub size: u64,
    /// How large each piece is, the last one aside
    pub piece: u64,
    /// How many bytes of each piece are there, from its start
    pub reached: Vec<u64>,
}

impl Partial {
    /// One of which nothing is there yet
    pub(crate) fn new(part: &Path, version: String, size: u64, piece: u64) -> Self {
        Self {
            part: part.to_path_buf(),
            version,
            size,
            piece,
            reached: vec![0; size.div_ceil(piece) as usize],
        }
    }

    /// Where a piece starts and ends in the file
    pub(crate) fn bounds(&self, index: usize) -> (u64, u64) {
        let start = index as u64 * self.piece;
        (start, (start + self.piece).min(self.size))
    }

    pub(crate) fn bytes(&self) -> u64 {
        self.reached.iter().sum()
    }

    /// Takes over what `record` says is there, when it is about the same
    /// version of the same file, and the file is still there
    pub(crate) fn resume(&mut self, record: &Path) -> bool {
        let Some(saved) = read(record) else {
            return false;
        };
        let same = Self {
            reached: self.reached.clone(),
            ..saved.clone()
        } == *self;
        let fits = saved.reached.len() == self.reached.len()
            && saved.reached.iter().enumerate().all(|(index, reached)| {
                let (start, end) = self.bounds(index);
                *reached <= end - start
            });
        let there = std::fs::symlink_metadata(&self.part)
            .is_ok_and(|meta| meta.is_file() && meta.len() == self.size);
        if same && fits && there {
            self.reached = saved.reached;
        }
        same && fits && there
    }

    /// Writes the record, once the bytes it claims are on the disk: a power
    /// cut must not leave a record of bytes that were never written
    pub(crate) fn save(&self, record: &Path) -> std::io::Result<()> {
        std::fs::OpenOptions::new()
            .write(true)
            .open(&self.part)?
            .sync_data()?;
        if let Some(folder) = record.parent() {
            std::fs::create_dir_all(folder)?;
        }
        write_whole(record, &serde_json::to_vec(self)?)
    }
}

fn read(record: &Path) -> Option<Partial> {
    serde_json::from_slice(&std::fs::read(record).ok()?).ok()
}

/// The record of the download `id`. Named after a hash: an id holds a folder
/// and an address.
pub(crate) fn record_path(folder: &Path, id: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(id.as_bytes());
    folder.join(format!("{}.partial.json", sha256_hex(hasher)))
}

/// Forgets what is there, before `part` is written from its start. What the
/// download left under another name in the same folder goes.
pub(crate) fn start_over(record: &Path, part: &Path) {
    if let Some(saved) = read(record) {
        if saved.part != part && saved.part.parent() == part.parent() {
            remove_part(&saved.part);
        }
    }
    let _ = std::fs::remove_file(record);
}

/// Removes the unfinished file of a download that stopped, unless `record`
/// says that the next try goes on from it
pub(crate) fn clear(part: &Path, record: Option<&Path>) {
    if !record.is_some_and(Path::exists) {
        let _ = std::fs::remove_file(part);
    }
}

fn remove_part(part: &Path) {
    if part
        .extension()
        .is_some_and(|extension| extension == "part")
    {
        let _ = std::fs::remove_file(part);
    }
}

/// Removes the record and the file it is about, when that is in `dir`
fn discard(record: &Path, dir: &Path) {
    if let (Some(saved), Ok(root)) = (read(record), std::fs::canonicalize(dir)) {
        let folder = saved.part.parent().map(std::fs::canonicalize);
        if folder.is_some_and(|folder| folder.is_ok_and(|folder| folder.starts_with(root))) {
            remove_part(&saved.part);
        }
    }
    let _ = std::fs::remove_file(record);
}

/// Removes what a stopped `download_file` with this id left in `dir` to go on
/// from, once it won't
#[tauri::command]
pub async fn discard_partial(
    app: tauri::AppHandle,
    download_id: String,
    dir: String,
) -> Result<(), CommandError> {
    let Ok(cache) = app.path().app_cache_dir() else {
        return Ok(());
    };
    let record = record_path(&cache.join("downloads"), &download_id);
    if record.exists() {
        // A seeding torrent's files must not change under it (providers::torrent::seed)
        crate::providers::torrent::seed::stop_in(&app, &dir).await;
        discard(&record, Path::new(&dir));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn partial(part: &Path, version: &str) -> Partial {
        Partial::new(part, version.into(), 25, 10)
    }

    #[test]
    fn goes_on_only_from_the_same_file() {
        let dir = scratch("partial-same");
        let (part, record) = (dir.join("a.part"), dir.join("cache/a.partial.json"));
        std::fs::write(&part, [0; 25]).unwrap();
        let mut saved = partial(&part, "\"1\"");
        assert!(!saved.resume(&record));
        saved.reached = vec![10, 3, 5];
        saved.save(&record).unwrap();

        let mut next = partial(&part, "\"1\"");
        assert!(next.resume(&record));
        assert_eq!((next.bytes(), &next), (18, &saved));
        // Another version, another file, other pieces
        let mut others = [
            partial(&part, "\"2\""),
            partial(&dir.join("b.part"), "\"1\""),
            Partial::new(&part, "\"1\"".into(), 25, 5),
        ];
        assert!(others.iter_mut().all(|other| !other.resume(&record)));
        // More than a piece holds
        saved.reached = vec![10, 3, 6];
        saved.save(&record).unwrap();
        assert!(!partial(&part, "\"1\"").resume(&record));
        // Cut short on disk
        std::fs::write(&part, [0; 24]).unwrap();
        assert!(!partial(&part, "\"1\"").resume(&record));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn discards_only_inside_the_folder() {
        let dir = scratch("partial-discard");
        let (game, record) = (dir.join("game"), dir.join("a.partial.json"));
        std::fs::create_dir(&game).unwrap();
        for (part, goes) in [(game.join("a.part"), true), (dir.join("b.part"), false)] {
            std::fs::write(&part, [0; 25]).unwrap();
            partial(&part, "1").save(&record).unwrap();
            discard(&record, &game);
            assert_eq!(part.exists(), !goes);
            assert!(!record.exists());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
