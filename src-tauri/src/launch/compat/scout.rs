//! The launcher's own copy of scout's `LD_LIBRARY_PATH` runtime
//! (`steam-runtime.tar.xz` from Valve's repository), for native games that
//! need scout on a machine where Steam has none.
//!
//! Valve publishes it as a rolling snapshot, so its hash cannot be pinned
//! here: the snapshot's version is read first, and the archive is checked
//! against that same snapshot's `SHA256SUMS`.

use std::{
    fs,
    io::BufReader,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::{
    download::checksum::{normalize, sha256_hex},
    files::confine::relative_segments,
};

const SNAPSHOTS: &str = "https://repo.steampowered.com/steamrt-images-scout/snapshots";
const ARCHIVE: &str = "steam-runtime.tar.xz";
/// About 61 MB today
const MAX_ARCHIVE: u64 = 512 * 1024 * 1024;
/// SHA256SUMS lists every file of the snapshot: a few hundred KB
const MAX_TEXT: usize = 8 * 1024 * 1024;
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

pub const INSTALL_FAILED: &str = "errors.runtime.install_failed";
pub const CHECKSUM_MISMATCH: &str = "errors.download.checksum_mismatch";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoutInfo {
    /// Its `run.sh`
    pub path: PathBuf,
    pub version: String,
}

/// How far the download got
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoutProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    /// Downloaded; now unpacking
    pub unpacking: bool,
}

/// The folder the launcher keeps its copy in
pub fn managed_root(data_dir: &Path) -> PathBuf {
    data_dir.join("tools").join("runtimes").join("scout")
}

/// A snapshot version such as "1.0.20261021.266054"
pub fn valid_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && version.chars().all(|c| c.is_ascii_digit() || c == '.')
        && !version.starts_with('.')
        && !version.contains("..")
}

/// The hash `SHA256SUMS` gives a file ("<hash> *<name>" lines)
pub fn sum_for(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let file = parts.next()?.trim_start_matches('*');
        (file == name && parts.next().is_none())
            .then(|| normalize(hash))
            .flatten()
    })
}

/// The launcher's copy: `current` names the version and `run.sh` inside it
pub fn find_managed(root: &Path) -> Option<ScoutInfo> {
    let current = fs::read_to_string(root.join("current")).ok()?;
    let mut lines = current.lines();
    let version = lines.next()?.trim();
    let entry = lines.next()?.trim();
    if !valid_version(version) {
        return None;
    }
    let mut path = root.join(version);
    path.extend(relative_segments(entry).ok()?);
    path.is_file().then(|| ScoutInfo {
        path,
        version: version.to_string(),
    })
}

/// Unpacks the archive into `dest`, with its links (the runtime is full of
/// them). The tar crate refuses entries that would land outside `dest`.
/// Returns the path of `run.sh` inside `dest`.
pub fn unpack(archive: &Path, dest: &Path) -> Result<Vec<String>, String> {
    let file = fs::File::open(archive).map_err(|_| INSTALL_FAILED.to_string())?;
    let xz = lzma_rust2::XzReader::new(BufReader::new(file), true);
    let mut tar = tar::Archive::new(xz);
    tar.set_preserve_permissions(true);
    tar.set_preserve_mtime(true);
    tar.set_overwrite(true);
    fs::create_dir_all(dest).map_err(|_| INSTALL_FAILED.to_string())?;
    tar.unpack(dest).map_err(|_| INSTALL_FAILED.to_string())?;
    // `steam-runtime/run.sh`, or `run.sh` should the folder ever go
    let entry = ["steam-runtime/run.sh", "run.sh"]
        .into_iter()
        .find(|entry| dest.join(entry).is_file())
        .ok_or_else(|| INSTALL_FAILED.to_string())?;
    relative_segments(entry)
}

