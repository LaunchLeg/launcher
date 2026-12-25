//! Detects and stops running games by reading the OS process list natively.
//!
//! Nothing here spawns a child process (no `tasklist`, `pgrep`, `taskkill`...),
//! so no console window can ever flash. A game counts as running when a
//! process belongs to `<install dir>/<executable>`, however it was started:
//! from the launcher, the file manager or a terminal. A game a tool opens
//! (an emulator, say) is the tool's process with the game's file among its
//! arguments, so two games on one tool are told apart.

use serde::Deserialize;
use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sysinfo::{
    Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, Signal, System, UpdateKind,
};

/// Process list shared between scans, so repeat scans stay cheap.
#[derive(Default, Clone)]
pub struct ProcessScanner(Arc<Mutex<Option<System>>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameTarget {
    /// Opaque identifier handed back for every running target.
    pub key: String,
    /// Directory the instance is installed in.
    pub dir: String,
    /// Executable, relative to `dir`.
    pub executable: String,
    /// For a game a tool opens: its file, a full path, which the tool's
    /// process has among its arguments. `dir` and `executable` are the tool's.
    #[serde(default)]
    pub file: Option<String>,
}

impl GameTarget {
    pub(crate) fn split(self) -> (String, GameFile) {
        let Self {
            key,
            dir,
            executable,
            file,
        } = self;
        (
            key,
            GameFile {
                dir,
                executable,
                file,
            },
        )
    }
}

/// A game to look for: its instance's folder and the executable in it, and
/// for a game a tool opens, the file the tool has among its arguments
#[derive(Debug, Clone, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameFile {
    pub dir: String,
    pub executable: String,
    #[serde(default)]
    pub file: Option<String>,
}

impl GameFile {
    pub(crate) fn new(dir: String, executable: String, file: Option<String>) -> Self {
        Self {
            dir,
            executable,
            file: file.filter(|file| !file.trim().is_empty()),
        }
    }
}

/// How long a game gets to exit on its own before it is force-killed.
const GRACE_PERIOD: Duration = Duration::from_secs(3);
const GRACE_POLL: Duration = Duration::from_millis(250);

/* Matching (pure, unit-tested below) */

/// Lower-cases, unifies separators and strips the Windows `\\?\` prefix, so
/// paths can be compared as plain strings. Windows and Wine are both
/// case-insensitive.
fn normalize(path: &str) -> String {
    let mut normalized = path.trim().replace('\\', "/").to_lowercase();
    if let Some(rest) = normalized.strip_prefix("//?/unc/") {
        normalized = format!("//{rest}");
    } else if let Some(rest) = normalized.strip_prefix("//?/") {
        normalized = rest.to_string();
    }
    while normalized.len() > 1 && normalized.ends_with('/') {
        normalized.pop();
    }
    normalized
}

/// The paths one game can be known by, already normalized.
#[derive(Debug, Clone, PartialEq)]
struct Matcher {
    /// Full paths of the executable (as configured, and with links resolved).
    exes: Vec<String>,
    /// Directories the game may use as working directory.
    dirs: Vec<String>,
    /// File name of the executable.
    file_name: String,
    /// For a game a tool opens: its file, normalized, as an argument of the
    /// tool's process.
    game_file: Option<String>,
}

impl Matcher {
    fn from_paths(exes: &[&str], dir: &str) -> Self {
        let mut matcher = Matcher {
            exes: Vec::new(),
            dirs: Vec::new(),
            file_name: String::new(),
            game_file: None,
        };
        let push = |list: &mut Vec<String>, value: String| {
            if !value.is_empty() && !list.contains(&value) {
                list.push(value);
            }
        };
        push(&mut matcher.dirs, normalize(dir));
        for exe in exes {
            let exe = normalize(exe);
            if let Some((parent, name)) = exe.rsplit_once('/') {
                push(&mut matcher.dirs, parent.to_string());
                if matcher.file_name.is_empty() {
                    matcher.file_name = name.to_string();
                }
            }
            push(&mut matcher.exes, exe);
        }
        matcher
    }

    /// Builds the matcher for an installed game, resolving links on disk.
    fn for_game(dir: &str, executable: &str) -> Self {
        let raw = Path::new(dir).join(executable);
        let raw_str = raw.to_string_lossy().into_owned();
        let canonical = raw
            .canonicalize()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_else(|_| raw_str.clone());
        Self::from_paths(&[&raw_str, &canonical], dir)
    }

    /// The matcher for a game to look for: a tool's with the game's file.
    fn for_file(game: &GameFile) -> Self {
        let mut matcher = Self::for_game(&game.dir, &game.executable);
        matcher.game_file = game.file.as_deref().map(normalize);
        matcher
    }

