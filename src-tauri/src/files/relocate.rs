//! Moving an installed game to another folder. On the same drive the folder
//! is renamed. Another drive gets a copy, and the old folder stays as it was:
//! the page deletes it (launch::paths) once the library names the new one, so
//! a move that stops halfway never leaves a game in two halves.

use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use tauri::ipc::Channel;
use tokio::sync::watch;

use crate::{
    download::{DownloadCancels, DownloadState},
    error::CommandError,
    launch::{
        paths::{outside_protected, remove_empty_app_dir, resolve_lenient, shared_dirs},
        process::{game_running, GameFile, ProcessScanner},
    },
};

pub(crate) const FAILED: &str = "errors.move.failed";
const SOURCE: &str = "errors.move.source";
const TARGET_USED: &str = "errors.move.target_used";
const TARGET_INSIDE: &str = "errors.move.target_inside";
const NO_SPACE: &str = "errors.move.no_space";
const RUNNING: &str = "errors.launcher.already_running";
/// What a stopped download ends with; the page shows nothing for it
const CANCELLED: &str = "errors.download.cancelled";

const BUFFER: usize = 1024 * 1024;
/// How often the progress is sent
const REPORT_EVERY: Duration = Duration::from_millis(100);

fn failed(path: &Path, error: &std::io::Error) -> CommandError {
    CommandError::new(FAILED)
        .with("path", dunce::simplified(path).display())
        .with("reason", error)
}

/// What `move_folder` did
#[derive(Debug, PartialEq)]
enum Moved {
    /// The folder is in its new place, and no longer in the old one
    Renamed,
    /// A whole copy is in the new place; the old folder is still there
    Copied,
}

pub(crate) struct Size {
    pub bytes: u64,
    pub files: u64,
}

/// Picks files by their path from the folder copied, with "/" slashes
pub(crate) type Wanted<'a> = Option<&'a (dyn Fn(&str) -> bool + Sync)>;

/// Whether `path`, in `root`, is to be copied
fn is_wanted(wanted: Wanted, root: &Path, path: &Path) -> bool {
    wanted.is_none_or(|wanted| {
        let inside = path.strip_prefix(root).unwrap_or(path);
        wanted(&inside.to_string_lossy().replace('\\', "/"))
    })
}

/// What the files in `dir` take. Links count as nothing and are not followed.
pub(crate) fn measure(dir: &Path) -> Result<Size, CommandError> {
    measure_wanted(dir, None)
}

fn measure_wanted(dir: &Path, wanted: Wanted) -> Result<Size, CommandError> {
    let mut size = Size { bytes: 0, files: 0 };
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder).map_err(|err| failed(&folder, &err))? {
            let entry = entry.map_err(|err| failed(&folder, &err))?;
            let path = entry.path();
            let kind = entry.file_type().map_err(|err| failed(&path, &err))?;
            if kind.is_dir() {
                folders.push(path);
            } else if kind.is_file() && is_wanted(wanted, dir, &path) {
                size.files += 1;
                size.bytes += entry.metadata().map_err(|err| failed(&path, &err))?.len();
            }
        }
    }
    Ok(size)
}

/// Makes the link `from` again as `to`. One to an absolute path inside the
/// folder being moved leads to the same file in its new place.
fn copy_link(from: &Path, to: &Path, source: &Path, target: &Path) -> std::io::Result<()> {
    let leads = fs::read_link(from)?;
    // `source` and `target` are resolved, so on Windows they start with \\?\
    let leads = match leads.strip_prefix(dunce::simplified(source)) {
        Ok(inside) => dunce::simplified(target).join(inside),
        Err(_) => leads,
    };
    #[cfg(unix)]
    return std::os::unix::fs::symlink(leads, to);
    #[cfg(windows)]
    return if from.is_dir() {
        std::os::windows::fs::symlink_dir(leads, to)
    } else {
        std::os::windows::fs::symlink_file(leads, to)
    };
}

