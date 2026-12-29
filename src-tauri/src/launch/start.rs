//! Starting a game or a prefix tool, and reporting how it ends.
//!
//! The page says which file in which install folder to start and with what
//! arguments; the command line is built here. What it prints is kept in a
//! launch log, and the end comes to the page over a channel. Nothing here
//! stops the game: it outlives the launcher.

use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    process::{Child, Command},
    sync::mpsc,
};

use super::compat::{
    self,
    command::{LaunchCommand, Runner},
    LaunchRequest, PrefixRequest, ProtonRequest,
};
use crate::{
    error::CommandError,
    files::confine::{existing_file, relative_segments},
    launch::process,
};

const LAUNCH_FAILED: &str = "errors.launcher.launch_failed";
const UNSUPPORTED: &str = "errors.launcher.unsupported_os";
const MISSING: &str = "errors.launcher.executable_missing";
const REFUSED: &str = "errors.launcher.executable_refused";
const GAME_EXITED: &str = "errors.launcher.game_exited";
const CLOSED_EARLY: &str = "errors.launcher.game_closed_early";
const FAILED_EARLY: &str = "errors.launcher.game_failed_early";
const MISSING_LIBRARY: &str = "errors.launcher.missing_library";
const TOOL_FAILED: &str = "errors.proton.prefix_tool_failed";
const TOOL_EXITED: &str = "errors.proton.prefix_tool_exited";

/// How many lines of the game's output the log keeps
const LOG_LINES: usize = 2000;
/// How long new output waits before the log is written again
const LOG_WRITE_DELAY: Duration = Duration::from_secs(2);
/// A game that ends sooner than this after starting did not really start
const EARLY_EXIT: Duration = Duration::from_secs(10);
/// How long another program of a game gets to take over from the one that
/// ended, before that one's error counts
const HANDOVER: Duration = Duration::from_secs(2);
/// Exit codes of a Windows program that never started: a DLL isn't there, is
/// for another processor, or lacks a function the program uses
const LIBRARY_CODES: &[u32] = &[0xC000_0135, 0xC000_007B, 0xC000_0139, 0xC000_0138];
/// Exit codes of a shell whose game was ended by SIGINT, SIGKILL or SIGTERM
const STOPPED_CODES: &[i32] = &[130, 137, 143];

/// What the page hears after the start
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum GameEvent {
    /// What was started ended, however it ended
    Exited,
    /// It ended with an error; comes after `Exited`
    Failed(CommandError),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    /// The install folder
    dir: String,
    /// The file to start, relative to it
    executable: String,
    #[serde(default)]
    args: Vec<String>,
    /// The system the files are for
    variant: String,
    /// The registry's and the user's variables
    #[serde(default)]
    env: BTreeMap<String, String>,
    /// A command the game runs through on Linux, like `gamemoderun mangohud`
    #[serde(default)]
    wrapper: Vec<String>,
    #[serde(flatten)]
    proton: ProtonRequest,
    /// The Steam Linux Runtime the Linux files run in
    steam_runtime: Option<String>,
    /// The log's name; no log without it
    log_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrefixToolRequest {
    dir: String,
    executable: String,
    /// winecfg or winetricks
    action: String,
    /// winetricks' verbs
    #[serde(default)]
    verbs: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    #[serde(flatten)]
    proton: ProtonRequest,
    log_name: Option<String>,
}

/// Folders of the system's own programs. An install folder that leads there
/// would let the page run any of them (`cmd`, `sh`) with arguments of its
/// choice.
fn system_dirs() -> Vec<PathBuf> {
    let dirs: Vec<PathBuf> = if cfg!(windows) {
        vec![windows_dir()]
    } else {
        ["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/libexec"]
            .iter()
            .map(PathBuf::from)
            .collect()
    };
    dirs.into_iter()
        .filter_map(|dir| fs::canonicalize(dir).ok())
        .collect()
}

pub(crate) fn windows_dir() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| PathBuf::from("C:\\Windows"))
}

/// The full path of `executable` in the install folder `dir`, when it is a
/// file that is really in there and not one of the system's programs.
fn program_in(dir: &str, executable: &str) -> Result<PathBuf, CommandError> {
    let missing = || CommandError::new(MISSING).with("file", executable);
    let refused = || CommandError::new(REFUSED).with("file", executable);
    if !Path::new(dir).is_absolute() {
        return Err(refused());
    }
    let segments = relative_segments(executable).map_err(|_| refused())?;
    let root = fs::canonicalize(dir).map_err(|_| missing())?;
    let real = existing_file(&root, executable)
        .map_err(|_| refused())?
        .ok_or_else(missing)?;
    if system_dirs().iter().any(|system| real.starts_with(system)) {
        return Err(refused());
    }
    // As the page spells the folder: a game finds its files, and the
    // launcher the game, by that path
    let mut program = PathBuf::from(dir);
    program.extend(segments);
    if cfg!(windows) {
        // `start` reads what follows a forward slash as a switch
        program = PathBuf::from(program.to_string_lossy().replace('/', "\\"));
    }
    Ok(program)
}

