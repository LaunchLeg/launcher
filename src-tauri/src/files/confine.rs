//! Keeping file operations a registry asks for inside the instance folder.
//!
//! Registries are third-party data. Every path they give is split here on
//! both slashes (so `..` is caught on every system), and each folder on the
//! way is resolved before anything is created in it, so a symlink or junction
//! in the instance folder cannot lead a write outside of it.

use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub const UNSAFE_PATH: &str = "errors.download.unsafe_path";
pub const CREATE_DIR_FAILED: &str = "errors.download.create_install_dir_failed";

/// The segments of a path relative to the instance folder. `.` and empty
/// segments are dropped, so `""` and `"./"` are the folder itself. Refuses
/// absolute paths, drives, `..` and names Windows would read as something
/// else (a `:` stream or drive, a name made only of dots).
pub fn relative_segments(path: &str) -> Result<Vec<String>, String> {
    let path = path.trim();
    if path.starts_with('/') || path.starts_with('\\') {
        return Err(UNSAFE_PATH.into());
    }
    let mut segments = Vec::new();
    for segment in path.split(['/', '\\']) {
        if segment.is_empty() || segment == "." {
            continue;
        }
        // Windows drops trailing dots and spaces, so ".. " is ".." there
        let bare = segment.trim_end_matches([' ', '.']);
        if bare.is_empty()
            || segment.contains(':')
            || segment.contains('\0')
            || segment != segment.trim_start()
        {
            return Err(UNSAFE_PATH.into());
        }
        segments.push(segment.to_string());
    }
    Ok(segments)
}

/// A single file name, such as one taken from a URL
pub fn is_plain_name(name: &str) -> bool {
    relative_segments(name).is_ok_and(|segments| segments.len() == 1 && segments[0] == name)
}

/// The instance folder, created when missing, as its canonical path: the one
/// every other path is compared to.
pub fn instance_root(dir: &str) -> Result<PathBuf, String> {
    let dir = Path::new(dir);
    fs::create_dir_all(dir).map_err(|_| CREATE_DIR_FAILED.to_string())?;
    fs::canonicalize(dir).map_err(|_| CREATE_DIR_FAILED.to_string())
}

/// `path` resolved, when it is inside `root` (both canonical)
fn resolve_inside(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let resolved = fs::canonicalize(path).map_err(|_| UNSAFE_PATH.to_string())?;
    if resolved.starts_with(root) {
        Ok(resolved)
    } else {
        Err(UNSAFE_PATH.into())
    }
}

/// The folder `segments` names under `base`, created step by step. `root` is
/// the canonical instance folder and `base` a canonical folder inside it.
/// Every folder that already exists is resolved first and has to stay inside
/// `root`, so nothing is ever created through a link that points out.
pub fn confined_dir(root: &Path, base: &Path, segments: &[String]) -> Result<PathBuf, String> {
    let mut current = resolve_inside(root, base)?;
    for segment in segments {
        let next = current.join(segment);
        match fs::symlink_metadata(&next) {
            Ok(_) => {
                let resolved = resolve_inside(root, &next)?;
                if !resolved.is_dir() {
                    return Err(UNSAFE_PATH.into());
                }
                current = resolved;
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {
                fs::create_dir(&next).map_err(|_| CREATE_DIR_FAILED.to_string())?;
                current = resolve_inside(root, &next)?;
            }
            Err(_) => return Err(CREATE_DIR_FAILED.into()),
        }
    }
    Ok(current)
}

/// The file `path` (relative to `root`, the canonical instance folder) names,
/// resolved, when it is there; `None` when it is not. Nothing is created on
/// the way. A file that resolves outside `root`, through a link or junction,
/// and a folder at that path are refused.
pub fn existing_file(root: &Path, path: &str) -> Result<Option<PathBuf>, String> {
    let segments = relative_segments(path)?;
    if segments.is_empty() {
        return Err(UNSAFE_PATH.into());
    }
    let mut joined = root.to_path_buf();
    joined.extend(&segments);
    match fs::symlink_metadata(&joined) {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(UNSAFE_PATH.into()),
    }
    let resolved = resolve_inside(root, &joined)?;
    if !resolved.is_file() {
        return Err(UNSAFE_PATH.into());
    }
    Ok(Some(resolved))
}

/// A file named `name` in `dir` (a folder `confined_dir` returned), ready to
/// be written. A link already there is removed rather than written through;
/// a folder there is refused.
pub fn prepare_file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !is_plain_name(name) {
        return Err(UNSAFE_PATH.into());
    }
    let path = dir.join(name);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            remove_link(&path).map_err(|_| UNSAFE_PATH.to_string())?;
        }
        Ok(meta) if meta.is_dir() => return Err(UNSAFE_PATH.into()),
        _ => {}
    }
    // What a mod's download writes is recorded as the mod's
    crate::mods::files::note(&path);
    Ok(path)
}