    /// Whether a process that is the program (see `matches`) has the game's
    /// file among these arguments. Without a file to look for, it does. An
    /// unreadable command line counts as having it: a game is never taken
    /// for stopped because its arguments couldn't be read.
    fn opens(&self, cmd: &[String]) -> bool {
        let Some(file) = &self.game_file else {
            return true;
        };
        cmd.is_empty()
            || cmd.iter().any(|arg| {
                let arg = normalize(arg);
                let arg = arg.trim_matches(|c: char| c == '"' || c == '\'');
                arg.strip_prefix("z:").unwrap_or(arg) == file || has_token(arg, file)
            })
    }

    /// Whether a process with this image path, arguments and working
    /// directory is the game. The full path always has to match: the file
    /// name alone never does, since two instances share it.
    fn matches(&self, exe: Option<&str>, cmd: &[String], cwd: Option<&str>) -> bool {
        // Native process: the image is the executable itself (always the
        // case on Windows).
        if exe.is_some_and(|exe| self.exes.contains(&normalize(exe))) {
            return true;
        }
        // Wine/Proton: the image is Wine, the game path is in the arguments.
        let in_game_dir = cwd.is_some_and(|cwd| self.dirs.contains(&normalize(cwd)));
        cmd.iter().any(|arg| {
            let arg = arg.replace('\\', "/").to_lowercase();
            let arg = arg.trim_start_matches(|c: char| c == '"' || c == '\'' || c.is_whitespace());
            // `Z:` is how Wine exposes the unix root
            let path = arg.strip_prefix("z:").unwrap_or(arg);
            self.exes.iter().any(|exe| starts_with_token(path, exe))
                || (in_game_dir
                    && !self.file_name.is_empty()
                    && starts_with_token(arg.strip_prefix("./").unwrap_or(arg), &self.file_name))
        })
    }
}

/// `token` is in `text` as a word of its own: what is before it starts the
/// text or is a quote or whitespace, and the token ends there (see
/// `starts_with_token`). Wine may put a whole command line in one argument,
/// where a path to the unix root starts with `z:`.
fn has_token(text: &str, token: &str) -> bool {
    text.match_indices(token).any(|(at, _)| {
        let before = &text[..at];
        let before = before.strip_suffix("z:").unwrap_or(before);
        (before.is_empty()
            || before.ends_with(|c: char| c == '"' || c == '\'' || c.is_whitespace()))
            && starts_with_token(&text[at..], token)
    })
}

/// `text` begins with `token`, and the token ends there (end of string, a
/// quote or whitespace). Wine may put the whole command line in one argument.
/// Anchoring at the start keeps `/x/a/b/game.exe` from matching `/a/b/game.exe`.
fn starts_with_token(text: &str, token: &str) -> bool {
    text.strip_prefix(token).is_some_and(|tail| {
        tail.is_empty() || tail.starts_with(|c: char| c == '"' || c == '\'' || c.is_whitespace())
    })
}

/* Scanning */

fn refresh_kind() -> ProcessRefreshKind {
    // On Linux sysinfo also lists every thread as a process of its own, with
    // the same executable: a game would count once per thread
    let kind = ProcessRefreshKind::nothing()
        .without_tasks()
        .with_exe(UpdateKind::OnlyIfNotSet);
    // Arguments and working directory are only needed to recognise Wine
    // processes. Reading them on Windows is slow and can fail, and Wine
    // rewrites them after start-up, so they are re-read on every scan.
    if cfg!(windows) {
        kind
    } else {
        kind.with_cmd(UpdateKind::Always)
            .with_cwd(UpdateKind::Always)
    }
}

fn with_system<T>(
    scanner: &ProcessScanner,
    run: impl FnOnce(&mut System) -> T,
) -> Result<T, String> {
    let mut guard = scanner
        .0
        .lock()
        .map_err(|_| "errors.launcher.process_scan_failed".to_string())?;
    if guard.is_none() {
        *guard =
            Some(System::new().map_err(|_| "errors.launcher.process_scan_failed".to_string())?);
    }
    let system = guard
        .as_mut()
        .ok_or_else(|| "errors.launcher.process_scan_failed".to_string())?;
    Ok(run(system))
}

/// PIDs of the processes that belong to the game right now.
fn find_pids(system: &mut System, matcher: &Matcher) -> Vec<Pid> {
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh_kind());
    matching_pids(system, matcher)
}