/// The variables a command line for cmd hands its arguments over in
const CMD_ARG_VAR: &str = "__LAUNCHER_ARG_";
/// The one with the whole line that starts a batch file
const CMD_LINE_VAR: &str = "__LAUNCHER_LINE";

fn cmd_exe() -> PathBuf {
    windows_dir().join("System32").join("cmd.exe")
}

fn is_batch(program: &str) -> bool {
    Path::new(program).extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
    })
}

/// One argument as a program's C runtime reads it back, in quotes
pub(crate) fn quote_for_runtime(token: &str) -> String {
    let mut quoted = String::from("\"");
    let mut slashes = 0;
    for char in token.chars() {
        if char == '\\' {
            slashes += 1;
            continue;
        }
        if char == '"' {
            // A quote inside as "" keeps cmd's count of quotes even
            quoted.push_str(&"\\".repeat(slashes * 2));
            quoted.push_str("\"\"");
        } else {
            quoted.push_str(&"\\".repeat(slashes));
            quoted.push(char);
        }
        slashes = 0;
    }
    quoted.push_str(&"\\".repeat(slashes * 2));
    quoted.push('"');
    quoted
}

/// `cmd /c start "" <program> <args>` for Windows, without cmd reading the
/// arguments: one it would change (& | < > ^ % ! parentheses, spaces,
/// quotes, or none at all) goes in a variable, quoted, and cmd gets
/// %variable%. cmd puts variables in once, so what is in one stays as it is
/// (a file in "100% (a)\%TEMP%"). The variables are left in the game's
/// environment.
///
/// `start` runs a batch file through a cmd of its own, which reads the
/// file's path again without its quotes and may run another one (`a` for
/// `a,b.cmd`). So it starts that cmd itself, with a line in a variable that
/// this cmd puts in and only that one reads: `@%variable% <args>`. The `@`
/// keeps it from taking off the quotes.
fn cmd_start(program: &str, args: &[String]) -> (Vec<String>, BTreeMap<String, String>) {
    let mut env = BTreeMap::new();
    let mut words = Vec::new();
    for (index, token) in std::iter::once(program)
        .chain(args.iter().map(String::as_str))
        .enumerate()
    {
        // A name ends at these, an argument doesn't
        let ends = |c: char| index == 0 && ",;=".contains(c);
        let changed = |c: char| c.is_whitespace() || "\"&|<>^%()!".contains(c) || ends(c);
        if !token.is_empty() && !token.contains(changed) {
            words.push(token.to_string());
            continue;
        }
        let name = format!("{CMD_ARG_VAR}{index}");
        words.push(format!("%{name}%"));
        env.insert(name, quote_for_runtime(token));
    }
    let mut start: Vec<String> = ["/c", "start", ""].map(String::from).into();
    if is_batch(program) {
        env.insert(CMD_LINE_VAR.into(), format!("@{}", words.join(" ")));
        start.extend([
            cmd_exe().to_string_lossy().into_owned(),
            "/d".into(),
            "/c".into(),
            format!("%{CMD_LINE_VAR}%"),
        ]);
    } else {
        start.extend(words);
    }
    (start, env)
}

/// Arguments for `sh` that run a command from `compat`: `exec "$0" "$@"`
/// runs the program with its arguments untouched. Nothing is pasted into the
/// script but the names to unset, which are plain names (`unset_for`).
fn sh_exec(launch: &LaunchCommand) -> Vec<String> {
    let unset = if launch.unset.is_empty() {
        String::new()
    } else {
        format!("unset {}; ", launch.unset.join(" "))
    };
    let mut words = vec![
        "-c".into(),
        format!("{unset}exec \"$0\" \"$@\""),
        launch.program.clone(),
    ];
    words.extend_from_slice(&launch.args);
    words
}

/// Whether a Windows program has windows and no console, by its PE header.
/// Those start on their own; a console program and anything else go through
/// `start`, which gives them a console window.
fn is_windowed(program: &Path) -> bool {
    const WINDOWS_GUI: u16 = 2;
    let read = || -> std::io::Result<u16> {
        let mut file = fs::File::open(program)?;
        let mut mark = [0; 2];
        file.read_exact(&mut mark)?;
        let mut at = [0; 4];
        file.seek(SeekFrom::Start(0x3c))?;
        file.read_exact(&mut at)?;
        let header = u64::from(u32::from_le_bytes(at));
        file.seek(SeekFrom::Start(header))?;
        let mut signature = [0; 4];
        file.read_exact(&mut signature)?;
        if mark != *b"MZ" || signature != *b"PE\0\0" {
            return Ok(0);
        }
        // In the optional header, which follows the 20 bytes of the file
        // header, for 32 and 64-bit programs alike
        let mut subsystem = [0; 2];
        file.seek(SeekFrom::Start(header + 24 + 68))?;
        file.read_exact(&mut subsystem)?;
        Ok(u16::from_le_bytes(subsystem))
    };
    read().is_ok_and(|subsystem| subsystem == WINDOWS_GUI)
}

/// The variant of a launch that starts a Windows program itself, in place of
/// `cmd /c start`: only that one tells how the program ends
struct Direct {
    command: Command,
    /// The install folder, to see whether another of its programs took over
    dir: PathBuf,
}