/// Puts an unpacked version in place of the old one
fn activate(
    root: &Path,
    staging: &Path,
    version: &str,
    entry: &[String],
) -> Result<ScoutInfo, String> {
    let target = root.join(version);
    let _ = fs::remove_dir_all(&target);
    fs::rename(staging, &target).map_err(|_| INSTALL_FAILED.to_string())?;
    fs::write(
        root.join("current"),
        format!("{version}\n{}\n", entry.join("/")),
    )
    .map_err(|_| INSTALL_FAILED.to_string())?;
    if let Ok(entries) = fs::read_dir(root) {
        for old in entries.filter_map(Result::ok) {
            if old.file_name() != version && old.file_name() != "current" {
                let path = old.path();
                let _ = if path.is_dir() {
                    fs::remove_dir_all(path)
                } else {
                    fs::remove_file(path)
                };
            }
        }
    }
    find_managed(root).ok_or_else(|| INSTALL_FAILED.to_string())
}

/// Checks a downloaded archive and installs it into `root` as `version`
#[cfg(test)]
fn install_archive(
    archive: &Path,
    expected: &str,
    root: &Path,
    version: &str,
) -> Result<ScoutInfo, String> {
    let actual = crate::download::checksum::sha256_file(archive);
    if actual.as_deref() != Some(expected) {
        return Err(CHECKSUM_MISMATCH.into());
    }
    install_checked(archive, root, version)
}

fn install_checked(archive: &Path, root: &Path, version: &str) -> Result<ScoutInfo, String> {
    let staging = root.join(format!("{version}.part"));
    let _ = fs::remove_dir_all(&staging);
    let entry = match unpack(archive, &staging) {
        Ok(entry) => entry,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
    };
    let info = activate(root, &staging, version, &entry)?;
    setup(&info.path);
    Ok(info)
}

/// Runs the runtime's `setup.sh` next to `run.sh`, which links the system's
/// newer libraries in place of the runtime's (`pinned_libs_*`). Quick when
/// nothing changed. A failure is left to the game to report.
pub fn setup(run_sh: &Path) {
    if !cfg!(target_os = "linux") {
        return;
    }
    let Some(script) = run_sh.parent().map(|dir| dir.join("setup.sh")) else {
        return;
    };
    let cleaned = crate::launch::host_env::clean_current();
    let mut command = std::process::Command::new(&script);
    command
        .envs(&cleaned.set)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    for name in &cleaned.unset {
        command.env_remove(name);
    }
    let _ = command.status();
}

async fn get_text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let response = client
        .get(url)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|_| INSTALL_FAILED.to_string())?;
    let bytes = response
        .bytes()
        .await
        .map_err(|_| INSTALL_FAILED.to_string())?;
    if bytes.len() > MAX_TEXT {
        return Err(INSTALL_FAILED.into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Downloads `url` into `part`, hashing it on the way
async fn download(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    progress: &(dyn Fn(ScoutProgress) + Send + Sync),
) -> Result<String, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|_| INSTALL_FAILED.to_string())?;
    let total = response.content_length();
    if total.is_some_and(|total| total > MAX_ARCHIVE) {
        return Err(INSTALL_FAILED.into());
    }
    let mut file = tokio::fs::File::create(part)
        .await
        .map_err(|_| INSTALL_FAILED.to_string())?;
    let mut hasher = Sha256::new();
    let mut downloaded = 0u64;
    let mut sent_at = Instant::now();
    progress(ScoutProgress {
        downloaded,
        total,
        unpacking: false,
    });
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| INSTALL_FAILED.to_string())?
    {
        downloaded += chunk.len() as u64;
        if downloaded > MAX_ARCHIVE {
            return Err(INSTALL_FAILED.into());
        }
        file.write_all(&chunk)
            .await
            .map_err(|_| INSTALL_FAILED.to_string())?;
        hasher.update(&chunk);
        if sent_at.elapsed() >= PROGRESS_EVERY {
            progress(ScoutProgress {
                downloaded,
                total,
                unpacking: false,
            });
            sent_at = Instant::now();
        }
    }
    file.flush().await.map_err(|_| INSTALL_FAILED.to_string())?;
    drop(file.into_std().await);
    Ok(sha256_hex(hasher))
}

