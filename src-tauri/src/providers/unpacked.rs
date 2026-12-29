//! Tells an archive unpacked earlier whose files are all still there as it
//! brought them, so that verifying them or switching a choice doesn't
//! download it again.
//!
//! The archive is gone once it is unpacked, and its hash tells nothing of
//! what is on disk. So what it brought is kept, per download, in
//! `<app cache>/downloads/<hash of the download's id>.unpacked.json`: the
//! hash of every file, along with the archive's own and its address and ETag.
//! While every file has its hash, an archive whose checksum is the kept one
//! is not fetched, and one without a checksum only if its ETag changed (see
//! providers::unchanged). A file that is missing or was changed since, by a
//! patch or another download too, brings the whole archive again.
//!
//! A file of the player's that is put aside meanwhile (files::keep) is right
//! whatever it holds: it comes back over the archive's.

use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    download::checksum::{files_match, sha256_hex},
    files::{archive::Unpacked, keep::STASH},
    providers::unchanged::{write_record, Known},
};

/// What is asked of an archive: the same one, unpacked the same way
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Source {
    /// A hash of its address, which may hold a token
    address: String,
    strip_root: bool,
    /// It stays next to what it unpacked
    keep: bool,
}

impl Source {
    pub(crate) fn new(url: &reqwest::Url, strip_root: bool, keep: bool) -> Self {
        let mut hasher = Sha256::new();
        hasher.update(url.as_str().as_bytes());
        Self {
            address: sha256_hex(hasher),
            strip_root,
            keep,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct Record {
    source: Source,
    sha256: String,
    etag: Option<String>,
    files: BTreeMap<String, String>,
    folders: BTreeSet<String>,
}

/// The record of the download `id` in `folder`. The same whichever version
/// of the archive it brings, so an update's replaces the one before.
pub(crate) fn record_path(folder: &Path, id: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(id.as_bytes());
    folder.join(format!("{}.unpacked.json", sha256_hex(hasher)))
}

/// Whether what the archive brought is all in `root` still. `expected` is the
/// hash the archive has to have; without one it has to be from the same
/// address, and the server is then asked about the ETag. Reads every file.
pub(crate) fn known(
    record: &Path,
    root: &Path,
    source: &Source,
    expected: Option<&str>,
) -> Option<Known> {
    let text = std::fs::read(record).ok()?;
    let record: Record = serde_json::from_slice(&text).ok()?;
    let same = (record.source.strip_root, record.source.keep) == (source.strip_root, source.keep)
        && match expected {
            Some(hash) => record.sha256 == hash,
            None => record.etag.is_some() && record.source.address == source.address,
        };
    if !same || !record.folders.iter().all(|path| root.join(path).is_dir()) {
        return None;
    }
    let aside = root.join(STASH);
    let files = record
        .files
        .into_iter()
        .filter(|(path, _)| std::fs::symlink_metadata(aside.join(path)).is_err())
        .collect();
    Some(Known {
        bytes: files_match(root, &files)?,
        etag: record.etag.unwrap_or_default(),
    })
}

/// Keeps what the archive with the hash `sha256` brought. Failing only means
/// that it is fetched again.
pub(crate) fn remember(
    record: &Path,
    source: Source,
    sha256: String,
    etag: Option<String>,
    unpacked: Unpacked,
) {
    if unpacked.more {
        let _ = std::fs::remove_file(record);
        return;
    }
    let Unpacked { files, folders, .. } = unpacked;
    let kept = Record {
        source,
        sha256,
        etag,
        files,
        folders,
    };
    if let Err(error) = write_record(record, &kept) {
        eprintln!("Not remembering what an archive unpacked: {error}");
        // The one there is of an earlier archive
        let _ = std::fs::remove_file(record);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::{instance_root, tests::scratch};

    // SHA-256 of "a"
    const A: &str = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb";

    #[test]
    fn an_archive_is_known_while_all_it_brought_is_there() {
        let dir = scratch("unpacked");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        let record = record_path(&dir.join("cache"), "id");
        let url = |url: &str| reqwest::Url::parse(url).unwrap();
        let source = Source::new(&url("https://example.com/a.zip"), false, false);
        let ask = |source: &Source, hash| known(&record, &root, source, hash);
        let brought = |more| Unpacked {
            files: BTreeMap::from([("bin/a".into(), A.into()), ("cfg".into(), A.into())]),
            folders: BTreeSet::from(["empty".into()]),
            more,
        };
        let etag = || Some("\"1\"".to_string());
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::fs::create_dir_all(root.join("empty")).unwrap();
        std::fs::write(root.join("bin/a"), "a").unwrap();
        std::fs::write(root.join("cfg"), "a").unwrap();
        assert_eq!(ask(&source, Some("h")), None);

        remember(&record, source.clone(), "h".into(), etag(), brought(false));
        let found = ask(&source, Some("h")).unwrap();
        assert_eq!((found.bytes, found.etag.as_str()), (2, "\"1\""));
        // Another archive, or unpacked another way
        assert_eq!(ask(&source, Some("other")), None);
        let stripped = Source::new(&url("https://example.com/a.zip"), true, false);
        assert_eq!(ask(&stripped, Some("h")), None);
        // Without a checksum only its own address's ETag tells
        let elsewhere = Source::new(&url("https://example.com/b.zip"), false, false);
        assert!(ask(&source, None).is_some());
        assert_eq!(ask(&elsewhere, None), None);
        assert!(ask(&elsewhere, Some("h")).is_some());

        // The player's, put aside for now
        let aside = root.join(STASH);
        std::fs::create_dir_all(&aside).unwrap();
        std::fs::rename(root.join("cfg"), aside.join("cfg")).unwrap();
        std::fs::write(aside.join("cfg"), "mine").unwrap();
        assert!(ask(&source, Some("h")).is_some());
        std::fs::remove_file(aside.join("cfg")).unwrap();
        assert_eq!(ask(&source, Some("h")), None);
        std::fs::write(root.join("cfg"), "a").unwrap();

        std::fs::remove_dir(root.join("empty")).unwrap();
        assert_eq!(ask(&source, Some("h")), None);
        std::fs::create_dir(root.join("empty")).unwrap();
        std::fs::write(root.join("bin/a"), "b").unwrap();
        assert_eq!(ask(&source, Some("h")), None);
        std::fs::write(root.join("bin/a"), "a").unwrap();
        assert!(ask(&source, Some("h")).is_some());

        // What can't all be told is forgotten
        remember(&record, source.clone(), "h".into(), etag(), brought(true));
        assert_eq!(ask(&source, Some("h")), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