/// A process ready to start, and what to report about it
struct Launch {
    command: Command,
    /// Tried first. When Windows won't start it (a program that asks for
    /// administrator rights needs the shell), `command` does.
    direct: Option<Direct>,
    runner: Runner,
    /// The log's first lines
    header: Vec<String>,
    log: Option<PathBuf>,
    /// A clean exit this soon counts as a failure that says nothing
    early_exit: bool,
    /// Exit codes that are not failures
    ok_codes: &'static [i32],
    /// The error for a failure, with `code` and `log`
    failure_key: &'static str,
}

fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).unwrap_or_default()
}

/// The name of a log's file: letters and digits of any alphabet stay, so two
/// versions don't share one. The page names it the same way (gameLog in
/// src/lib/system/logs.ts).
fn log_file_name(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| match c {
            '_' | '.' | '-' => c,
            c if c.is_alphanumeric() => c,
            _ => '_',
        })
        .collect();
    format!("{name}.log")
}

fn log_file(app: &tauri::AppHandle, name: Option<&str>) -> Option<PathBuf> {
    Some(logs_dir(app)?.join(log_file_name(name?)))
}

/// Where launch logs, and Proton's own, go
pub fn logs_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("logs"))
}

fn shell_command(launch: &LaunchCommand, dir: &str) -> Command {
    let mut command = Command::new("/bin/sh");
    command
        .args(sh_exec(launch))
        .envs(&launch.env)
        .current_dir(dir);
    command
}

fn prepare_game(app: &tauri::AppHandle, request: StartRequest) -> Result<Launch, CommandError> {
    let StartRequest {
        dir,
        executable,
        args,
        variant,
        env,
        wrapper,
        proton,
        steam_runtime,
        log_name,
    } = request;
    let usable = (variant == "windows" && cfg!(any(windows, target_os = "linux")))
        || (variant == "linux" && cfg!(target_os = "linux"));
    if !usable {
        return Err(UNSUPPORTED.into());
    }
    let program = program_in(&dir, &executable)?;
    let runtime = steam_runtime.filter(|kind| variant == "linux" && kind != "none");
    let mut header = vec![
        format!("Started: {}", iso(SystemTime::now())),
        format!("Folder: {dir}"),
        format!("Files for: {variant}"),
    ];
    if let Some(kind) = &runtime {
        header.push(format!("Steam Linux Runtime: {kind}"));
    }

    let mut direct = None;
    let (command, runner, command_line, added_env) = if cfg!(windows) {
        if is_windowed(&program) {
            let mut command = Command::new(&program);
            command.args(&args).envs(&env).current_dir(&dir);
            direct = Some(Direct {
                command,
                dir: PathBuf::from(&dir),
            });
        }
        let program = program.to_string_lossy().into_owned();
        let (words, arg_env) = cmd_start(&program, &args);
        let mut command = Command::new(cmd_exe());
        command
            .args(words)
            .envs(&env)
            .envs(arg_env)
            .current_dir(&dir);
        // The log shows what the game gets
        let mut line = vec![program];
        line.extend(args);
        (command, Runner::Native, line, env)
    } else {
        // Files that did not come from Steam may lack the permission
        #[cfg(unix)]
        if variant == "linux" {
            super::utils::make_executable(&program)
                .map_err(|_| CommandError::new(LAUNCH_FAILED))?;
        }
        let launch = compat::launch_command(
            app,
            LaunchRequest {
                exe: program,
                args,
                windows: variant == "windows",
                env,
                wrapper,
                proton,
                runtime,
                install_dir: PathBuf::from(&dir),
            },
        )?;
        let command = shell_command(&launch, &dir);
        let mut line = vec![launch.program];
        line.extend(launch.args);
        (command, launch.runner, line, launch.env)
    };
    header.extend([
        format!("Runner: {}", json(&runner).trim_matches('"')),
        format!("Command: {}", json(&command_line)),
        format!("Environment added: {}", json(&added_env)),
        String::new(),
    ]);
    Ok(Launch {
        command,
        direct,
        runner,
        header,
        log: log_file(app, log_name.as_deref()),
        // Not on Windows: there `start` hands the game off and returns at once
        early_exit: !cfg!(windows),
        ok_codes: &[],
        failure_key: GAME_EXITED,
    })
}

fn prepare_tool(
    app: &tauri::AppHandle,
    request: PrefixToolRequest,
) -> Result<Launch, CommandError> {
    let PrefixToolRequest {
        dir,
        executable,
        action,
        verbs,
        env,
        proton,
        log_name,
    } = request;
    let launch = compat::prefix_command(
        app,
        PrefixRequest {
            exe: program_in(&dir, &executable)?,
            env,
            proton,
            action: action.clone(),
            verbs,
        },
    )?;
    let command = shell_command(&launch, &dir);
    let runner = launch.runner;
    let mut line = vec![launch.program];
    line.extend(launch.args);
    Ok(Launch {
        command,
        direct: None,
        runner,
        header: vec![
            format!("Started: {}", iso(SystemTime::now())),
            format!("Tool: {action}"),
            format!("Runner: {}", json(&runner).trim_matches('"')),
            format!("Command: {}", json(&line)),
            format!("Environment added: {}", json(&launch.env)),
            String::new(),
        ],
        log: log_file(app, log_name.as_deref()),
        early_exit: false,
        // umu's winetricks ends with 1 when the verbs are already installed
        ok_codes: if action == "winetricks" && runner == Runner::Umu {
            &[1]
        } else {
            &[]
        },
        failure_key: TOOL_EXITED,
    })
}