/// Sends the copy's progress, a few times a second
struct Progress<'a> {
    send: &'a dyn Fn(DownloadState),
    unsent: u64,
    sent: Instant,
}

impl Progress<'_> {
    fn add(&mut self, bytes: u64) {
        self.unsent += bytes;
        if self.sent.elapsed() >= REPORT_EVERY {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if self.unsent > 0 {
            (self.send)(DownloadState::ChunkCompleted { bytes: self.unsent });
            self.unsent = 0;
        }
        self.sent = Instant::now();
    }
}

struct Copy<'a> {
    source: &'a Path,
    target: &'a Path,
    wanted: Wanted<'a>,
    cancel: &'a watch::Receiver<bool>,
    progress: Progress<'a>,
    buffer: Vec<u8>,
}

impl Copy<'_> {
    fn check_cancel(&self) -> Result<(), CommandError> {
        if *self.cancel.borrow() {
            return Err(CANCELLED.into());
        }
        Ok(())
    }

    /// Copies a file with its permissions and the time it was changed
    fn file(&mut self, from: &Path, to: &Path) -> Result<(), CommandError> {
        let mut reader = File::open(from).map_err(|err| failed(from, &err))?;
        let metadata = reader.metadata().map_err(|err| failed(from, &err))?;
        let mut writer = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(to)
            .map_err(|err| failed(to, &err))?;
        let mut copied = 0u64;
        loop {
            self.check_cancel()?;
            let read = reader
                .read(&mut self.buffer)
                .map_err(|err| failed(from, &err))?;
            if read == 0 {
                break;
            }
            writer
                .write_all(&self.buffer[..read])
                .map_err(|err| failed(to, &err))?;
            copied += read as u64;
            self.progress.add(read as u64);
        }
        if copied != metadata.len() {
            return Err(failed(from, &ErrorKind::UnexpectedEof.into()));
        }
        // Some file systems keep no times or permissions: the file is fine
        if let Ok(modified) = metadata.modified() {
            let _ = writer.set_modified(modified);
        }
        drop(writer);
        let _ = fs::set_permissions(to, metadata.permissions());
        Ok(())
    }

    fn folder(&mut self, from: &Path, to: &Path) -> Result<(), CommandError> {
        for entry in fs::read_dir(from).map_err(|err| failed(from, &err))? {
            self.check_cancel()?;
            let entry = entry.map_err(|err| failed(from, &err))?;
            let (path, copy) = (entry.path(), to.join(entry.file_name()));
            let kind = entry.file_type().map_err(|err| failed(&path, &err))?;
            if kind.is_dir() {
                fs::create_dir(&copy).map_err(|err| failed(&copy, &err))?;
                self.folder(&path, &copy)?;
                if self.wanted.is_some() {
                    // Only goes when nothing in it was wanted
                    let _ = fs::remove_dir(&copy);
                }
            } else if !is_wanted(self.wanted, self.source, &path) {
                continue;
            } else if kind.is_symlink() {
                copy_link(&path, &copy, self.source, self.target)
                    .map_err(|err| failed(&path, &err))?;
            } else if kind.is_file() {
                let shown = path.strip_prefix(self.source).unwrap_or(&path);
                (self.progress.send)(DownloadState::FileStarted {
                    filename: shown.to_string_lossy().replace('\\', "/"),
                });
                self.file(&path, &copy)?;
                (self.progress.send)(DownloadState::FileCompleted {
                    filename: String::new(),
                });
            }
            // Sockets and pipes are left behind: they mean nothing elsewhere
        }
        Ok(())
    }
}

/// "12.3 GB"
fn gigabytes(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1024f64.powi(3))
}

/// The folder `dir` names when it is free to move into: not there yet, or
/// there and empty
pub(crate) fn free_target(dir: &Path) -> Result<PathBuf, CommandError> {
    let used = || CommandError::new(TARGET_USED).with("path", dir.display());
    let real = resolve_lenient(dir).ok_or_else(used)?;
    match fs::read_dir(&real) {
        Ok(mut entries) => match entries.next() {
            None => Ok(real),
            Some(_) => Err(used()),
        },
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(real),
        Err(_) => Err(used()),
    }
}