/// PIDs of the game's processes in a list just refreshed. For a game a tool
/// opens, the tool's processes that have its file among their arguments; on
/// Windows those are read only for the tool's processes, where reading them
/// is slow.
fn matching_pids(system: &mut System, matcher: &Matcher) -> Vec<Pid> {
    let own_pid = std::process::id();
    let pids: Vec<Pid> = system
        .processes()
        .iter()
        .filter(|(pid, _)| pid.as_u32() != own_pid)
        .filter(|(_, process)| process_matches(process, matcher))
        .map(|(pid, _)| *pid)
        .collect();
    if matcher.game_file.is_none() || pids.is_empty() {
        return pids;
    }
    if cfg!(windows) {
        let kind = ProcessRefreshKind::nothing()
            .without_tasks()
            .with_cmd(UpdateKind::Always);
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), false, kind);
    }
    pids.into_iter()
        .filter(|pid| {
            system.process(*pid).is_none_or(|process| {
                let cmd: Vec<String> = process
                    .cmd()
                    .iter()
                    .map(|arg| arg.to_string_lossy().into_owned())
                    .collect();
                matcher.opens(&cmd)
            })
        })
        .collect()
}

fn process_matches(process: &sysinfo::Process, matcher: &Matcher) -> bool {
    // A process that already exited stays listed on Linux until its parent
    // collects it. It holds no files and cannot be stopped again.
    if matches!(
        process.status(),
        ProcessStatus::Zombie | ProcessStatus::Dead
    ) {
        return false;
    }
    // A thread is part of a process that is matched on its own
    if process.thread_kind().is_some() {
        return false;
    }
    let exe = process.exe();
    let exe_str = exe.map(|path| path.to_string_lossy().into_owned());
    let cmd: Vec<String> = process
        .cmd()
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let cwd = process
        .cwd()
        .map(|path| path.to_string_lossy().into_owned());
    if matcher.matches(exe_str.as_deref(), &cmd, cwd.as_deref()) {
        return true;
    }
    // Same file name but a different spelling of the path (junction, symlink,
    // short name): resolve it on disk before giving up.
    let Some(exe) = exe else { return false };
    let same_name = exe
        .file_name()
        .is_some_and(|name| normalize(&name.to_string_lossy()) == matcher.file_name);
    same_name
        && exe.canonicalize().is_ok_and(|resolved| {
            matcher
                .exes
                .contains(&normalize(&resolved.to_string_lossy()))
        })
}

/// Returns the keys of the given games that are running right now. What is
/// about to touch a game's files asks this; what only shows it goes by the
/// watcher (`watch`).
#[tauri::command]
pub async fn running_games(
    scanner: tauri::State<'_, ProcessScanner>,
    targets: Vec<GameTarget>,
) -> Result<Vec<String>, String> {
    let targets: Vec<(String, GameFile)> = targets.into_iter().map(GameTarget::split).collect();
    let games = targets.iter().map(|(_, game)| game.clone()).collect();
    let running = scan(scanner.inner().clone(), games).await?;
    Ok(targets
        .into_iter()
        .filter(|(_, game)| running.contains(game))
        .map(|(key, _)| key)
        .collect())
}

/// How long a launched game may take to show up as a process; a watcher
/// gives up on it after that
pub(crate) const START_GRACE: Duration = Duration::from_secs(120);

/// Whether a watched game is over: it ran and is gone, or it never showed up
/// within the grace period
pub(crate) fn game_ended(seen: bool, running: bool, waited: Duration) -> bool {
    !running && (seen || waited >= START_GRACE)
}

/// Whether the game in `dir` runs right now; for the backend, before it
/// touches the game's files
pub(crate) async fn game_running(scanner: ProcessScanner, game: GameFile) -> Result<bool, String> {
    Ok(!scan(scanner, vec![game]).await?.is_empty())
}

/// Those of the games that run, by one look at the process list
pub(crate) async fn scan(
    scanner: ProcessScanner,
    games: Vec<GameFile>,
) -> Result<HashSet<GameFile>, String> {
    if games.is_empty() {
        return Ok(HashSet::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let matchers: Vec<(GameFile, Matcher)> = games
            .into_iter()
            .map(|game| {
                let matcher = Matcher::for_file(&game);
                (game, matcher)
            })
            .collect();
        with_system(&scanner, |system| {
            system.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh_kind());
            matchers
                .into_iter()
                .filter(|(_, matcher)| !matching_pids(system, matcher).is_empty())
                .map(|(game, _)| game)
                .collect()
        })
    })
    .await
    .map_err(|_| "errors.launcher.process_scan_failed".to_string())?
}

/// A Windows game that runs through Proton on Linux
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StopProton {
    /// The instance's own prefix folder; `.proton` next to the game when not set
    pub prefix: Option<String>,
}