/// The next piece of output: up to a line's end, or a carriage return that
/// redraws a progress line, whichever has arrived. `None` at the end.
async fn next_line(reader: &mut (impl AsyncBufReadExt + Unpin)) -> Option<String> {
    let mut line = Vec::new();
    loop {
        let available = reader.fill_buf().await.ok()?;
        if available.is_empty() {
            break;
        }
        let end = available
            .iter()
            .position(|byte| *byte == b'\n')
            .or_else(|| available.iter().position(|byte| *byte == b'\r'));
        let used = end.map_or(available.len(), |at| at + 1);
        line.extend_from_slice(&available[..used]);
        reader.consume(used);
        if end.is_some() {
            break;
        }
    }
    if line.is_empty() {
        return None;
    }
    while matches!(line.last(), Some(b'\n' | b'\r')) {
        line.pop();
    }
    // A line need not be UTF-8 (cmd writes in the console's code page)
    Some(String::from_utf8_lossy(&line).into_owned())
}

/// Sends every line of `stream` on, marked with where it came from
fn read_lines(
    stream: Option<impl AsyncRead + Unpin + Send + 'static>,
    name: &'static str,
    lines: mpsc::Sender<String>,
) {
    let Some(stream) = stream else { return };
    tauri::async_runtime::spawn(async move {
        let mut reader = BufReader::new(stream);
        while let Some(line) = next_line(&mut reader).await {
            if lines.send(format!("[{name}] {line}")).await.is_err() {
                break;
            }
        }
    });
}

/// The end of what the game printed, for its log
struct Log {
    file: Option<PathBuf>,
    header: Vec<String>,
    lines: VecDeque<String>,
}

impl Log {
    fn push(&mut self, line: String) {
        if self.lines.len() == LOG_LINES {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }

    /// Writes the log with `footer` as its last line; returns where it is,
    /// or `-` without one
    async fn write(&self, footer: &str) -> String {
        const NONE: &str = "-";
        let Some(file) = &self.file else {
            return NONE.into();
        };
        let mut text = String::new();
        for line in self.header.iter().chain(&self.lines) {
            text.push_str(line);
            text.push('\n');
        }
        text.push('\n');
        text.push_str(footer);
        let written = async {
            if let Some(dir) = file.parent() {
                tokio::fs::create_dir_all(dir).await?;
            }
            tokio::fs::write(file, text).await
        }
        .await;
        match written {
            Ok(()) => file.to_string_lossy().into_owned(),
            Err(error) => {
                eprintln!("The launch log could not be written: {error}");
                NONE.into()
            }
        }
    }
}

#[derive(Debug, PartialEq)]
enum Outcome {
    Fine,
    ClosedEarly,
    Failed(i32),
}

/// What an exit code means after running for `ran`
fn outcome(
    code: Option<i32>,
    signal: Option<i32>,
    ran: Duration,
    early_exit: bool,
    ok_codes: &[i32],
) -> Outcome {
    match code {
        // Ended by a signal, or by Stop (which asks with SIGTERM and then
        // uses SIGKILL; a shell reports that as 128 + the signal)
        None => Outcome::Fine,
        Some(code) if signal.is_some() || STOPPED_CODES.contains(&code) => Outcome::Fine,
        Some(code) if code == 0 || ok_codes.contains(&code) => {
            if early_exit && ran < EARLY_EXIT {
                Outcome::ClosedEarly
            } else {
                Outcome::Fine
            }
        }
        Some(code) => Outcome::Failed(code),
    }
}

/// An exit code as people look it up: Windows' own are known in hex
fn code_text(code: i32) -> String {
    if cfg!(windows) && code < 0 {
        format!("0x{:08X}", code.cast_unsigned())
    } else {
        code.to_string()
    }
}

/// What the exit code of a program started on its own means. Many games end
/// with an error code after a normal evening, so later ones say nothing.
fn direct_outcome(code: i32, ran: Duration) -> Option<&'static str> {
    if LIBRARY_CODES.contains(&code.cast_unsigned()) {
        return Some(MISSING_LIBRARY);
    }
    (code != 0 && ran < EARLY_EXIT).then_some(FAILED_EARLY)
}

/// Starts a Windows program itself. It gets no pipes: they would break when
/// the launcher closes, and a game writing into them could fail on that.
fn spawn_direct(command: &mut Command) -> std::io::Result<Child> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

/// Waits for a program started on its own, one of those in `dir`, and
/// reports it when it did not really start
async fn follow_direct(mut child: Child, dir: PathBuf, log: Log, send: impl Fn(GameEvent)) {
    let started = Instant::now();
    let pid = child.id();
    let status = child.wait().await;
    let ran = started.elapsed();
    send(GameEvent::Exited);
    let code = status.ok().and_then(|status| status.code());
    let shown = code.map_or("null".into(), code_text);
    let ended = iso(SystemTime::now());
    let file = log.write(&format!("Ended: {ended}, code {shown}")).await;
    let stopped = pid.is_some_and(process::was_stopped);
    let failure = code
        .filter(|_| !stopped)
        .and_then(|code| direct_outcome(code, ran));
    let Some(key) = failure else { return };
    // A game's starter may end with any code once the game itself runs
    tokio::time::sleep(HANDOVER).await;
    if process::runs_in(dir).await {
        return;
    }
    send(GameEvent::Failed(
        CommandError::new(key).with("code", shown).with("log", file),
    ));
}