/// Copies `source`, or only the files of it that are `wanted`, into `target`,
/// which is missing or empty. What was copied goes again when it fails or is
/// cancelled.
pub(crate) fn copy_folder(
    source: &Path,
    target: &Path,
    wanted: Wanted,
    cancel: &watch::Receiver<bool>,
    send: &dyn Fn(DownloadState),
) -> Result<(), CommandError> {
    let size = measure_wanted(source, wanted)?;
    fs::create_dir_all(target).map_err(|err| failed(target, &err))?;
    let copied = (|| {
        let free = fs4::available_space(target).map_err(|err| failed(target, &err))?;
        if free < size.bytes {
            return Err(CommandError::new(NO_SPACE)
                .with("needed", gigabytes(size.bytes))
                .with("free", gigabytes(free)));
        }
        send(DownloadState::DownloadStarted {
            total_bytes: size.bytes,
            total_files: size.files,
        });
        let mut copy = Copy {
            source,
            target,
            wanted,
            cancel,
            progress: Progress {
                send,
                unsent: 0,
                sent: Instant::now(),
            },
            buffer: vec![0; BUFFER],
        };
        copy.folder(source, target)?;
        copy.progress.flush();
        copy.check_cancel()
    })();
    if copied.is_err() {
        let _ = fs::remove_dir_all(target);
    }
    copied
}

/// Moves the game's folder `dir` to `target`. Refuses a folder that is, or
/// holds, a protected one, and a target with something in it or inside the
/// folder itself.
fn move_folder(
    dir: &Path,
    target: &Path,
    protected: &[PathBuf],
    cancel: &watch::Receiver<bool>,
    send: &dyn Fn(DownloadState),
    rename: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> Result<Moved, CommandError> {
    let refused = || CommandError::new(SOURCE).with("path", dir.display());
    let source = outside_protected(dir, protected).ok_or_else(refused)?;
    if !source.is_dir() {
        return Err(refused());
    }
    let target = free_target(target)?;
    if target.starts_with(&source) || source.starts_with(&target) {
        return Err(TARGET_INSIDE.into());
    }
    if *cancel.borrow() {
        return Err(CANCELLED.into());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|err| failed(parent, &err))?;
    }
    // Renaming needs the place free; this only ever removes an empty folder
    let was_there = fs::remove_dir(&target).is_ok();
    match rename(&source, &target) {
        Ok(()) => Ok(Moved::Renamed),
        Err(error) if error.kind() == ErrorKind::CrossesDevices => {
            copy_folder(&source, &target, None, cancel, send)?;
            Ok(Moved::Copied)
        }
        Err(error) => {
            if was_there {
                let _ = fs::create_dir(&target);
            }
            Err(failed(&source, &error))
        }
    }
}