/// Ends every process of the game and returns how many were ended.
///
/// On Linux the game is asked to exit first and only force-killed when it is
/// still alive after a short grace period. Windows has no equivalent signal,
/// so the processes are terminated right away.
#[tauri::command]
pub async fn stop_game(
    scanner: tauri::State<'_, ProcessScanner>,
    dir: String,
    executable: String,
    // For a game a tool opens: its file, so only the tool's process that has
    // it stops (see GameFile)
    file: Option<String>,
    // Given for a Windows game on Linux, unless another running instance
    // shares its prefix: then Wine is left running for that one
    proton: Option<StopProton>,
) -> Result<u32, String> {
    let scanner = scanner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let game = GameFile::new(dir.clone(), executable.clone(), file);
        let stopped = stop_matching(&scanner, &Matcher::for_file(&game))?;
        if let Some(prefix) = proton.and_then(|proton| wine_prefix(&dir, &executable, proton)) {
            end_wineserver(&scanner, &prefix)?;
        }
        Ok(stopped)
    })
    .await
    .map_err(|_| "errors.launcher.stop_failed".to_string())?
}

/// The processes Stop ended. On Windows they end with an error code, which
/// is not the game's own (see `start`).
static STOPPED: Mutex<BTreeSet<u32>> = Mutex::new(BTreeSet::new());

/// Whether Stop ended this process; asked once, as its id is used again
pub(crate) fn was_stopped(pid: u32) -> bool {
    STOPPED.lock().is_ok_and(|mut stopped| stopped.remove(&pid))
}

/// Whether any program from this folder runs right now
pub(crate) async fn runs_in(dir: PathBuf) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = |path: &Path| format!("{}/", normalize(&path.to_string_lossy()));
        let mut folders = vec![folder(&dir)];
        folders.extend(dir.canonicalize().map(|dir| folder(&dir)));
        let Ok(mut system) = System::new() else {
            return false;
        };
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh_kind());
        system.processes().values().any(|process| {
            process.exe().is_some_and(|exe| {
                let exe = normalize(&exe.to_string_lossy());
                folders.iter().any(|folder| exe.starts_with(folder))
            })
        })
    })
    .await
    .unwrap_or(false)
}

/// Whether Wine runs in a Windows game's prefix yet. umu's first launch
/// spends minutes preparing the Steam Linux Runtime before it does, while
/// `umu-run` already counts as the game running.
#[tauri::command]
pub async fn wine_running(
    scanner: tauri::State<'_, ProcessScanner>,
    dir: String,
    executable: String,
    proton: StopProton,
) -> Result<bool, String> {
    let scanner = scanner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(prefix) = wine_prefix(&dir, &executable, proton) else {
            return Ok(false);
        };
        with_system(&scanner, |system| !wineservers(system, &prefix).is_empty())
    })
    .await
    .map_err(|_| "errors.launcher.process_scan_failed".to_string())?
}

/// The wineservers of a prefix (a real path). Found by their environment,
/// so it does not matter which Proton build or runner started them, or
/// whether the launcher did.
fn wineservers(system: &mut System, prefix: &Path) -> Vec<Pid> {
    let kind = ProcessRefreshKind::nothing()
        .without_tasks()
        .with_environ(UpdateKind::Always);
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    system
        .processes()
        .iter()
        .filter(|(_, process)| process.thread_kind().is_none())
        .filter(|(_, process)| process.name().to_string_lossy().starts_with("wineserver"))
        .filter(|(_, process)| {
            wineprefix_of(process).is_some_and(|value| same_prefix(&value, prefix))
        })
        .map(|(pid, _)| *pid)
        .collect()
}

/// Wine's prefix (`<compat data>/pfx`) as its real path, when it exists
fn wine_prefix(dir: &str, executable: &str, proton: StopProton) -> Option<PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let exe = Path::new(dir).join(executable);
    let home = dirs::home_dir()?;
    let compat = super::compat::command::prefix_dir(proton.prefix.as_deref(), &exe, &home)?;
    std::fs::canonicalize(compat.join("pfx")).ok()
}

/// Whether a process's `WINEPREFIX` is `prefix` (a real path). Proton writes
/// it as `<compat data>/pfx/`; under umu `pfx` links to the folder itself.
pub fn same_prefix(value: &str, prefix: &Path) -> bool {
    let value = value.trim();
    !value.is_empty()
        && std::fs::canonicalize(value.trim_end_matches('/')).is_ok_and(|path| path == prefix)
}

/// The `WINEPREFIX` a process was started with
fn wineprefix_of(process: &sysinfo::Process) -> Option<String> {
    process.environ().iter().find_map(|entry| {
        entry
            .to_str()?
            .strip_prefix("WINEPREFIX=")
            .map(str::to_string)
    })
}

