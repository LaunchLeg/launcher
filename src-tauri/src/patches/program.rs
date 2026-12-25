//! Programs a registry's patches run: an `.exe` or a batch file the
//! downloads put in the instance folder, most often an installer.
//!
//! Unlike a script (`script`), a program has a window of its own and starts
//! as if the user had opened it in Explorer, so Windows asks for
//! administrator rights when it needs them. `find_programs` says what would
//! run: the file the registry names, or the ones in the folder that may be
//! it, best first, for the user to pick from. The frontend asks before every
//! run. `run_program` starts the picked file, when it is still the one that
//! was shown, and waits for it to close; `cancel_download` with the patch's
//! queue id stops it. Only Windows runs them.

use std::{
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use serde::Serialize;

use crate::{
    download::DownloadCancels,
    error::CommandError,
    files::confine::{existing_file, instance_root, relative_segments, UNSAFE_PATH},
    launch::find::{walk_files, ExecutableCandidate},
};

const BAD_FILE: &str = "errors.program.bad_file";
const TOO_LARGE: &str = "errors.script.too_large";
const MISSING: &str = "errors.program.missing";
const CHANGED: &str = "errors.program.changed";
#[cfg(not(windows))]
const UNSUPPORTED: &str = "errors.program.unsupported";
const START_FAILED: &str = "errors.program.start_failed";
#[cfg(windows)]
const NOT_ALLOWED: &str = "errors.program.not_allowed";
#[cfg(windows)]
const CANCELLED: &str = "errors.download.cancelled";

/// The longest batch file shown to the user, and so run
const MAX_BATCH_SIZE: u64 = 1024 * 1024;
/// Files offered to pick from
const MAX_PROGRAMS: usize = 30;

/// Parts of a path (lower case) that mark what a game brings along or an
/// uninstaller, listed after everything else
const HELPERS: &[&str] = &[
    "crash", "directx", "dotnet", "dxsetup", "oalinst", "physx", "prereq", "redist", "unins",
    "vcredist",
];

/// A file that can be run, as the user is shown it
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    /// Relative to the instance folder, with `/` between folders
    path: String,
    size: u64,
    /// A batch file's text
    content: Option<String>,
    /// Changes when the file does: `run_program` runs only the file shown
    stamp: String,
    /// Named like an installer
    likely: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramSearch {
    /// False when this system can't run them: the task is skipped
    runnable: bool,
    programs: Vec<Program>,
}

fn extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .map(|extension| extension.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn is_batch(path: &str) -> bool {
    matches!(extension(path).as_str(), "bat" | "cmd")
}

fn is_program(path: &str) -> bool {
    is_batch(path) || extension(path) == "exe"
}

/// How far down the list a file goes: 0 and 1 named like an installer,
/// 2 anything else, 3 what is hardly ever meant
fn rank(path: &str) -> u8 {
    let path = path.to_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    if HELPERS.iter().any(|part| path.contains(part)) {
        3
    } else if name.starts_with("setup") || name.starts_with("install") {
        0
    } else if name.contains("setup") || name.contains("install") {
        1
    } else {
        2
    }
}

/// Files in `root`, or in its folder `folder`, that may be the one to run, best first: named like an
/// installer, then nearest the top of the folder, then the largest
fn find(root: &Path, folder: Option<&str>) -> Result<Vec<ExecutableCandidate>, CommandError> {
    let segments = relative_segments(folder.unwrap_or_default())?;
    let mut start = root.to_path_buf();
    start.extend(&segments);
    // One that isn't there has none; a link out of the instance is refused
    let Ok(start) = std::fs::canonicalize(&start) else {
        return Ok(Vec::new());
    };
    if !start.starts_with(root) {
        return Err(UNSAFE_PATH.into());
    }
    let mut found = walk_files(
        &start,
        |name| !name.starts_with('.') && !name.to_lowercase().ends_with("_data"),
        |name, _| is_program(name),
    );
    found.sort_by_cached_key(|file| {
        (
            rank(&file.path),
            file.path.matches('/').count(),
            std::cmp::Reverse(file.size),
            file.path.to_lowercase(),
        )
    });
    found.truncate(MAX_PROGRAMS);
    let prefix: String = segments.iter().map(|part| format!("{part}/")).collect();
    for file in &mut found {
        file.path.insert_str(0, &prefix);
    }
    Ok(found)
}

fn stamp(file: &Path) -> Option<(u64, String)> {
    let meta = std::fs::metadata(file).ok()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    Some((
        meta.len(),
        format!("{}-{}", meta.len(), modified.as_nanos()),
    ))
}

/// `path` in `root` as the user is shown it; `None` when it isn't there
fn describe(root: &Path, path: &str) -> Result<Option<Program>, CommandError> {
    if !is_program(path) {
        return Err(CommandError::new(BAD_FILE).with("file", path));
    }
    let Some(file) = existing_file(root, path)? else {
        return Ok(None);
    };
    let missing = || CommandError::new(MISSING).with("file", path);
    // Before the text is read, so a change after it is noticed
    let (size, stamp) = stamp(&file).ok_or_else(missing)?;
    let content = if is_batch(path) {
        if size > MAX_BATCH_SIZE {
            return Err(TOO_LARGE.into());
        }
        let bytes = std::fs::read(&file).map_err(|_| missing())?;
        Some(String::from_utf8_lossy(&bytes).into_owned())
    } else {
        None
    };
    Ok(Some(Program {
        path: path.replace('\\', "/"),
        size,
        content,
        stamp,
        likely: rank(path) < 2,
    }))
}

fn search(
    root: &Path,
    file: Option<&str>,
    folder: Option<&str>,
) -> Result<Vec<Program>, CommandError> {
    match file {
        Some(file) => Ok(describe(root, file)?.into_iter().collect()),
        None => Ok(find(root, folder)?
            .iter()
            .filter_map(|found| describe(root, &found.path).ok().flatten())
            .collect()),
    }
}

/// What a program task would run in the instance folder `dir`: `file`, or
/// without one the files that may be it, in `folder` when given. Empty when there is none.
#[tauri::command(async)]
pub fn find_programs(
    dir: String,
    file: Option<String>,
    folder: Option<String>,
) -> Result<ProgramSearch, CommandError> {
    if !cfg!(windows) {
        return Ok(ProgramSearch {
            runnable: false,
            programs: Vec::new(),
        });
    }
    Ok(ProgramSearch {
        runnable: true,
        programs: search(&instance_root(&dir)?, file.as_deref(), folder.as_deref())?,
    })
}

/// The file to run, when it is still the one the user was shown
fn checked(root: &Path, path: &str, shown: &str) -> Result<PathBuf, CommandError> {
    if !is_program(path) {
        return Err(CommandError::new(BAD_FILE).with("file", path));
    }
    let missing = || CommandError::new(MISSING).with("file", path);
    let file = existing_file(root, path)?.ok_or_else(missing)?;
    let (_, now) = stamp(&file).ok_or_else(missing)?;
    if now != shown {
        return Err(CommandError::new(CHANGED).with("file", path));
    }
    Ok(file)
}

/// Runs `file` of the instance folder `dir` in a window of its own, when it
/// still has the `stamp` `find_programs` gave, and waits until it closes.
/// Resolves with its exit code; `cancel_download` with `download_id` stops
/// it, and it then fails with the cancelled error.
#[tauri::command]
pub async fn run_program(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadCancels>,
    download_id: String,
    dir: String,
    file: String,
    args: Vec<String>,
    stamp: String,
) -> Result<u32, CommandError> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    let program = checked(&instance_root(&dir)?, &file, &stamp)?;
    let (run, cancel) = state.register(&download_id);
    let result = tauri::async_runtime::spawn_blocking(move || execute(&program, &args, &cancel))
        .await
        .unwrap_or_else(|_| Err(START_FAILED.into()));
    state.release(&download_id, run);
    result
}

#[cfg(not(windows))]
fn execute(
    _program: &Path,
    _args: &[String],
    _cancel: &tokio::sync::watch::Receiver<bool>,
) -> Result<u32, CommandError> {
    Err(UNSUPPORTED.into())
}

#[cfg(windows)]
use shell::execute;

#[cfg(windows)]
mod shell {
    use std::path::Path;

    use windows::{
        core::{HSTRING, PCWSTR},
        Win32::{
            Foundation::{CloseHandle, ERROR_CANCELLED, HANDLE, WAIT_OBJECT_0},
            System::{
                Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
                Threading::{GetExitCodeProcess, GetProcessId, WaitForSingleObject},
            },
            UI::{
                Shell::{
                    ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC,
                    SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
                },
                WindowsAndMessaging::{SHOW_WINDOW_CMD, SW_HIDE, SW_SHOWNORMAL},
            },
        },
    };

    use super::{CommandError, CANCELLED, NOT_ALLOWED, START_FAILED};
    use crate::{
        files::confine::display_path,
        launch::start::{quote_for_runtime, windows_dir},
    };

    /// How often a running program is looked at, in milliseconds
    const POLL: u32 = 250;
    /// How long a stopped one gets to be gone, in milliseconds
    const STOP_WAIT: u32 = 5_000;

    /// A process the shell started, closed when dropped
    struct Process(HANDLE);

    impl Process {
        fn pid(&self) -> u32 {
            // SAFETY: the handle is open for as long as self is
            unsafe { GetProcessId(self.0) }
        }

        /// Whether it ends within `timeout` milliseconds
        fn ended(&self, timeout: u32) -> bool {
            // SAFETY: as above
            unsafe { WaitForSingleObject(self.0, timeout) == WAIT_OBJECT_0 }
        }

        fn exit_code(&self) -> Option<u32> {
            let mut code = 0;
            // SAFETY: as above, and `code` outlives the call
            unsafe { GetExitCodeProcess(self.0, &mut code) }.ok()?;
            Some(code)
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            // SAFETY: the handle is ours and closed only here
            let _ = unsafe { CloseHandle(self.0) };
        }
    }

    /// The arguments as one command line. NSIS installers read the folder in
    /// a last `/D=` to the end of the line and take no quotes around it.
    pub(super) fn command_line(args: &[String]) -> String {
        let last = args.len().saturating_sub(1);
        args.iter()
            .enumerate()
            .map(|(index, arg)| {
                let special = |c: char| c.is_whitespace() || "\"&|<>^%()!,;=".contains(c);
                if index == last && arg.starts_with("/D=") && !arg.contains('"') {
                    arg.clone()
                } else if arg.is_empty() || arg.contains(special) {
                    quote_for_runtime(arg)
                } else {
                    arg.clone()
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// Starts `file` as Explorer would, asking for administrator rights when
    /// it needs them; the `runas` verb always asks
    fn open(
        file: &Path,
        params: &str,
        verb: Option<&str>,
        show: SHOW_WINDOW_CMD,
    ) -> Result<Process, CommandError> {
        let dir = HSTRING::from(file.parent().unwrap_or(file).as_os_str());
        let file = HSTRING::from(file.as_os_str());
        let params = HSTRING::from(params);
        let verb = verb.map(HSTRING::from);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
            lpVerb: verb
                .as_ref()
                .map_or(PCWSTR::null(), |verb| PCWSTR(verb.as_ptr())),
            lpFile: PCWSTR(file.as_ptr()),
            lpParameters: PCWSTR(params.as_ptr()),
            lpDirectory: PCWSTR(dir.as_ptr()),
            nShow: show.0,
            ..Default::default()
        };
        // SAFETY: a successful initialization is undone below, on this thread
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        // SAFETY: the strings `info` points to outlive the call
        let started = unsafe { ShellExecuteExW(&mut info) };
        if initialized {
            // SAFETY: balances the CoInitializeEx above
            unsafe { CoUninitialize() };
        }
        started.map_err(|error| {
            eprintln!("A program could not be started: {error}");
            CommandError::new(if error.code() == ERROR_CANCELLED.to_hresult() {
                NOT_ALLOWED
            } else {
                START_FAILED
            })
        })?;
        if info.hProcess.is_invalid() {
            return Err(START_FAILED.into());
        }
        Ok(Process(info.hProcess))
    }

    /// Stops the program and what it started. One with administrator rights
    /// can only be stopped with the same, so Windows asks for them; when the
    /// user refuses, it stays open.
    fn stop(process: &Process) {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let taskkill = windows_dir().join("System32").join("taskkill.exe");
        let args = [
            "/PID".to_string(),
            process.pid().to_string(),
            "/T".into(),
            "/F".into(),
        ];
        let stopped = std::process::Command::new(&taskkill)
            .args(&args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .is_ok_and(|output| output.status.success());
        if !stopped && !process.ended(0) {
            if let Ok(elevated) = open(&taskkill, &args.join(" "), Some("runas"), SW_HIDE) {
                elevated.ended(STOP_WAIT);
            }
        }
        process.ended(STOP_WAIT);
    }

    /// Runs the program and waits for it to close, or stops it on a cancel
    pub(super) fn execute(
        program: &Path,
        args: &[String],
        cancel: &tokio::sync::watch::Receiver<bool>,
    ) -> Result<u32, CommandError> {
        if *cancel.borrow() {
            return Err(CANCELLED.into());
        }
        let program = display_path(program.to_path_buf());
        let process = open(&program, &command_line(args), None, SW_SHOWNORMAL)?;
        // Its file activity counts as the launcher's on the Downloads page
        let _tracked = crate::download::activity::track_process(process.pid());
        while !process.ended(POLL) {
            if *cancel.borrow() {
                stop(&process);
                return Err(CANCELLED.into());
            }
        }
        process.exit_code().ok_or_else(|| START_FAILED.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn folder(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let dir = scratch(name);
        for (path, text) in files {
            let file = dir.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        instance_root(dir.to_str().unwrap()).unwrap()
    }

    #[test]
    fn finds_installers_first_and_helpers_last() {
        let root = folder(
            "program-find",
            &[
                ("a8f3.exe", "xxxx"),
                ("readme.txt", ""),
                ("unins000.exe", ""),
                ("_Redist/vcredist_x64.exe", ""),
                (".launcher-backup/setup.exe", ""),
                ("disc/Setup.EXE", ""),
                ("game-install.bat", "echo hi"),
            ],
        );
        let found = search(&root, None, None).unwrap();
        let paths: Vec<_> = found.iter().map(|program| program.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "disc/Setup.EXE",
                "game-install.bat",
                "a8f3.exe",
                "unins000.exe",
                "_Redist/vcredist_x64.exe",
            ]
        );
        assert_eq!(
            found
                .iter()
                .map(|program| program.likely)
                .collect::<Vec<_>>(),
            [true, true, false, false, false]
        );
        assert_eq!(found[1].content.as_deref(), Some("echo hi"));
        assert_eq!(found[0].content, None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn looks_only_in_the_given_folder() {
        let root = folder(
            "program-folder",
            &[
                ("Game.exe", ""),
                ("setup.exe", ""),
                ("_setup/a8f3.exe", ""),
                ("_setup/disc/install.exe", ""),
            ],
        );
        let paths = |folder: &str| -> Vec<String> {
            let found = search(&root, None, Some(folder)).unwrap();
            found.into_iter().map(|program| program.path).collect()
        };
        assert_eq!(
            paths("./_setup/"),
            ["_setup/disc/install.exe", "_setup/a8f3.exe"]
        );
        assert!(paths("missing/").is_empty());
        assert!(search(&root, None, Some("../")).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn takes_only_the_named_program() {
        let root = folder("program-named", &[("setup.exe", ""), ("setup.txt", "")]);
        assert_eq!(search(&root, Some("setup.exe"), None).unwrap().len(), 1);
        assert!(search(&root, Some("other.exe"), None).unwrap().is_empty());
        assert_eq!(
            search(&root, Some("setup.txt"), None).unwrap_err().key,
            BAD_FILE
        );
        assert!(search(&root, Some("../setup.exe"), None).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn runs_only_the_file_that_was_shown() {
        let root = folder("program-changed", &[("setup.exe", "one")]);
        let shown = search(&root, None, None).unwrap().remove(0);
        assert!(checked(&root, "setup.exe", &shown.stamp).is_ok());
        std::fs::write(root.join("setup.exe"), "another").unwrap();
        assert_eq!(
            checked(&root, "setup.exe", &shown.stamp).unwrap_err().key,
            CHANGED
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn quotes_arguments_but_not_an_nsis_folder() {
        let line = |args: &[&str]| {
            shell::command_line(&args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>())
        };
        assert_eq!(line(&[]), "");
        assert_eq!(line(&["/S", "a b"]), r#"/S "a b""#);
        assert_eq!(line(&["/S", r"/D=C:\My games"]), r"/S /D=C:\My games");
        assert_eq!(line(&[r"/DIR=C:\My games"]), r#""/DIR=C:\My games""#);
    }

    #[cfg(windows)]
    #[test]
    fn waits_for_a_batch_file_with_spaces_in_its_path() {
        let root = folder(
            "program run",
            &[(
                "my setup.bat",
                "@echo off\r\nping -n 2 127.0.0.1 > nul\r\necho %~1> done.txt\r\nexit /b 3\r\n",
            )],
        );
        let (_keep, cancel) = tokio::sync::watch::channel(false);
        let code = execute(&root.join("my setup.bat"), &["a b".into()], &cancel);
        assert_eq!(code, Ok(3));
        // In its own folder, with the argument in one piece
        let written = std::fs::read_to_string(root.join("done.txt")).unwrap();
        assert_eq!(written.trim(), "a b");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_cancel_stops_the_program() {
        let root = folder(
            "program-cancel",
            &[("wait.bat", "@ping -n 30 127.0.0.1 > nul\r\n")],
        );
        let (cancel, receiver) = tokio::sync::watch::channel(false);
        let started = std::time::Instant::now();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(500));
            let _ = cancel.send(true);
        });
        let result = execute(&root.join("wait.bat"), &[], &receiver);
        assert_eq!(result, Err(CommandError::new(CANCELLED)));
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        let _ = std::fs::remove_dir_all(root);
    }
}
