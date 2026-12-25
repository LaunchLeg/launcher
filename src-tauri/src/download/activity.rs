//! What the Downloads page shows next to the queue: the launcher's own
//! download traffic and disk activity, and every drive with its space.
//! Only running totals are returned; the page turns them into rates.
//!
//! Nothing here is system-wide: a browser downloading at the same time does
//! not show up.
//! - Traffic is counted where the launcher's downloads receive it: HTTPS
//!   bodies as they arrive, the torrent client's own counters, and Steam
//!   chunks at their compressed size (steamroom's client is not reachable,
//!   so that part is an estimate, see `count_steam_chunk`).
//! - Disk activity is the operating system's count of file reads and
//!   writes by the launcher's process and the patch scripts it runs. On
//!   Windows that count leaves network traffic out.

use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

use serde::Serialize;
use sysinfo::{DiskRefreshKind, Disks, Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use crate::providers::torrent::TorrentClient;

/// Bytes the launcher's HTTPS and Steam downloads received since it
/// started; the torrent client keeps its own count. What they send is only
/// requests: the sent figure is what the torrent client uploads to peers.
static RECEIVED: AtomicU64 = AtomicU64::new(0);

/// What the HTTPS and Steam downloads received so far
#[cfg(test)]
pub(crate) fn received() -> u64 {
    RECEIVED.load(Ordering::Relaxed)
}

/// Counts bytes a download received from the network
pub(crate) fn count_received(bytes: u64) {
    RECEIVED.fetch_add(bytes, Ordering::Relaxed);
}

/// Counts what a Steam chunk took on the wire: `bytes` is its size once
/// unpacked, and `wire_ratio` how much smaller the depot's chunks are when
/// downloaded. A chunk reused from a file already on disk (in an update or a
/// verify) reports the same way, so this overstates the traffic then.
pub(crate) fn count_steam_chunk(bytes: u64, wire_ratio: f64) {
    count_received((bytes as f64 * wire_ratio).round() as u64);
}

/// The processes the launcher started whose file activity is its own: the
/// patch scripts, while they run
static SCRIPTS: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// Counts a process the launcher started as part of a download, until the
/// returned guard is dropped
pub(crate) fn track_process(pid: u32) -> TrackedProcess {
    if let Ok(mut list) = SCRIPTS.lock() {
        list.push(pid);
    }
    TrackedProcess(pid)
}

pub(crate) struct TrackedProcess(u32);

impl Drop for TrackedProcess {
    fn drop(&mut self) {
        if let Ok(mut list) = SCRIPTS.lock() {
            list.retain(|pid| *pid != self.0);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Traffic {
    pub received: u64,
    pub sent: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskIo {
    /// Bytes read from and written to files. Drops when a script that read
    /// or wrote ends: its share is no longer counted.
    pub read: u64,
    pub written: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveStats {
    /// Where the drive is mounted (`C:\` on Windows), which also tells the
    /// drives apart
    pub mount: String,
    /// Its label, when it has one
    pub name: String,
    pub file_system: String,
    pub removable: bool,
    pub total_space: u64,
    pub available_space: u64,
    /// The paths asked about that are on this drive
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityStats {
    pub network: Traffic,
    /// `None` when the system does not count the launcher's file activity
    pub disk: Option<DiskIo>,
    pub drives: Vec<DriveStats>,
}

/// Drives are listed again this often, for one plugged in or removed
const RELIST_EVERY: Duration = Duration::from_secs(30);
/// Their free space is read this often: it barely moves within a second,
/// and asking a sleeping drive every second would keep it awake
const SPACE_EVERY: Duration = Duration::from_secs(5);

struct Monitor {
    system: Option<System>,
    disks: Option<Disks>,
    listed: Instant,
    spaced: Instant,
}

/// What the readings need between calls: listing drives and processes
/// again every second would cost more than reading them
#[derive(Default)]
pub struct ActivityMonitor(Mutex<Option<Monitor>>);

/// A path as compared with mount points: forward slashes, no `\\?\` prefix
/// or trailing slash, and on Windows in lower case (`C:` and `c:` are one
/// drive)
fn normalized(path: &str, windows: bool) -> String {
    let path = path
        .strip_prefix(r"\\?\")
        .unwrap_or(path)
        .replace('\\', "/");
    let path = path.trim_end_matches('/');
    if windows {
        path.to_lowercase()
    } else {
        path.to_string()
    }
}

/// The mount point `path` is on: the longest one it is inside of
fn mount_for(path: &str, mounts: &[String], windows: bool) -> Option<usize> {
    let path = normalized(path, windows);
    mounts
        .iter()
        .enumerate()
        .filter(|(_, mount)| {
            let mount = normalized(mount, windows);
            // The root ("/") is "" once normalized: every path is inside it
            path == mount || path.starts_with(&format!("{mount}/"))
        })
        .max_by_key(|(_, mount)| normalized(mount, windows).len())
        .map(|(index, _)| index)
}

/// A drive as the system lists it
struct Listed {
    mount: String,
    // The device on Linux, the label on Windows
    name: String,
    file_system: String,
    total: u64,
}

/// The drives worth showing, as indexes into `listed`: no pseudo or
/// read-only image file systems, nothing without space, and on Linux one
/// entry per device (a btrfs volume is mounted at `/` and `/home` alike),
/// under its shortest mount
fn shown_drives(listed: &[Listed], windows: bool) -> Vec<usize> {
    let mut shown: Vec<usize> = Vec::new();
    for (index, drive) in listed.iter().enumerate() {
        let fs = drive.file_system.to_ascii_lowercase();
        if drive.total == 0 || ["squashfs", "overlay", "tmpfs", "devtmpfs"].contains(&fs.as_str()) {
            continue;
        }
        let same = (!windows)
            .then(|| {
                shown
                    .iter()
                    .position(|&other| listed[other].name == drive.name && !drive.name.is_empty())
            })
            .flatten();
        match same {
            Some(at) if drive.mount.len() < listed[shown[at]].mount.len() => shown[at] = index,
            Some(_) => {}
            None => shown.push(index),
        }
    }
    shown
}

/// The file activity of the launcher and the scripts it runs now
fn disk_io(system: &mut System) -> Option<DiskIo> {
    let mut pids = vec![Pid::from_u32(std::process::id())];
    if let Ok(list) = SCRIPTS.lock() {
        pids.extend(list.iter().map(|pid| Pid::from_u32(*pid)));
    }
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::nothing().with_disk_usage(),
    );
    let own = system.process(pids[0])?.disk_usage();
    let mut io = DiskIo {
        read: own.total_read_bytes,
        written: own.total_written_bytes,
    };
    for pid in &pids[1..] {
        if let Some(process) = system.process(*pid) {
            let usage = process.disk_usage();
            io.read += usage.total_read_bytes;
            io.written += usage.total_written_bytes;
        }
    }
    // All zero: the system keeps no count (the launcher has read files by now)
    (io.read > 0 || io.written > 0).then_some(io)
}

/// Reads the launcher's download traffic and file activity, and every
/// drive with its space. `paths` (the folders being downloaded into) are
/// matched to the drives they are on.
#[tauri::command(async)]
pub fn activity_stats(
    state: tauri::State<'_, ActivityMonitor>,
    client: tauri::State<'_, TorrentClient>,
    paths: Vec<String>,
) -> Result<ActivityStats, String> {
    // The torrent client's own counts: this never starts it
    let torrent = client.transferred();
    let network = Traffic {
        received: RECEIVED.load(Ordering::Relaxed) + torrent.fetched,
        sent: torrent.uploaded,
    };

    let mut guard = state.0.lock().map_err(|_| "errors.activity_stats.failed")?;
    let monitor = guard.get_or_insert_with(|| Monitor {
        system: System::new().ok(),
        disks: Disks::new_with_refreshed_list_specifics(DiskRefreshKind::nothing().with_storage())
            .ok(),
        listed: Instant::now(),
        spaced: Instant::now(),
    });
    let disk = monitor.system.as_mut().and_then(disk_io);

    let Some(disks) = monitor.disks.as_mut() else {
        return Ok(ActivityStats {
            network,
            disk,
            drives: Vec::new(),
        });
    };
    if monitor.listed.elapsed() >= RELIST_EVERY {
        disks.refresh_specifics(true, DiskRefreshKind::nothing().with_storage());
        monitor.listed = Instant::now();
        monitor.spaced = Instant::now();
    } else if monitor.spaced.elapsed() >= SPACE_EVERY {
        disks.refresh_specifics(false, DiskRefreshKind::nothing().with_storage());
        monitor.spaced = Instant::now();
    }

    let windows = cfg!(windows);
    let listed: Vec<Listed> = disks
        .iter()
        .map(|disk| Listed {
            mount: disk.mount_point().to_string_lossy().into_owned(),
            name: disk.name().to_string_lossy().into_owned(),
            file_system: disk.file_system().to_string_lossy().into_owned(),
            total: disk.total_space(),
        })
        .collect();
    let shown = shown_drives(&listed, windows);
    let mounts: Vec<String> = shown.iter().map(|&i| listed[i].mount.clone()).collect();
    let drives = shown
        .iter()
        .enumerate()
        .map(|(at, &index)| {
            let disk = &disks[index];
            let drive = &listed[index];
            DriveStats {
                mount: drive.mount.clone(),
                name: drive.name.clone(),
                file_system: drive.file_system.clone(),
                removable: disk.is_removable(),
                total_space: drive.total,
                available_space: disk.available_space(),
                paths: paths
                    .iter()
                    .filter(|path| mount_for(path, &mounts, windows) == Some(at))
                    .cloned()
                    .collect(),
            }
        })
        .collect();

    Ok(ActivityStats {
        network,
        disk,
        drives,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mounts(list: &[&str]) -> Vec<String> {
        list.iter().map(|mount| mount.to_string()).collect()
    }

    #[test]
    fn windows_paths_find_their_drive_in_any_case() {
        let list = mounts(&[r"C:\", r"D:\", r"D:\Mounted\"]);
        assert_eq!(mount_for(r"c:\Games\Game", &list, true), Some(0));
        assert_eq!(mount_for(r"\\?\D:\Games", &list, true), Some(1));
        // The longest mount point it is inside of
        assert_eq!(mount_for(r"D:\Mounted\Game", &list, true), Some(2));
        assert_eq!(mount_for(r"D:\MountedOther", &list, true), Some(1));
        assert_eq!(mount_for(r"E:\Games", &list, true), None);
    }

    #[test]
    fn unix_paths_find_the_deepest_mount() {
        let list = mounts(&["/", "/home", "/run/media/usb"]);
        assert_eq!(mount_for("/home/user/Games", &list, false), Some(1));
        assert_eq!(mount_for("/homes/user", &list, false), Some(0));
        assert_eq!(mount_for("/run/media/usb/Games/", &list, false), Some(2));
        // Case matters outside Windows
        assert_eq!(mount_for("/Home/user", &list, false), Some(0));
    }

    fn drive(mount: &str, name: &str, file_system: &str, total: u64) -> Listed {
        Listed {
            mount: mount.into(),
            name: name.into(),
            file_system: file_system.into(),
            total,
        }
    }

    #[test]
    fn every_real_drive_is_shown_once() {
        let linux = [
            drive("/home", "/dev/nvme0n1p2", "btrfs", 500),
            drive("/", "/dev/nvme0n1p2", "btrfs", 500),
            drive("/boot", "/dev/nvme0n1p1", "vfat", 1),
            drive("/snap/core/1", "/dev/loop0", "squashfs", 100),
            drive("/run/media/usb", "/dev/sdb1", "exfat", 64),
            drive("/proc/x", "none", "proc", 0),
        ];
        let shown: Vec<&str> = shown_drives(&linux, false)
            .into_iter()
            .map(|i| linux[i].mount.as_str())
            .collect();
        // The btrfs volume once, under its shortest mount
        assert_eq!(shown, ["/", "/boot", "/run/media/usb"]);

        // Windows labels are not devices: two drives can share one
        let windows = [
            drive(r"C:\", "", "NTFS", 500),
            drive(r"D:\", "Data", "NTFS", 1000),
            drive(r"E:\", "Data", "NTFS", 1000),
        ];
        assert_eq!(shown_drives(&windows, true), [0, 1, 2]);
    }

    #[test]
    fn the_launchers_own_downloads_are_counted() {
        let before = received();
        count_received(100);
        // Half the size on the wire
        count_steam_chunk(1000, 0.5);
        // Other tests count at the same time: at least this much more
        assert!(received() >= before + 600);
    }
}