/// Moves an instance's folder to `target` (see `move_folder`). `keep` lists
/// the other instances' folders, which it may not hold. Resolves with whether
/// the old folder is still there, to be deleted once the library names the
/// new one. The app's folder (`<games>/<app_id>`) goes when the move leaves
/// it empty: the old one, or the new one when the move failed.
/// `cancel_download` with `download_id` stops a copy.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn move_instance(
    app: tauri::AppHandle,
    cancels: tauri::State<'_, DownloadCancels>,
    scanner: tauri::State<'_, ProcessScanner>,
    app_id: String,
    install_dir: String,
    executable: String,
    // The process that is the game when it isn't `executable` in
    // `install_dir`: a game a tool opens is the tool with its file
    running_as: Option<GameFile>,
    target: String,
    keep: Vec<String>,
    download_id: String,
    channel: Channel<DownloadState>,
) -> Result<bool, CommandError> {
    let scanner = scanner.inner().clone();
    let game =
        running_as.unwrap_or_else(|| GameFile::new(install_dir.clone(), executable.clone(), None));
    let running = |scanner: ProcessScanner| {
        let game = game.clone();
        async move { !game.executable.is_empty() && game_running(scanner, game).await == Ok(true) }
    };
    if running(scanner.clone()).await {
        return Err(RUNNING.into());
    }
    crate::providers::torrent::seed::stop_in(&app, &install_dir).await;

    let dir = PathBuf::from(&install_dir);
    let target = PathBuf::from(&target);
    let mut protected = shared_dirs(&app);
    // Another instance in the same folder moves along with this one
    protected.extend(
        keep.into_iter()
            .map(PathBuf::from)
            .filter(|other| other != &dir),
    );
    let (run, cancel) = cancels.register(&download_id);
    let (from, to) = (dir.clone(), target.clone());
    let moved = tauri::async_runtime::spawn_blocking(move || {
        let moved = move_folder(
            &from,
            &to,
            &protected,
            &cancel,
            &|state| {
                let _ = channel.send(state);
            },
            |from, to| fs::rename(from, to),
        );
        match moved {
            Ok(Moved::Renamed) => remove_empty_app_dir(&from, &app_id, &protected),
            // uninstall_instance deletes the old folder later
            Ok(Moved::Copied) => {}
            Err(_) => remove_empty_app_dir(&to, &app_id, &protected),
        }
        moved
    })
    .await
    .unwrap_or_else(|_| {
        Err(CommandError::new(FAILED)
            .with("path", dir.display())
            .with("reason", ""))
    });
    cancels.release(&download_id, run);

    let moved = moved?;
    // Started while its files were copied: the copy may miss what it wrote
    if moved == Moved::Copied && running(scanner).await {
        let _ = tauri::async_runtime::spawn_blocking(move || fs::remove_dir_all(target)).await;
        return Err(RUNNING.into());
    }
    Ok(moved == Moved::Copied)
}