/// Downloads Valve's current scout runtime and installs it into `root`
pub async fn install(
    root: &Path,
    progress: impl Fn(ScoutProgress) + Send + Sync,
) -> Result<ScoutInfo, String> {
    let client = crate::providers::https::http_client()?;
    let version = get_text(
        &client,
        &format!("{SNAPSHOTS}/latest-public-stable/VERSION.txt"),
    )
    .await?
    .trim()
    .to_string();
    if !valid_version(&version) {
        return Err(INSTALL_FAILED.into());
    }
    // Both from the snapshot itself: the "latest" folder can move between requests
    let snapshot = format!("{SNAPSHOTS}/{version}");
    let sums = get_text(&client, &format!("{snapshot}/SHA256SUMS")).await?;
    let expected = sum_for(&sums, ARCHIVE).ok_or_else(|| INSTALL_FAILED.to_string())?;

    fs::create_dir_all(root).map_err(|_| INSTALL_FAILED.to_string())?;
    let part = root.join(format!("{version}.tar.xz.part"));
    let hash = match download(&client, &format!("{snapshot}/{ARCHIVE}"), &part, &progress).await {
        Ok(hash) => hash,
        Err(error) => {
            let _ = fs::remove_file(&part);
            return Err(error);
        }
    };
    if hash != expected {
        let _ = fs::remove_file(&part);
        return Err(CHECKSUM_MISMATCH.into());
    }
    progress(ScoutProgress {
        downloaded: fs::metadata(&part).map(|meta| meta.len()).unwrap_or(0),
        total: None,
        unpacking: true,
    });
    let root = root.to_path_buf();
    let archive = part.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || install_checked(&archive, &root, &version))
            .await
            .map_err(|_| INSTALL_FAILED.to_string());
    let _ = fs::remove_file(&part);
    result?
}

