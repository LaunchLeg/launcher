//! Which computer a backup was made on: several may keep theirs in one
//! synced folder.

use std::{fs, path::Path};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Stays on this computer: it is in the folder for local data, and not part
/// of the settings the player can copy to another
const FILE: &str = "computer-id";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Computer {
    pub id: String,
    /// What its user called it, to tell it by
    pub name: String,
}

/// An id nobody else has: what differs between two computers, and the moment
fn new_id(name: &str) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let random = std::hash::BuildHasher::hash_one(&std::hash::RandomState::new(), now);
    Sha256::digest(format!("{name}/{now}/{random}"))
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// This computer, with its id in `dir`, made the first time. None when it
/// can't be kept: a new one each time would make its own backups another's.
pub fn this_computer(dir: &Path) -> Option<Computer> {
    let name = sysinfo::System::host_name().unwrap_or_default();
    let path = dir.join(FILE);
    let saved = fs::read_to_string(&path).unwrap_or_default();
    let saved = saved.trim();
    let id = if saved.len() == 32 && saved.chars().all(|c| c.is_ascii_hexdigit()) {
        saved.to_string()
    } else {
        let id = new_id(&name);
        fs::create_dir_all(dir)
            .and_then(|()| fs::write(&path, &id))
            .ok()?;
        id
    };
    Some(Computer { id, name })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    #[test]
    fn keeps_its_id() {
        let dir = scratch("computer-id");
        let first = this_computer(&dir).unwrap();
        assert_eq!(this_computer(&dir).unwrap(), first);
        fs::remove_file(dir.join(FILE)).unwrap();
        assert_ne!(this_computer(&dir).unwrap().id, first.id);
        fs::remove_dir_all(dir).unwrap();
    }
}