/// Ends the prefix's wineserver, which takes every Wine process of the prefix
/// with it (services, winedevice and the like that outlive the game). As
/// `wineserver -k` does: SIGINT, then SIGKILL for one that stays.
fn end_wineserver(scanner: &ProcessScanner, prefix: &Path) -> Result<(), String> {
    let find = |system: &mut System| wineservers(system, prefix);
    let found = with_system(scanner, |system| {
        let pids = find(system);
        for pid in &pids {
            if let Some(process) = system.process(*pid) {
                if process.kill_with(Signal::Interrupt).is_none() {
                    process.kill();
                }
            }
        }
        !pids.is_empty()
    })?;
    if !found {
        return Ok(());
    }
    let mut waited = Duration::ZERO;
    loop {
        std::thread::sleep(GRACE_POLL);
        waited += GRACE_POLL;
        let remaining = with_system(scanner, |system| {
            let pids = find(system);
            if waited >= GRACE_PERIOD {
                for pid in &pids {
                    if let Some(process) = system.process(*pid) {
                        process.kill();
                    }
                }
            }
            pids.len()
        })?;
        // One that outlives SIGKILL is not the launcher's to report
        if remaining == 0 || waited >= GRACE_PERIOD + GRACE_POLL * 4 {
            return Ok(());
        }
    }
}