/// Starts it; a task of its own then keeps its log and sends how it ends
async fn start(
    mut launch: Launch,
    start_failed: &str,
    send: impl Fn(GameEvent) + Send + 'static,
) -> Result<Runner, CommandError> {
    let runner = launch.runner;
    let mut log = Log {
        file: launch.log,
        header: launch.header,
        lines: VecDeque::new(),
    };
    if let Some(Direct { mut command, dir }) = launch.direct {
        match spawn_direct(&mut command) {
            Ok(child) => {
                log.write("Still running").await;
                tauri::async_runtime::spawn(follow_direct(child, dir, log, send));
                return Ok(runner);
            }
            Err(error) => eprintln!("Starting through the shell instead: {error}"),
        }
    }
    launch
        .command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        launch.command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = launch.command.spawn().map_err(|error| {
        eprintln!("Starting failed: {error}");
        CommandError::new(start_failed)
    })?;
    let started = Instant::now();
    let (sender, mut lines) = mpsc::channel(64);
    read_lines(child.stdout.take(), "out", sender.clone());
    read_lines(child.stderr.take(), "err", sender);
    // Waiting for the child would close it, and a game may read that as the
    // end of its input
    let stdin = child.stdin.take();
    log.write("Still running").await;

    tauri::async_runtime::spawn(async move {
        let _stdin = stdin;
        // The log is written while it runs too, so one that hangs, or
        // outlives the launcher, still leaves one behind
        let mut write_at: Option<tokio::time::Instant> = None;
        let mut status = None;
        let mut open = true;
        // The rest of the output comes after the end
        while open || status.is_none() {
            tokio::select! {
                line = lines.recv(), if open => match line {
                    Some(line) => {
                        log.push(line);
                        write_at.get_or_insert_with(|| tokio::time::Instant::now() + LOG_WRITE_DELAY);
                    }
                    None => open = false,
                },
                ended = child.wait(), if status.is_none() => status = Some(ended),
                () = tokio::time::sleep_until(write_at.unwrap_or_else(tokio::time::Instant::now)),
                    if write_at.is_some() =>
                {
                    write_at = None;
                    log.write("Still running").await;
                }
            }
        }
        send(GameEvent::Exited);
        let failed = |key: &str, code: String, log: String| {
            GameEvent::Failed(CommandError::new(key).with("code", code).with("log", log))
        };
        match status {
            Some(Ok(status)) => {
                #[cfg(unix)]
                let signal = std::os::unix::process::ExitStatusExt::signal(&status);
                #[cfg(not(unix))]
                let signal: Option<i32> = None;
                let code = status.code();
                let shown = |value: Option<i32>| value.map_or("null".into(), |v| v.to_string());
                let ran = started.elapsed();
                let file = log
                    .write(&format!(
                        "Ended: {}, code {}, signal {}",
                        iso(SystemTime::now()),
                        shown(code),
                        shown(signal)
                    ))
                    .await;
                match outcome(code, signal, ran, launch.early_exit, launch.ok_codes) {
                    Outcome::Fine => {}
                    Outcome::ClosedEarly => send(GameEvent::Failed(
                        CommandError::new(CLOSED_EARLY).with("log", file),
                    )),
                    Outcome::Failed(code) => {
                        send(failed(launch.failure_key, code.to_string(), file))
                    }
                }
            }
            Some(Err(error)) => {
                let file = log.write(&format!("Error: {error}")).await;
                send(failed(launch.failure_key, "-".into(), file));
            }
            None => {}
        }
    });
    Ok(runner)
}

/// Starts an installed instance. Windows files run directly on Windows and
/// through Proton on Linux; Linux files run directly on Linux, or in the
/// Steam Linux Runtime they ask for. Resolves with how it was started.
#[tauri::command]
pub async fn start_game(
    app: tauri::AppHandle,
    request: StartRequest,
    channel: Channel<GameEvent>,
) -> Result<Runner, CommandError> {
    let launch = tauri::async_runtime::spawn_blocking(move || prepare_game(&app, request))
        .await
        .map_err(|_| CommandError::new(LAUNCH_FAILED))??;
    start(launch, LAUNCH_FAILED, move |event| {
        let _ = channel.send(event);
    })
    .await
}

/// Runs winecfg or winetricks in a Windows instance's Proton prefix on
/// Linux, with the Proton build the game uses
#[tauri::command]
pub async fn start_prefix_tool(
    app: tauri::AppHandle,
    request: PrefixToolRequest,
    channel: Channel<GameEvent>,
) -> Result<Runner, CommandError> {
    let launch = tauri::async_runtime::spawn_blocking(move || prepare_tool(&app, request))
        .await
        .map_err(|_| CommandError::new(TOOL_FAILED))??;
    start(launch, TOOL_FAILED, move |event| {
        let _ = channel.send(event);
    })
    .await
}

