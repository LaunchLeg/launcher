//! umu-launcher, which runs Proton the way Steam does (inside the Steam Linux
//! Runtime) without Steam. A system install (a distro package) is used when
//! there is one; otherwise the launcher can install its own copy of
//! upstream's zipapp into its data folder.
//!
//! The version and its SHA-256 are pinned here: the download is checked
//! against a hash that did not come from the same place as the file.

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::{
    download::checksum::sha256_hex,
    files::confine::{confined_dir, instance_root, prepare_file, relative_segments},
};

pub const UMU_VERSION: &str = "1.4.4";
const UMU_SHA256: &str = "eb590691841f7fad3fc3ad8fd5db4ccb87849fe7948e62b28ece7a4ee48cc851";
/// The zipapp is about 420 KB; anything far bigger is not it
const MAX_SIZE: usize = 16 * 1024 * 1024;
const ENTRY_NAME: &str = "umu-run";

pub const INSTALL_FAILED: &str = "errors.umu.install_failed";
pub const CHECKSUM_MISMATCH: &str = "errors.download.checksum_mismatch";

pub fn download_url(version: &str) -> String {
    format!(
        "https://github.com/Open-Wine-Components/umu-launcher/releases/download/{version}/umu-launcher-{version}-zipapp.tar"
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UmuSource {
    /// Installed with the system (a distro package, `make install`...)
    System,
    /// Installed by the launcher
    Managed,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UmuInfo {
    pub path: PathBuf,
    pub source: UmuSource,
    /// Known only for the launcher's own copy
    pub version: Option<String>,
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

/// `umu-run` on the `PATH` (cleaned of AppImage folders) or in
/// `~/.local/bin`, where umu's own user install puts it
pub fn find_system(path_var: Option<&str>, home: &Path) -> Option<PathBuf> {
    find_program(ENTRY_NAME, path_var, home)
}

/// An executable `name` on the `PATH` or in `~/.local/bin`
pub fn find_program(name: &str, path_var: Option<&str>, home: &Path) -> Option<PathBuf> {
    path_var
        .unwrap_or_default()
        .split(':')
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .chain(std::iter::once(home.join(".local/bin")))
        .map(|dir| dir.join(name))
        .find(|path| is_executable(path))
}

/// The folder the launcher keeps its copy in
pub fn managed_root(data_dir: &Path) -> PathBuf {
    data_dir.join("tools").join("umu")
}

/// The launcher's own copy: `current` names the version and its entry file
pub fn find_managed(root: &Path) -> Option<UmuInfo> {
    let current = fs::read_to_string(root.join("current")).ok()?;
    let mut lines = current.lines();
    let version = lines.next()?.trim();
    let entry = lines.next()?.trim();
    if version.is_empty() || !relative_segments(version).is_ok_and(|s| s.len() == 1) {
        return None;
    }
    let mut path = root.join(version);
    path.extend(relative_segments(entry).ok()?);
    is_executable(&path).then(|| UmuInfo {
        path,
        source: UmuSource::Managed,
        version: Some(version.to_string()),
    })
}

/// The umu to use: the system's first, as it is kept up to date with it
pub fn find(path_var: Option<&str>, home: &Path, data_dir: &Path) -> Option<UmuInfo> {
    find_system(path_var, home)
        .map(|path| UmuInfo {
            path,
            source: UmuSource::System,
            version: None,
        })
        .or_else(|| find_managed(&managed_root(data_dir)))
}

/// Unpacks the release's tar into `dest`, only its plain files and folders,
/// and returns the entry file's path inside `dest`.
fn unpack(archive: &[u8], dest: &Path) -> Result<Vec<String>, String> {
    let root = instance_root(&dest.to_string_lossy())?;
    let mut entry_path = None;
    let mut tar = tar::Archive::new(archive);
    for entry in tar.entries().map_err(|_| INSTALL_FAILED.to_string())? {
        let mut entry = entry.map_err(|_| INSTALL_FAILED.to_string())?;
        let name = String::from_utf8_lossy(&entry.path_bytes()).into_owned();
        let segments = relative_segments(&name)?;
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            confined_dir(&root, &root, &segments)?;
            continue;
        }
        // Links and devices have no place in a zipapp release
        if !kind.is_file() {
            continue;
        }
        let Some((file_name, dirs)) = segments.split_last() else {
            continue;
        };
        let dir = confined_dir(&root, &root, dirs)?;
        let target = prepare_file(&dir, file_name)?;
        let mut data = Vec::new();
        entry
            .read_to_end(&mut data)
            .map_err(|_| INSTALL_FAILED.to_string())?;
        fs::write(&target, data).map_err(|_| INSTALL_FAILED.to_string())?;
        if file_name == ENTRY_NAME && entry_path.is_none() {
            entry_path = Some(segments.clone());
        }
    }
    entry_path.ok_or_else(|| INSTALL_FAILED.to_string())
}

/// Installs a downloaded release into `root` as `version`, after checking it
/// against `expected` (a SHA-256 as hex).
pub fn install_bytes(
    archive: &[u8],
    expected: &str,
    root: &Path,
    version: &str,
) -> Result<UmuInfo, String> {
    let mut hasher = Sha256::new();
    hasher.update(archive);
    if sha256_hex(hasher) != expected {
        return Err(CHECKSUM_MISMATCH.into());
    }
    fs::create_dir_all(root).map_err(|_| INSTALL_FAILED.to_string())?;
    let staging = root.join(format!("{version}.part"));
    let _ = fs::remove_dir_all(&staging);
    let entry = match unpack(archive, &staging) {
        Ok(entry) => entry,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
    };
    let mut entry_file = staging.clone();
    entry_file.extend(&entry);
    #[cfg(unix)]
    crate::launch::utils::make_executable(&entry_file).map_err(|_| INSTALL_FAILED.to_string())?;
    let target = root.join(version);
    let _ = fs::remove_dir_all(&target);
    fs::rename(&staging, &target).map_err(|_| INSTALL_FAILED.to_string())?;
    fs::write(
        root.join("current"),
        format!("{version}\n{}\n", entry.join("/")),
    )
    .map_err(|_| INSTALL_FAILED.to_string())?;
    // Older versions are no longer used
    if let Ok(entries) = fs::read_dir(root) {
        for old in entries.filter_map(Result::ok) {
            if old.path().is_dir() && old.file_name() != version {
                let _ = fs::remove_dir_all(old.path());
            }
        }
    }
    find_managed(root).ok_or_else(|| INSTALL_FAILED.to_string())
}

/// Downloads and installs the pinned release
pub async fn install(root: &Path) -> Result<UmuInfo, String> {
    let client = crate::providers::https::http_client()?;
    let response = client
        .get(download_url(UMU_VERSION))
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|_| INSTALL_FAILED.to_string())?;
    if response
        .content_length()
        .is_some_and(|len| len as usize > MAX_SIZE)
    {
        return Err(INSTALL_FAILED.into());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|_| INSTALL_FAILED.to_string())?;
    if bytes.len() > MAX_SIZE {
        return Err(INSTALL_FAILED.into());
    }
    let root = root.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        install_bytes(&bytes, UMU_SHA256, &root, UMU_VERSION)
    })
    .await
    .map_err(|_| INSTALL_FAILED.to_string())?
}

