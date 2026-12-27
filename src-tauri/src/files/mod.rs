//! Working with files a registry names, whatever brought them: keeping its
//! paths inside the instance folder, unpacking archives, picking files
//! by a registry's list, keeping the player's files, and moving a game's
//! folder.

pub mod archive;
pub mod confine;
pub mod disk;
pub mod filter;
pub mod keep;
pub mod relocate;
pub mod rules;
pub mod saves;
pub mod usage;

/// The folder of an instance the originals of the files patches change are
/// kept in (patches::backup)
pub const BACKUP: &str = ".launcher-backup";

/// Whether a path from the instance folder is one of the launcher's own
/// folders there, or in one: no registry's list reaches into them
pub fn is_launcher_path(path: &str) -> bool {
    path.split(['/', '\\'])
        .find(|segment| !segment.is_empty() && *segment != ".")
        .is_some_and(|first| {
            // Windows drops trailing dots and spaces
            let first = first.trim_end_matches([' ', '.']);
            [keep::STASH, BACKUP]
                .iter()
                .any(|own| first.eq_ignore_ascii_case(own))
        })
}