/// A time as `2026-12-21T10:00:00.000Z`
fn iso(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let seconds = since.as_secs();
    // The calendar in years that start in March, in eras of 400 years
    let days = seconds / 86_400 + 719_468;
    let (era, day) = (days / 146_097, days % 146_097);
    let year = (day - day / 1_460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let day = day - (153 * month + 2) / 5 + 1;
    let (month, next) = if month < 10 {
        (month + 3, 0)
    } else {
        (month - 9, 1)
    };
    format!(
        "{:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        era * 400 + year + next,
        seconds / 3_600 % 24,
        seconds / 60 % 60,
        seconds % 60,
        since.subsec_millis()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn words(list: &[&str]) -> Vec<String> {
        list.iter().map(|word| word.to_string()).collect()
    }

    #[test]
    fn names_logs_apart_in_any_alphabet() {
        assert_eq!(
            log_file_name("my.game-1.0 beta/2"),
            "my.game-1.0_beta_2.log"
        );
        assert_eq!(log_file_name("game-версия"), "game-версия.log");
        assert_ne!(log_file_name("game-альфа"), log_file_name("game-omega"));
    }

    #[test]
    fn hands_cmd_plain_arguments_as_they_are() {
        let (args, env) = cmd_start("game.exe", &words(&["-g", "-novid"]));
        assert_eq!(
            args,
            words(&["/c", "start", "", "game.exe", "-g", "-novid"])
        );
        assert!(env.is_empty());
    }

    #[test]
    fn hands_cmd_the_others_in_variables() {
        let (args, env) = cmd_start(
            "bin (x)\\game.exe",
            &words(&[
                "C:\\Games\\100% (a)\\%TEMP%\\x y.nsp",
                "Mario&Luigi",
                "",
                "a\"b",
                "C:\\dir with space\\",
                "a\\\"b",
                "x|y>z^",
            ]),
        );
        let expected: Vec<String> = words(&["/c", "start", ""])
            .into_iter()
            .chain((0..8).map(|index| format!("%__LAUNCHER_ARG_{index}%")))
            .collect();
        assert_eq!(args, expected);
        let value = |index: usize| env[&format!("__LAUNCHER_ARG_{index}")].as_str();
        assert_eq!(value(0), "\"bin (x)\\game.exe\"");
        assert_eq!(value(1), "\"C:\\Games\\100% (a)\\%TEMP%\\x y.nsp\"");
        assert_eq!(value(2), "\"Mario&Luigi\"");
        assert_eq!(value(3), "\"\"");
        assert_eq!(value(4), "\"a\"\"b\"");
        // A slash before the closing quote is doubled, so it stays one
        assert_eq!(value(5), "\"C:\\dir with space\\\\\"");
        assert_eq!(value(6), "\"a\\\\\"\"b\"");
        assert_eq!(value(7), "\"x|y>z^\"");
    }

    #[test]
    fn hands_cmd_a_name_that_would_end_early_in_a_variable() {
        let (args, env) = cmd_start("C:\\a,b;c=d\\game.exe", &words(&["-x=1,2"]));
        assert_eq!(args[3..], words(&["%__LAUNCHER_ARG_0%", "-x=1,2"]));
        assert_eq!(env["__LAUNCHER_ARG_0"], "\"C:\\a,b;c=d\\game.exe\"");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn starts_the_batch_file_named_and_no_other() {
        let base = scratch("start-batch");
        // What cmd would run in place of the ones below
        for decoy in ["in", "in a"] {
            fs::write(
                base.join(format!("{decoy}.cmd")),
                "@echo wrong> ran.txt\r\n@exit",
            )
            .unwrap();
        }
        for name in [
            "a,b",
            "a;b",
            "a=b",
            "a&b",
            "a b",
            "a (b)",
            "100% %TEMP%",
            "a^b!",
            "plain",
        ] {
            let dir = base.join(format!("in {name}"));
            fs::create_dir(&dir).unwrap();
            let program = dir.join(format!("{name}.CMD"));
            // Written whole before it has its name
            let script = "@echo [%1] [%2] [%3]> part.txt\r\n@ren part.txt ran.txt\r\n";
            fs::write(&program, script).unwrap();
            let (args, env) = cmd_start(
                program.to_str().unwrap(),
                &words(&["-novid", "x & y %TEMP%", "last"]),
            );
            let status = Command::new(cmd_exe())
                .args(args)
                .envs(env)
                .current_dir(&dir)
                .creation_flags(0x0800_0000)
                .status()
                .await
                .unwrap();
            assert!(status.success(), "{name}");
            let ran = dir.join("ran.txt");
            for _ in 0..100 {
                if ran.exists() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            assert_eq!(
                fs::read_to_string(&ran).unwrap_or_default().trim(),
                "[-novid] [\"x & y %TEMP%\"] [last]",
                "{name}"
            );
        }
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn sh_gets_the_program_as_arguments() {
        let mut launch = LaunchCommand {
            program: "/g/a b".into(),
            args: words(&["$(x)", "; y"]),
            env: BTreeMap::new(),
            unset: Vec::new(),
            runner: Runner::Native,
        };
        assert_eq!(
            sh_exec(&launch),
            words(&["-c", "exec \"$0\" \"$@\"", "/g/a b", "$(x)", "; y"])
        );
        launch.unset = words(&["APPDIR", "OWD"]);
        assert_eq!(sh_exec(&launch)[1], "unset APPDIR OWD; exec \"$0\" \"$@\"");
    }

    #[test]
    fn starts_only_files_in_the_install_folder() {
        let base = scratch("start-program");
        let dir = base.join("game");
        fs::create_dir_all(dir.join("bin")).unwrap();
        fs::write(dir.join("bin/game.exe"), "x").unwrap();
        fs::write(base.join("other.exe"), "x").unwrap();
        let root = dir.to_str().unwrap();

        assert_eq!(
            program_in(root, "bin/game.exe").unwrap(),
            dir.join("bin").join("game.exe")
        );
        let key = |dir: &str, file: &str| program_in(dir, file).unwrap_err().key;
        assert_eq!(key(root, "bin/none.exe"), MISSING);
        assert_eq!(key(root, "../other.exe"), REFUSED);
        assert_eq!(key(root, base.join("other.exe").to_str().unwrap()), REFUSED);
        assert_eq!(key(root, "bin"), REFUSED);
        assert_eq!(key(root, ""), REFUSED);
        assert_eq!(key("game", "bin/game.exe"), REFUSED);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn refuses_the_systems_programs() {
        let (dir, file) = if cfg!(windows) {
            (windows_dir(), "System32/cmd.exe")
        } else {
            (PathBuf::from("/"), "bin/sh")
        };
        assert_eq!(
            program_in(dir.to_str().unwrap(), file).unwrap_err().key,
            REFUSED
        );
    }

    #[test]
    fn exit_codes() {
        let long = EARLY_EXIT;
        let short = Duration::from_secs(1);
        assert_eq!(outcome(Some(0), None, long, true, &[]), Outcome::Fine);
        assert_eq!(
            outcome(Some(0), None, short, true, &[]),
            Outcome::ClosedEarly
        );
        assert_eq!(outcome(Some(0), None, short, false, &[]), Outcome::Fine);
        assert_eq!(outcome(Some(1), None, short, true, &[]), Outcome::Failed(1));
        assert_eq!(outcome(Some(1), None, long, false, &[1]), Outcome::Fine);
        for code in [130, 137, 143] {
            assert_eq!(outcome(Some(code), None, short, true, &[]), Outcome::Fine);
        }
        assert_eq!(outcome(None, Some(9), short, true, &[]), Outcome::Fine);
        assert_eq!(outcome(None, None, short, true, &[]), Outcome::Fine);
    }

    #[test]
    fn times() {
        let at = |seconds, millis| {
            iso(UNIX_EPOCH + Duration::from_secs(seconds) + Duration::from_millis(millis))
        };
        assert_eq!(at(0, 0), "1970-01-01T00:00:00.000Z");
        assert_eq!(at(951_782_400, 7), "2000-02-29T00:00:00.007Z");
        assert_eq!(at(1_735_689_599, 999), "2024-12-31T23:59:59.999Z");
    }

    #[tokio::test]
    async fn reads_lines_and_progress() {
        let mut reader = BufReader::new(&b"one\r\n\n50%\r"[..]);
        assert_eq!(next_line(&mut reader).await.as_deref(), Some("one"));
        assert_eq!(next_line(&mut reader).await.as_deref(), Some(""));
        assert_eq!(next_line(&mut reader).await.as_deref(), Some("50%"));
        assert_eq!(next_line(&mut reader).await, None);
    }

    /// Runs a line of the system's shell, and gives its events and its log
    async fn run(name: &str, line: &str, early_exit: bool) -> (Vec<GameEvent>, String) {
        let dir = scratch(name);
        let file = dir.join("logs").join("game.log");
        let mut command = if cfg!(windows) {
            let mut command = Command::new(windows_dir().join("System32").join("cmd.exe"));
            command.arg("/c");
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.arg("-c");
            command
        };
        command.arg(line).current_dir(&dir);
        let (sender, mut events) = mpsc::unbounded_channel();
        let runner = start(
            Launch {
                command,
                direct: None,
                runner: Runner::Native,
                header: words(&["Header", ""]),
                log: Some(file.clone()),
                early_exit,
                ok_codes: &[],
                failure_key: GAME_EXITED,
            },
            LAUNCH_FAILED,
            move |event| {
                let _ = sender.send(event);
            },
        )
        .await
        .unwrap();
        assert_eq!(runner, Runner::Native);
        let mut received = Vec::new();
        while let Some(event) = events.recv().await {
            received.push(event);
        }
        let log = fs::read_to_string(&file).unwrap();
        fs::remove_dir_all(dir).unwrap();
        (received, log)
    }

    #[test]
    fn a_direct_start_reports_only_a_game_that_did_not_start() {
        let short = Duration::from_secs(1);
        let missing = 0xC000_0135_u32.cast_signed();
        let crashed = 0xC000_0005_u32.cast_signed();
        assert_eq!(direct_outcome(0, short), None);
        assert_eq!(direct_outcome(1, short), Some(FAILED_EARLY));
        assert_eq!(direct_outcome(crashed, short), Some(FAILED_EARLY));
        assert_eq!(direct_outcome(crashed, EARLY_EXIT), None);
        // Windows says so in a window first, which may stay open for long
        assert_eq!(direct_outcome(missing, EARLY_EXIT), Some(MISSING_LIBRARY));
    }

    #[cfg(windows)]
    #[test]
    fn tells_windowed_programs_from_console_ones() {
        let windows = windows_dir();
        assert!(is_windowed(&windows.join("explorer.exe")));
        assert!(!is_windowed(&windows.join("System32").join("cmd.exe")));
        assert!(!is_windowed(&windows.join("win.ini")));
        assert!(!is_windowed(&windows));
        assert_eq!(code_text(0xC000_0135_u32.cast_signed()), "0xC0000135");
        assert_eq!(code_text(3), "3");
    }

    /// Starts a line of cmd on its own, with nothing left to run after it
    #[cfg(windows)]
    async fn run_direct(name: &str, line: &str) -> (Vec<GameEvent>, String) {
        let dir = scratch(name);
        let file = dir.join("logs").join("game.log");
        let mut command = Command::new(windows_dir().join("System32").join("cmd.exe"));
        command.args(["/c", line]).creation_flags(0x0800_0000);
        let (sender, mut events) = mpsc::unbounded_channel();
        start(
            Launch {
                command: Command::new("not-used"),
                direct: Some(Direct {
                    command,
                    dir: dir.clone(),
                }),
                runner: Runner::Native,
                header: words(&["Header", ""]),
                log: Some(file.clone()),
                early_exit: false,
                ok_codes: &[],
                failure_key: GAME_EXITED,
            },
            LAUNCH_FAILED,
            move |event| {
                let _ = sender.send(event);
            },
        )
        .await
        .unwrap();
        let mut received = Vec::new();
        while let Some(event) = events.recv().await {
            received.push(event);
        }
        let log = fs::read_to_string(&file).unwrap();
        fs::remove_dir_all(dir).unwrap();
        (received, log)
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_direct_start_reports_a_failure() {
        let (events, log) = run_direct("start-direct", "exit 3").await;
        assert_eq!(events[0], GameEvent::Exited);
        assert!(
            matches!(&events[1], GameEvent::Failed(error)
                if error.key == FAILED_EARLY && error.params["code"] == "3"),
            "{events:?}"
        );
        assert!(log.ends_with(", code 3"), "{log}");
        let (events, _) = run_direct("start-direct-clean", "exit 0").await;
        assert_eq!(events, [GameEvent::Exited]);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn what_windows_refuses_starts_through_the_shell() {
        let dir = scratch("start-refused");
        let mut command = Command::new(windows_dir().join("System32").join("cmd.exe"));
        command.args(["/c", "exit 0"]);
        let (sender, mut events) = mpsc::unbounded_channel();
        let launch = Launch {
            command,
            direct: Some(Direct {
                command: Command::new(dir.join("none.exe")),
                dir: dir.clone(),
            }),
            runner: Runner::Native,
            header: Vec::new(),
            log: None,
            early_exit: false,
            ok_codes: &[],
            failure_key: GAME_EXITED,
        };
        start(launch, LAUNCH_FAILED, move |event| {
            let _ = sender.send(event);
        })
        .await
        .unwrap();
        assert_eq!(events.recv().await, Some(GameEvent::Exited));
        assert_eq!(events.recv().await, None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn reports_a_failure_with_its_log() {
        let (events, log) = run("start-failure", "echo hi&& echo no>&2&& exit 3", true).await;
        assert_eq!(events[0], GameEvent::Exited);
        let GameEvent::Failed(error) = &events[1] else {
            panic!("no failure: {events:?}");
        };
        assert_eq!(error.key, GAME_EXITED);
        assert_eq!(error.params["code"], "3");
        assert!(error.params["log"].ends_with("game.log"));
        assert!(log.starts_with("Header\n\n"));
        assert!(log.contains("[out] hi\n"));
        assert!(log.contains("[err] no\n"));
        let last = log.lines().last().unwrap();
        assert!(last.starts_with("Ended: "), "{last}");
        assert!(last.ends_with(", code 3, signal null"), "{last}");
    }

    #[tokio::test]
    async fn reports_a_clean_exit() {
        let (events, _) = run("start-clean", "exit 0", false).await;
        assert_eq!(events, [GameEvent::Exited]);
        let (events, _) = run("start-early", "exit 0", true).await;
        assert!(
            matches!(&events[1], GameEvent::Failed(error) if error.key == CLOSED_EARLY),
            "{events:?}"
        );
    }

    #[test]
    fn events_as_the_page_reads_them() {
        assert_eq!(
            serde_json::to_value(GameEvent::Exited).unwrap(),
            serde_json::json!({ "event": "exited" })
        );
        assert_eq!(
            serde_json::to_value(GameEvent::Failed(CommandError::new("errors.x"))).unwrap(),
            serde_json::json!({ "event": "failed", "data": { "key": "errors.x", "params": {} } })
        );
    }
}