/// What each of the folders takes on disk; none for one that can't be read
#[tauri::command]
pub async fn folder_sizes(dirs: Vec<String>) -> Vec<Option<u64>> {
    tauri::async_runtime::spawn_blocking(move || {
        dirs.iter()
            .map(|dir| measure(Path::new(dir)).ok().map(|size| size.bytes))
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A fresh folder, removed again when the test ends
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "launcher-relocate-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn game(dir: &Path) {
        write(&dir.join("game.exe"), "game");
        write(&dir.join("data/levels/one.bin"), "level");
        fs::create_dir_all(dir.join("empty")).unwrap();
    }

    fn other_drive(_: &Path, _: &Path) -> std::io::Result<()> {
        Err(ErrorKind::CrossesDevices.into())
    }

    fn key(result: Result<Moved, CommandError>) -> String {
        result.unwrap_err().key
    }

    #[test]
    fn renames_on_the_same_drive() {
        let temp = TempDir::new();
        let (from, to) = (temp.0.join("a/game"), temp.0.join("b/new/game"));
        game(&from);
        let (_tx, cancel) = watch::channel(false);
        let moved = move_folder(&from, &to, &[], &cancel, &|_| {}, |a, b| fs::rename(a, b));
        assert_eq!(moved, Ok(Moved::Renamed));
        assert!(!from.exists());
        assert_eq!(fs::read(to.join("data/levels/one.bin")).unwrap(), b"level");
    }

    #[test]
    fn copies_to_another_drive_and_keeps_the_old_folder() {
        let temp = TempDir::new();
        let (from, to) = (temp.0.join("game"), temp.0.join("other/game"));
        game(&from);
        // An empty folder the user made for it
        fs::create_dir_all(&to).unwrap();
        let changed = fs::metadata(from.join("game.exe"))
            .unwrap()
            .modified()
            .unwrap();
        let (_tx, cancel) = watch::channel(false);
        let (bytes, total) = (Cell::new(0), RefCell::new(None));
        let send = |state| match state {
            DownloadState::ChunkCompleted { bytes: more } => bytes.set(bytes.get() + more),
            DownloadState::DownloadStarted {
                total_bytes,
                total_files,
            } => *total.borrow_mut() = Some((total_bytes, total_files)),
            _ => {}
        };
        let moved = move_folder(&from, &to, &[], &cancel, &send, other_drive);
        assert_eq!(moved, Ok(Moved::Copied));
        assert_eq!(*total.borrow(), Some((9, 2)));
        assert_eq!(bytes.get(), 9);
        assert!(from.join("game.exe").is_file());
        assert_eq!(fs::read(to.join("game.exe")).unwrap(), b"game");
        assert_eq!(fs::read(to.join("data/levels/one.bin")).unwrap(), b"level");
        assert!(to.join("empty").is_dir());
        assert_eq!(
            fs::metadata(to.join("game.exe"))
                .unwrap()
                .modified()
                .unwrap(),
            changed
        );
    }

    #[test]
    fn a_cancelled_copy_leaves_nothing_behind() {
        let temp = TempDir::new();
        let (from, to) = (temp.0.join("game"), temp.0.join("other/game"));
        game(&from);
        let (tx, cancel) = watch::channel(false);
        let send = |state| {
            if matches!(state, DownloadState::FileStarted { .. }) {
                tx.send(true).unwrap();
            }
        };
        let moved = move_folder(&from, &to, &[], &cancel, &send, other_drive);
        assert_eq!(key(moved), CANCELLED);
        assert!(!to.exists());
        assert!(from.join("data/levels/one.bin").is_file());
    }

    #[test]
    fn refuses_folders_that_are_not_safe_to_move() {
        let temp = TempDir::new();
        let home = temp.0.join("home");
        let from = home.join("games/game");
        game(&from);
        write(&home.join("games/other/other.exe"), "other");
        let protected = [home.clone(), home.join("games/other")];
        let (_tx, cancel) = watch::channel(false);
        let attempt = |from: &Path, to: &Path| {
            key(move_folder(
                from,
                to,
                &protected,
                &cancel,
                &|_| {},
                |a, b| fs::rename(a, b),
            ))
        };
        let free = temp.0.join("free");
        // One that holds another game or is protected, and one that is gone
        assert_eq!(attempt(&home.join("games"), &free), SOURCE);
        assert_eq!(attempt(&home, &free), SOURCE);
        assert_eq!(attempt(&home.join("gone"), &free), SOURCE);
        // Into a folder with something in it
        assert_eq!(attempt(&from, &home.join("games/other")), TARGET_USED);
        assert_eq!(attempt(&from, &from), TARGET_USED);
        // Into itself
        assert_eq!(attempt(&from, &from.join("data/new")), TARGET_INSIDE);
        assert_eq!(attempt(&from, &from.join("empty")), TARGET_INSIDE);
        assert!(from.join("game.exe").is_file());
        assert!(!free.exists());
    }

    #[cfg(unix)]
    #[test]
    fn links_are_made_again_and_never_followed() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let temp = TempDir::new();
        let (from, to) = (temp.0.join("game"), temp.0.join("other/game"));
        game(&from);
        fs::set_permissions(from.join("game.exe"), fs::Permissions::from_mode(0o755)).unwrap();
        // What a Wine prefix has
        symlink("/", from.join("z:")).unwrap();
        symlink("../data", from.join("empty/c:")).unwrap();
        symlink(
            fs::canonicalize(&from).unwrap().join("game.exe"),
            from.join("start"),
        )
        .unwrap();
        let (_tx, cancel) = watch::channel(false);
        let moved = move_folder(&from, &to, &[], &cancel, &|_| {}, other_drive);
        assert_eq!(moved, Ok(Moved::Copied));
        assert_eq!(fs::read_link(to.join("z:")).unwrap(), Path::new("/"));
        assert_eq!(
            fs::read_link(to.join("empty/c:")).unwrap(),
            Path::new("../data")
        );
        assert_eq!(
            fs::read_link(to.join("start")).unwrap(),
            fs::canonicalize(&to).unwrap().join("game.exe")
        );
        let mode = fs::metadata(to.join("game.exe"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o755);
    }
}