fn stop_matching(scanner: &ProcessScanner, matcher: &Matcher) -> Result<u32, String> {
    let found = with_system(scanner, |system| {
        let pids = find_pids(system, matcher);
        // Before they end, as their end is told at once
        if let Ok(mut stopped) = STOPPED.lock() {
            stopped.extend(pids.iter().map(|pid| pid.as_u32()));
        }
        for pid in &pids {
            if let Some(process) = system.process(*pid) {
                // `None` means the platform has no such signal (Windows)
                if process.kill_with(Signal::Term).is_none() {
                    process.kill();
                }
            }
        }
        pids.len() as u32
    })?;
    if found == 0 {
        return Ok(0);
    }

    // Give the game time to exit, then force whatever is left
    let mut waited = Duration::ZERO;
    loop {
        std::thread::sleep(GRACE_POLL);
        waited += GRACE_POLL;
        let remaining = with_system(scanner, |system| {
            let pids = find_pids(system, matcher);
            if waited >= GRACE_PERIOD {
                for pid in &pids {
                    if let Some(process) = system.process(*pid) {
                        process.kill();
                    }
                }
            }
            pids.len()
        })?;
        if remaining == 0 {
            return Ok(found);
        }
        if waited >= GRACE_PERIOD + GRACE_POLL * 4 {
            // Still there after being force-killed: not ours to end
            return Err("errors.launcher.stop_failed".to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_watched_game_ends_once_it_ran_and_is_gone() {
        let soon = Duration::from_secs(5);
        // Starting: the game isn't a process yet
        assert!(!game_ended(false, false, soon));
        // Running, then gone
        assert!(!game_ended(true, true, soon));
        assert!(game_ended(true, false, soon));
        // Never showed up: over after the grace period
        assert!(game_ended(false, false, START_GRACE));
        // Still running long after: not over
        assert!(!game_ended(true, true, START_GRACE * 10));
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| arg.to_string()).collect()
    }

    fn windows_game() -> Matcher {
        Matcher::from_paths(
            &[r"D:\Games\LaunchLeg\example.game\1.38.7.9\csgo.exe"],
            r"D:\Games\LaunchLeg\example.game\1.38.7.9",
        )
    }

    fn linux_game() -> Matcher {
        Matcher::from_paths(
            &["/home/user/Games/LaunchLeg/example.game/1.38.7.9/csgo.exe"],
            "/home/user/Games/LaunchLeg/example.game/1.38.7.9",
        )
    }

    #[test]
    fn normalizes_windows_paths() {
        assert_eq!(normalize(r"\\?\C:\Games\X\"), "c:/games/x");
        assert_eq!(normalize(r"\\?\UNC\host\share\x"), "//host/share/x");
        assert_eq!(normalize("C:/Games/X/Game.EXE"), "c:/games/x/game.exe");
        assert_eq!(normalize("/"), "/");
    }

    #[test]
    fn windows_matches_image_path_ignoring_case_and_prefix() {
        let game = windows_game();
        assert!(game.matches(
            Some(r"d:\games\launchleg\EXAMPLE.GAME\1.38.7.9\CSGO.EXE"),
            &[],
            None
        ));
        assert!(game.matches(
            Some(r"\\?\D:\Games\LaunchLeg\example.game\1.38.7.9\csgo.exe"),
            &[],
            None
        ));
    }

    #[test]
    fn same_exe_name_in_another_instance_does_not_match() {
        let game = windows_game();
        assert!(!game.matches(
            Some(r"D:\Games\LaunchLeg\example.game\1.38.7.8\csgo.exe"),
            &[],
            None
        ));
        assert!(!game.matches(Some(r"C:\Steam\steamapps\csgo.exe"), &[], None));
        // The bare name is not enough without the working directory
        assert!(!game.matches(None, &args(&["csgo.exe"]), None));
        assert!(!game.matches(None, &args(&["csgo.exe"]), Some(r"C:\Other")));
    }

    #[test]
    fn unreadable_process_does_not_match() {
        assert!(!windows_game().matches(None, &[], None));
    }

    #[test]
    fn wine_matches_z_drive_path() {
        let game = linux_game();
        let wine = Some("/usr/lib/wine/wine64-preloader");
        assert!(game.matches(
            wine,
            &args(&[
                r"Z:\home\user\Games\LaunchLeg\example.game\1.38.7.9\csgo.exe",
                "-steam"
            ]),
            None
        ));
        // Whole command line in a single argument, quoted or not
        assert!(game.matches(
            wine,
            &args(&[r"Z:\home\user\Games\LaunchLeg\example.game\1.38.7.9\csgo.exe -steam"]),
            None
        ));
        assert!(game.matches(
            wine,
            &args(&[r#""Z:\home\user\Games\LaunchLeg\example.game\1.38.7.9\CSGO.exe" -steam"#]),
            None
        ));
    }

    #[test]
    fn wine_matches_unix_path_argument() {
        let game = linux_game();
        // e.g. `proton run <exe>` and the Wine process started from it
        assert!(game.matches(
            Some("/usr/bin/python3"),
            &args(&[
                "/opt/proton/proton",
                "run",
                "/home/user/Games/LaunchLeg/example.game/1.38.7.9/csgo.exe"
            ]),
            None
        ));
    }

    #[test]
    fn wine_matches_bare_name_in_game_dir() {
        let game = linux_game();
        let wine = Some("/usr/lib/wine/wine64-preloader");
        let cwd = Some("/home/user/Games/LaunchLeg/example.game/1.38.7.9");
        assert!(game.matches(wine, &args(&["csgo.exe", "-steam"]), cwd));
        assert!(game.matches(wine, &args(&["./csgo.exe"]), cwd));
        assert!(game.matches(wine, &args(&["wine", "CSGO.EXE"]), cwd));
        // A different program started from the game folder
        assert!(!game.matches(wine, &args(&["csgo.exe.bak"]), cwd));
        assert!(!game.matches(Some("/usr/bin/bash"), &args(&["bash"]), cwd));
    }

    #[test]
    fn matches_every_way_the_launcher_starts_proton() {
        let game = linux_game();
        let exe = "/home/user/Games/LaunchLeg/example.game/1.38.7.9/csgo.exe";
        let python = Some("/usr/bin/python3.12");
        // umu-launcher (a Python script)
        assert!(game.matches(
            python,
            &args(&["python3", "/usr/bin/umu-run", exe, "-steam"]),
            None
        ));
        // The proton script, with Steam's verb
        assert!(game.matches(
            python,
            &args(&[
                "python3",
                "/opt/GE-Proton10-25/proton",
                "waitforexitandrun",
                exe
            ]),
            None
        ));
        // Behind a wrapper
        assert!(game.matches(
            Some("/usr/bin/gamemoderun"),
            &args(&[
                "gamemoderun",
                "mangohud",
                "/opt/GE-Proton10-25/proton",
                "waitforexitandrun",
                exe
            ]),
            None
        ));
        // Inside the Steam Linux Runtime container
        assert!(game.matches(
            Some("/usr/lib/pressure-vessel/from-host/bin/pv-adverb"),
            &args(&[
                "/usr/lib/pressure-vessel/from-host/bin/pv-adverb",
                "--exit-with-parent",
                "--",
                "/opt/GE-Proton10-25/proton",
                "waitforexitandrun",
                exe,
            ]),
            None
        ));
        // The same tools running another game do not count
        assert!(!game.matches(
            python,
            &args(&[
                "python3",
                "/usr/bin/umu-run",
                "/home/user/Games/Other/game.exe"
            ]),
            None
        ));
    }

    #[test]
    fn matches_a_native_game_in_a_steam_runtime() {
        let dir = "/home/user/Games/csgo";
        let exe = "/home/user/Games/csgo/csgo_linux64";
        let game = Matcher::from_paths(&[exe], dir);
        let steam = "/home/user/.steam/steam/steamapps/common";
        // Scout inside soldier, as Steam chains them
        assert!(game.matches(
            Some("/bin/bash"),
            &args(&[
                "/bin/bash",
                &format!("{steam}/SteamLinuxRuntime_soldier/_v2-entry-point"),
                "--verb=waitforexitandrun",
                "--",
                &format!("{steam}/SteamLinuxRuntime/scout-on-soldier-entry-point-v2"),
                "--",
                exe,
                "-game",
                "csgo",
            ]),
            None
        ));
        // Scout's LD_LIBRARY_PATH runtime
        assert!(game.matches(
            Some("/bin/bash"),
            &args(&[
                "/bin/bash",
                "/home/user/.steam/steam/ubuntu12_32/steam-runtime/run.sh",
                exe
            ]),
            None
        ));
        // The game itself, once the runtime hands over
        assert!(game.matches(Some(exe), &args(&[exe, "-game", "csgo"]), None));
        // The same runtime running another game does not count
        assert!(!game.matches(
            Some("/bin/bash"),
            &args(&[
                "/bin/bash",
                "/home/user/.steam/steam/ubuntu12_32/steam-runtime/run.sh",
                "/home/user/Games/other/game"
            ]),
            None
        ));
    }

    #[cfg(unix)]
    #[test]
    fn wineprefix_matches_through_pfx_and_umus_link() {
        let base = std::env::temp_dir().join(format!("launcher-pfx-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        // Direct Proton: a real pfx folder
        let direct = base.join("direct/.proton");
        std::fs::create_dir_all(direct.join("pfx")).unwrap();
        let prefix = std::fs::canonicalize(direct.join("pfx")).unwrap();
        assert!(same_prefix(&format!("{}/pfx/", direct.display()), &prefix));
        assert!(!same_prefix(&format!("{}", direct.display()), &prefix));
        // umu: pfx links to the folder itself
        let umu = base.join("umu/.proton");
        std::fs::create_dir_all(&umu).unwrap();
        std::os::unix::fs::symlink(".", umu.join("pfx")).unwrap();
        let prefix = std::fs::canonicalize(umu.join("pfx")).unwrap();
        assert!(same_prefix(&format!("{}/pfx/", umu.display()), &prefix));
        assert!(same_prefix(&format!("{}", umu.display()), &prefix));
        assert!(!same_prefix("", &prefix));
        assert!(!same_prefix(&format!("{}/pfx", direct.display()), &prefix));
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn path_must_be_anchored_at_argument_start() {
        let game = Matcher::from_paths(&["/a/b/game.exe"], "/a/b");
        assert!(!game.matches(None, &args(&["/x/a/b/game.exe"]), None));
        assert!(!game.matches(None, &args(&[r"Z:\x\a\b\game.exe"]), None));
        assert!(!game.matches(None, &args(&["/a/b/game.exe.old"]), None));
        // A script that merely mentions the path, like the launcher's own
        // `sh -c` wrapper
        assert!(!game.matches(None, &args(&["sh", "-c", "proton run /a/b/game.exe"]), None));
        assert!(game.matches(None, &args(&["/a/b/game.exe"]), None));
    }

    #[test]
    fn other_drive_letters_are_not_the_unix_root() {
        let game = linux_game();
        assert!(!game.matches(
            None,
            &args(&[r"C:\home\user\Games\LaunchLeg\example.game\1.38.7.9\csgo.exe"]),
            None
        ));
    }

    // The tests that spawn helper processes see each other's: one at a time
    static REAL_PROCESSES: Mutex<()> = Mutex::new(());

    /// Not a real test: the process `finds_and_stops_a_real_process` spawns.
    #[test]
    #[ignore = "helper process for finds_and_stops_a_real_process"]
    fn sleeper() {
        std::thread::sleep(Duration::from_secs(60));
    }

    /// Scans the real process list. The child is this test binary itself, so
    /// its path is unique on the machine and nothing else can be stopped.
    #[test]
    fn finds_and_stops_a_real_process() {
        let _one = REAL_PROCESSES.lock().unwrap_or_else(|e| e.into_inner());
        let image = std::env::current_exe().expect("test binary path");
        let dir = image.parent().unwrap().to_string_lossy().into_owned();
        let name = image.file_name().unwrap().to_string_lossy().into_owned();
        let mut child = std::process::Command::new(&image)
            .args(["--exact", "launch::process::tests::sleeper", "--ignored"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn helper process");
        let child_pid = Pid::from_u32(child.id());

        let scanner = ProcessScanner::default();
        let game = Matcher::for_game(&dir, &name);
        let elsewhere = Matcher::for_game(&std::env::temp_dir().to_string_lossy(), &name);
        let (found, found_elsewhere) = with_system(&scanner, |system| {
            (find_pids(system, &game), find_pids(system, &elsewhere))
        })
        .unwrap();
        // Found by full path; this process itself is never reported; the same
        // file name in another folder is a different game.
        assert_eq!(found, vec![child_pid]);
        assert!(found_elsewhere.is_empty());

        // The watcher tells its followers of it, and of its end
        let watcher = crate::launch::watch::GameWatcher::default();
        let mut looks = watcher.follow(GameFile::new(dir.clone(), name.clone(), None));
        let mut look = || {
            tauri::async_runtime::block_on(async {
                watcher
                    .look(|| false, |games| scan(scanner.clone(), games))
                    .await;
                looks.next().await
            })
        };
        assert_eq!(look(), Some(true));
        assert_eq!(stop_matching(&scanner, &game), Ok(1));
        child.wait().expect("helper process exits");
        assert_eq!(look(), Some(false));
        let after = with_system(&scanner, |system| find_pids(system, &game)).unwrap();
        assert!(after.is_empty());

        // Nothing left to stop
        assert_eq!(stop_matching(&scanner, &game), Ok(0));
    }

    #[test]
    fn a_tool_runs_the_game_whose_file_it_has() {
        let mut eden = Matcher::from_paths(&["/t/eden/app/eden.exe"], "/t/eden/app");
        eden.game_file = Some(normalize(r"C:\Games\Pack (1)\a b.nsp"));
        let exe = Some("/t/eden/app/eden.exe");
        assert!(eden.matches(exe, &[], None));
        assert!(eden.opens(&args(&[
            "eden.exe",
            "-f",
            "-g",
            r"C:\Games\Pack (1)\a b.nsp"
        ])));
        assert!(eden.opens(&args(&["eden.exe", "-g", r#""c:/games/pack (1)/a b.nsp""#])));
        // Wine: one argument holding the whole command line, from the unix root
        assert!(eden.opens(&args(&[r#"eden.exe -g "Z:C:\Games\Pack (1)\a b.nsp""#])));
        assert!(!eden.opens(&args(&["eden.exe", "-g", r"C:\Games\Pack (1)\a b.nsp.bak"])));
        assert!(!eden.opens(&args(&["eden.exe", "-g", r"C:\Games\Pack (2)\a b.nsp"])));
        assert!(!eden.opens(&args(&["eden.exe"])));
        // Not read: taken as the game, never as stopped
        assert!(eden.opens(&[]));
    }

    /// Two games on one tool, told apart by their files: the helper process
    /// is the tool, run twice with a different file each.
    #[test]
    fn tells_two_games_on_one_tool_apart() {
        let _one = REAL_PROCESSES.lock().unwrap_or_else(|e| e.into_inner());
        let image = std::env::current_exe().expect("test binary path");
        let dir = image.parent().unwrap().to_string_lossy().into_owned();
        let name = image.file_name().unwrap().to_string_lossy().into_owned();
        let games = std::env::temp_dir().join("launcher tool test (1) & co");
        let file = |game: &str| games.join(game).to_string_lossy().into_owned();
        let spawn = |game: &str| {
            std::process::Command::new(&image)
                .args(["--exact", "launch::process::tests::sleeper", "--ignored"])
                .arg(file(game))
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .expect("spawn helper process")
        };
        let mut first = spawn("first game.nsp");
        let target = |game: &str| GameFile::new(dir.clone(), name.clone(), Some(file(game)));
        let scanner = ProcessScanner::default();
        // The tool itself, without a file: running while a game on it runs
        let alone = GameFile::new(dir.clone(), name.clone(), None);
        let running = tauri::async_runtime::block_on(scan(
            scanner.clone(),
            vec![
                target("first game.nsp"),
                target("second game.nsp"),
                alone.clone(),
            ],
        ))
        .unwrap();
        assert!(running.contains(&target("first game.nsp")));
        assert!(!running.contains(&target("second game.nsp")));
        assert!(running.contains(&alone));
        // Stopping one leaves the other
        let mut second = spawn("second game.nsp");
        assert_eq!(
            stop_matching(&scanner, &Matcher::for_file(&target("first game.nsp"))),
            Ok(1)
        );
        first.wait().expect("helper process exits");
        let running = tauri::async_runtime::block_on(scan(
            scanner.clone(),
            vec![target("first game.nsp"), target("second game.nsp")],
        ))
        .unwrap();
        assert_eq!(running.len(), 1);
        assert!(running.contains(&target("second game.nsp")));
        let _ = second.kill();
        let _ = second.wait();
    }

    #[test]
    fn resolved_and_configured_paths_both_match() {
        let game = Matcher::from_paths(
            &[
                "/home/user/Games/app/game.exe",
                "/mnt/disk/Games/app/game.exe",
            ],
            "/home/user/Games/app",
        );
        assert!(game.matches(None, &args(&[r"Z:\mnt\disk\Games\app\game.exe"]), None));
        assert!(game.matches(None, &args(&["/home/user/Games/app/game.exe"]), None));
        assert!(game.matches(
            Some("/usr/bin/wine"),
            &args(&["game.exe"]),
            Some("/mnt/disk/Games/app")
        ));
    }
}