/// Removes a link itself, never what it points to. On Windows a link to a
/// folder is removed as a folder.
pub fn remove_link(path: &Path) -> std::io::Result<()> {
    fs::remove_file(path).or_else(|error| fs::remove_dir(path).map_err(|_| error))
}

/// A canonical path without Windows' `\\?\` prefix when it is a plain drive
/// path, for tools that do not expect it.
pub fn display_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            let bytes = rest.as_bytes();
            if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && &bytes[1..3] == b":\\" {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A fresh empty folder for one test
    pub fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("launchleg-test-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn splits_on_both_slashes() {
        assert_eq!(relative_segments("a/b\\c").unwrap(), ["a", "b", "c"]);
        assert_eq!(relative_segments("./mods/").unwrap(), ["mods"]);
        assert!(relative_segments("").unwrap().is_empty());
    }

    #[test]
    fn refuses_paths_that_leave() {
        for path in [
            "..",
            "a/../b",
            "a\\..\\b",
            "a/.. /b",
            "a/.../b",
            "/etc/passwd",
            "\\Windows",
            "C:\\Windows",
            "C:file",
            "file.txt:stream",
            " ../x",
        ] {
            assert!(relative_segments(path).is_err(), "{path} was accepted");
        }
    }

    #[test]
    fn creates_folders_inside() {
        let dir = scratch("confine-create");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        let made = confined_dir(&root, &root, &relative_segments("a/b").unwrap()).unwrap();
        assert!(made.is_dir());
        assert!(made.starts_with(&root));
        let file = prepare_file(&made, "x.dll").unwrap();
        assert_eq!(file, made.join("x.dll"));
        assert!(prepare_file(&made, "../x.dll").is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finds_existing_files_only() {
        let dir = scratch("confine-existing");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        fs::create_dir_all(root.join("a")).unwrap();
        fs::write(root.join("a/b.dll"), "x").unwrap();
        assert_eq!(
            existing_file(&root, "a\\b.dll").unwrap(),
            Some(fs::canonicalize(root.join("a/b.dll")).unwrap())
        );
        assert_eq!(existing_file(&root, "a/missing.dll").unwrap(), None);
        assert!(!root.join("missing").exists());
        // A folder, the folder itself and paths that leave are refused
        assert!(existing_file(&root, "a").is_err());
        assert!(existing_file(&root, "").is_err());
        assert!(existing_file(&root, "../b.dll").is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    /// A junction at `link` to `target`: a link Windows makes without extra rights
    #[cfg(windows)]
    pub fn junction(link: &Path, target: &Path) {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            // cmd reads a forward slash as the start of a switch
            .arg(link.to_string_lossy().replace('/', "\\"))
            .arg(target.to_string_lossy().replace('/', "\\"))
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J failed");
    }

    #[cfg(windows)]
    #[test]
    fn refuses_junctions_that_point_out() {
        let dir = scratch("confine-junction");
        let outside = scratch("confine-junction-outside");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        junction(&root.join("escape"), &outside);
        assert!(confined_dir(&root, &root, &relative_segments("escape/sub").unwrap()).is_err());
        assert!(!outside.join("sub").exists());
        fs::remove_dir(root.join("escape")).unwrap();
        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_links_that_point_out() {
        let dir = scratch("confine-link");
        let outside = scratch("confine-link-outside");
        let root = instance_root(dir.join("instance").to_str().unwrap()).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("escape")).unwrap();
        assert!(confined_dir(&root, &root, &relative_segments("escape/sub").unwrap()).is_err());
        assert!(!outside.join("sub").exists());

        // A link to a file outside is replaced, not written through
        std::fs::write(outside.join("target"), "keep").unwrap();
        std::os::unix::fs::symlink(outside.join("target"), root.join("file")).unwrap();
        let file = prepare_file(&root, "file").unwrap();
        assert!(!file.exists());
        assert_eq!(fs::read_to_string(outside.join("target")).unwrap(), "keep");

        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }
}
