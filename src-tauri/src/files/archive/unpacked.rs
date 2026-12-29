//! What an archive put into the instance folder, hashed as it was written:
//! reading it all again for that would take as long as unpacking did.

use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, Read},
    path::Path,
};

use sha2::{Digest, Sha256};

use crate::download::checksum::sha256_hex;

/// The files and folders an archive brought, by their paths from the
/// instance folder with "/" slashes
#[derive(Debug, Default, PartialEq)]
pub struct Unpacked {
    /// Each file's SHA-256 hash
    pub files: BTreeMap<String, String>,
    /// The folders the archive lists itself: one may have nothing in it
    pub folders: BTreeSet<String>,
    /// It also brought something these can't tell, such as a link
    pub more: bool,
}

/// `path` from `root`, or `None` when it isn't in it or isn't text
pub(crate) fn relative(root: &Path, path: &Path) -> Option<String> {
    let path = path.strip_prefix(root).ok()?.to_str()?;
    Some(if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.to_string()
    })
}

impl Unpacked {
    pub fn file(&mut self, root: &Path, path: &Path, hash: String) {
        match relative(root, path) {
            Some(path) => {
                self.files.insert(path, hash);
            }
            None => self.more = true,
        }
    }

    pub(super) fn folder(&mut self, root: &Path, path: &Path) {
        match relative(root, path) {
            Some(path) => {
                self.folders.insert(path);
            }
            None => self.more = true,
        }
    }
}

/// Hashes what is read through it
pub(super) struct Hashed<R> {
    inner: R,
    hasher: Sha256,
}

impl<R> Hashed<R> {
    pub(super) fn new(inner: R) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
        }
    }

    pub(super) fn hash(self) -> String {
        sha256_hex(self.hasher)
    }
}

impl<R: Read> Read for Hashed<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buffer)?;
        self.hasher.update(&buffer[..read]);
        Ok(read)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::download::checksum::sha256_file;

    fn hashes(root: &Path, dir: &Path, found: &mut BTreeMap<String, String>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                hashes(root, &path, found);
            } else {
                let hash = sha256_file(&path).unwrap();
                found.insert(relative(root, &path).unwrap(), hash);
            }
        }
    }

    /// `unpacked` lists what is in `root`, each file with the hash it has
    pub(crate) fn assert_tells_all(root: &Path, unpacked: &Unpacked) {
        let mut found = BTreeMap::new();
        hashes(root, root, &mut found);
        assert!(!found.is_empty());
        assert_eq!(unpacked.files, found);
        assert!(!unpacked.more);
    }
}