/// Removes the launcher's own copy
pub fn remove(root: &Path) -> Result<(), String> {
    match fs::remove_dir_all(root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("errors.umu.remove_failed".into()),
    }
}

/// `(major, minor)` from `python3 --version` output such as "Python 3.12.3"
pub fn parse_python_version(output: &str) -> Option<(u32, u32)> {
    let version = output.trim().strip_prefix("Python ")?;
    let mut parts = version.split('.');
    Some((
        parts.next()?.parse().ok()?,
        parts.next()?.trim().parse().ok()?,
    ))
}

/// The host's Python 3 version, which umu needs (3.10 or newer)
pub fn python_version() -> Option<String> {
    let output = std::process::Command::new("python3")
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(if output.stdout.is_empty() {
        &output.stderr
    } else {
        &output.stdout
    })
    .into_owned();
    parse_python_version(&text).map(|(major, minor)| format!("{major}.{minor}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn temp_dir() -> PathBuf {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "launcher-umu-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn header(name: &[u8], size: usize, kind: tar::EntryType) -> tar::Header {
        let mut header = tar::Header::new_ustar();
        // Written raw, so a test can hold names the builder would refuse
        header.as_old_mut().name[..name.len()].copy_from_slice(name);
        header.set_size(size as u64);
        header.set_mode(0o755);
        header.set_entry_type(kind);
        header.set_cksum();
        header
    }

    fn archive(entries: &[(&[u8], &[u8], tar::EntryType)]) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (name, data, kind) in entries {
            builder
                .append(&header(name, data.len(), *kind), *data)
                .unwrap();
        }
        builder.into_inner().unwrap()
    }

    fn hash(data: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(data);
        sha256_hex(hasher)
    }

    #[test]
    fn installs_checks_and_replaces_versions() {
        let root = temp_dir().join("tools/umu");
        // The layout of upstream's release (build-umu-zipapp.yml): the zipapp
        // as umu/umu-run, plus umu/umu_run.py linking to it
        let release = archive(&[
            (b"umu/", b"", tar::EntryType::Directory),
            (
                b"umu/umu-run",
                b"#!/usr/bin/env python3\n",
                tar::EntryType::Regular,
            ),
            (b"umu/umu_run.py", b"", tar::EntryType::Symlink),
        ]);
        let installed = install_bytes(&release, &hash(&release), &root, "1.4.4").unwrap();
        assert_eq!(installed.source, UmuSource::Managed);
        assert_eq!(installed.version.as_deref(), Some("1.4.4"));
        assert_eq!(
            installed.path,
            root.join("1.4.4").join("umu").join("umu-run")
        );
        assert_eq!(find_managed(&root), Some(installed));
        assert!(!root.join("1.4.4.part").exists());

        // A newer one replaces it
        let newer = install_bytes(&release, &hash(&release), &root, "1.5.0").unwrap();
        assert_eq!(newer.version.as_deref(), Some("1.5.0"));
        assert!(!root.join("1.4.4").exists());

        // Found as the managed copy when there is no system one
        let data = root.parent().unwrap().parent().unwrap();
        let found = find(Some(""), &data.join("no-home"), data).unwrap();
        assert_eq!(found.source, UmuSource::Managed);

        remove(&root).unwrap();
        assert!(find_managed(&root).is_none());
        remove(&root).unwrap();
        let _ = fs::remove_dir_all(data);
    }

    #[test]
    fn refuses_wrong_hash_escapes_and_missing_entry() {
        let root = temp_dir().join("umu");
        let release = archive(&[(b"umu/umu-run", b"x", tar::EntryType::Regular)]);
        assert_eq!(
            install_bytes(&release, &hash(b"other"), &root, "1.4.4"),
            Err(CHECKSUM_MISMATCH.to_string())
        );

        let evil = archive(&[
            (b"../evil", b"x", tar::EntryType::Regular),
            (b"umu/umu-run", b"x", tar::EntryType::Regular),
        ]);
        assert!(install_bytes(&evil, &hash(&evil), &root, "1.4.4").is_err());
        assert!(!root.join("evil").exists());
        assert!(!root.join("1.4.4.part").exists());
        assert!(find_managed(&root).is_none());

        let empty = archive(&[(b"umu/README", b"x", tar::EntryType::Regular)]);
        assert_eq!(
            install_bytes(&empty, &hash(&empty), &root, "1.4.4"),
            Err(INSTALL_FAILED.to_string())
        );

        // A link in the archive is skipped, never followed
        let linked = archive(&[
            (b"umu/link", b"", tar::EntryType::Symlink),
            (b"umu/umu-run", b"x", tar::EntryType::Regular),
        ]);
        assert!(install_bytes(&linked, &hash(&linked), &root, "1.4.4").is_ok());
        assert!(!root.join("1.4.4/umu/link").exists());
        let _ = fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn python_versions() {
        assert_eq!(parse_python_version("Python 3.12.3\n"), Some((3, 12)));
        assert_eq!(parse_python_version("Python 3.10"), Some((3, 10)));
        assert_eq!(parse_python_version("Python 2"), None);
        assert_eq!(parse_python_version("command not found"), None);
    }

    #[test]
    fn pinned_release_url() {
        assert_eq!(
            download_url("1.4.4"),
            "https://github.com/Open-Wine-Components/umu-launcher/releases/download/1.4.4/umu-launcher-1.4.4-zipapp.tar"
        );
    }
}