/// Removes the launcher's copy
pub fn remove(root: &Path) -> Result<(), String> {
    match fs::remove_dir_all(root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("errors.runtime.remove_failed".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn temp_dir() -> PathBuf {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "launcher-scout-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A small `.tar.xz` laid out like Valve's
    fn archive(dir: &Path, link: bool) -> PathBuf {
        let mut builder = tar::Builder::new(Vec::new());
        let mut add = |name: &str, data: &[u8], mode: u32| {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(mode);
            header.set_entry_type(tar::EntryType::Regular);
            builder.append_data(&mut header, name, data).unwrap();
        };
        add("steam-runtime/run.sh", b"#!/bin/bash\nexec \"$@\"\n", 0o755);
        add("steam-runtime/setup.sh", b"#!/bin/bash\n", 0o755);
        add("steam-runtime/lib/libfoo.so.1", b"lib", 0o644);
        if link {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            builder
                .append_link(&mut header, "steam-runtime/amd64/lib", "../lib")
                .unwrap();
        }
        let tar = builder.into_inner().unwrap();
        let mut xz =
            lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::with_preset(1)).unwrap();
        std::io::Write::write_all(&mut xz, &tar).unwrap();
        let bytes = xz.finish().unwrap();
        let path = dir.join(ARCHIVE);
        fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn reads_sums_and_versions() {
        let sums = "c7b47b3bd84281c22f93ec865ca263c1a1bcb2eb74efafe6d2e722c800985904 *steam-runtime.tar.xz\n\
                    9a968caf41546f19259c72d2cf41bf0da22960818676eb6f68b7ca8284636eeb *steam-runtime.tar.xz.checksum\n";
        assert_eq!(
            sum_for(sums, ARCHIVE).as_deref(),
            Some("c7b47b3bd84281c22f93ec865ca263c1a1bcb2eb74efafe6d2e722c800985904")
        );
        assert_eq!(sum_for(sums, "other.tar.xz"), None);
        assert!(valid_version("1.0.20261021.266054"));
        assert!(!valid_version("../1.0"));
        assert!(!valid_version("1.0/x"));
        assert!(!valid_version(""));
    }

    #[test]
    fn installs_checks_and_replaces() {
        let dir = temp_dir();
        let path = archive(&dir, false);
        let root = dir.join("scout");
        let hash = crate::download::checksum::sha256_file(&path).unwrap();
        assert_eq!(
            install_archive(&path, &"0".repeat(64), &root, "1.0.1").unwrap_err(),
            CHECKSUM_MISMATCH
        );
        let first = install_archive(&path, &hash, &root, "1.0.1").unwrap();
        assert_eq!(first.version, "1.0.1");
        assert!(first.path.ends_with("1.0.1/steam-runtime/run.sh"));
        assert_eq!(find_managed(&root), Some(first));

        let second = install_archive(&path, &hash, &root, "1.0.2").unwrap();
        assert_eq!(second.version, "1.0.2");
        // The old version is gone
        assert!(!root.join("1.0.1").exists());
        remove(&root).unwrap();
        assert_eq!(find_managed(&root), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn keeps_links_and_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir();
        let path = archive(&dir, true);
        let dest = dir.join("out");
        let entry = unpack(&path, &dest).unwrap();
        assert_eq!(entry, ["steam-runtime", "run.sh"]);
        let link = dest.join("steam-runtime/amd64/lib");
        assert_eq!(fs::read_link(&link).unwrap(), Path::new("../lib"));
        assert!(link.join("libfoo.so.1").is_file());
        let mode = fs::metadata(dest.join("steam-runtime/run.sh"))
            .unwrap()
            .permissions()
            .mode();
        assert_ne!(mode & 0o111, 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_entries_outside_the_folder() {
        let dir = temp_dir();
        let mut header = tar::Header::new_gnu();
        header.as_old_mut().name[..10].copy_from_slice(b"../evil.sh");
        header.set_size(1);
        header.set_mode(0o644);
        header.set_entry_type(tar::EntryType::Regular);
        header.set_cksum();
        let mut tar = header.as_bytes().to_vec();
        tar.extend_from_slice(&[b'x'; 512]);
        tar.extend_from_slice(&[0; 1024]);
        let mut xz =
            lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::with_preset(1)).unwrap();
        std::io::Write::write_all(&mut xz, &tar).unwrap();
        let path = dir.join(ARCHIVE);
        fs::write(&path, xz.finish().unwrap()).unwrap();
        let dest = dir.join("out");
        // Skipped by the tar crate, so there is no run.sh: the install fails
        assert_eq!(unpack(&path, &dest).unwrap_err(), INSTALL_FAILED);
        assert!(!dir.join("evil.sh").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    /// Valve's real archive, downloaded by hand: SCOUT_ARCHIVE=<path>
    /// cargo test --lib scout::tests::reads_valves_archive -- --ignored
    /// Lists it everywhere; on Unix also unpacks it.
    #[test]
    #[ignore]
    fn reads_valves_archive() {
        let archive = PathBuf::from(std::env::var("SCOUT_ARCHIVE").unwrap());
        let file = fs::File::open(&archive).unwrap();
        let mut tar = tar::Archive::new(lzma_rust2::XzReader::new(BufReader::new(file), true));
        let entries = tar.entries().unwrap().map(Result::unwrap).count();
        assert!(entries > 1000, "{entries} entries");
        #[cfg(unix)]
        {
            let dir = temp_dir();
            let entry = unpack(&archive, &dir).unwrap();
            assert_eq!(entry, ["steam-runtime", "run.sh"]);
            fs::remove_dir_all(dir).unwrap();
        }
    }
}
