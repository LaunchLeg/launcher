//! Scripts a registry's patches run: a `.bat`, PowerShell or shell script,
//! given inline or as a file the downloads put in the instance folder.
//!
//! A script is code from a third party running with the user's rights, so
//! the frontend shows it and asks before the first run. `prepare_script`
//! returns what to show and a hash of it; `run_script` runs only a script
//! with that same hash, so what runs is what the user saw. The output is
//! streamed line by line; `cancel_download` with the patch's queue id stops
//! the script and everything it started.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{ipc::Channel, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

use crate::{
    download::{wait_cancelled, DownloadCancels},
    files::confine::{display_path, existing_file, instance_root},
};

const INVALID: &str = "errors.script.invalid";
const MISSING: &str = "errors.script.missing";
const TOO_LARGE: &str = "errors.script.too_large";
const BAD_FILE: &str = "errors.script.bad_file";
const UNSUPPORTED: &str = "errors.script.unsupported";
const CHANGED: &str = "errors.script.changed";
const START_FAILED: &str = "errors.script.start_failed";
const CANCELLED: &str = "errors.download.cancelled";

/// Longer than any script anyone reads before running it
const MAX_SIZE: u64 = 1024 * 1024;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Shell {
    Cmd,
    Powershell,
    Sh,
    Bash,
}

impl Shell {
    fn name(self) -> &'static str {
        match self {
            Shell::Cmd => "cmd",
            Shell::Powershell => "powershell",
            Shell::Sh => "sh",
            Shell::Bash => "bash",
        }
    }

    /// Whether this system runs it: cmd and PowerShell on Windows, sh and
    /// bash elsewhere
    fn runs_here(self) -> bool {
        match self {
            Shell::Cmd | Shell::Powershell => cfg!(windows),
            Shell::Sh | Shell::Bash => !cfg!(windows),
        }
    }

    /// The extension a script file needs to run with it, if any
    fn extensions(self) -> &'static [&'static str] {
        match self {
            Shell::Cmd => &["bat", "cmd"],
            Shell::Powershell => &["ps1"],
            Shell::Sh | Shell::Bash => &[],
        }
    }

    /// The extension of the file an inline script is written to
    fn inline_extension(self) -> &'static str {
        match self {
            Shell::Cmd => "bat",
            Shell::Powershell => "ps1",
            Shell::Sh | Shell::Bash => "sh",
        }
    }
}

/// A script step of a registry download
#[derive(Deserialize)]
pub struct Script {
    shell: Shell,
    /// The script itself
    run: Option<String>,
    /// Or a script file in the instance folder
    file: Option<String>,
    #[serde(default)]
    args: Vec<String>,
}

/// What the user is shown before a script runs
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptInfo {
    /// False when this system has no such shell: the script is skipped
    runnable: bool,
    content: String,
    /// Of the shell, arguments, file and content: changing any of them asks
    /// again
    hash: String,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stream {
    Stdout,
    Stderr,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum ScriptEvent {
    Started { command: String },
    Output { stream: Stream, line: String },
    Exited { code: Option<i32> },
}

/// The script's text and, for a file, where it is
fn load(root: &Path, script: &Script) -> Result<(Vec<u8>, Option<PathBuf>), String> {
    match (&script.run, &script.file) {
        (Some(run), None) => Ok((run.as_bytes().to_vec(), None)),
        (None, Some(file)) => {
            let path = existing_file(root, file)?.ok_or(MISSING)?;
            let allowed = script.shell.extensions();
            let extension = path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if !allowed.is_empty() && !allowed.contains(&extension.as_str()) {
                return Err(BAD_FILE.into());
            }
            let size = std::fs::metadata(&path).map_err(|_| MISSING)?.len();
            if size > MAX_SIZE {
                return Err(TOO_LARGE.into());
            }
            let content = std::fs::read(&path).map_err(|_| MISSING)?;
            Ok((content, Some(path)))
        }
        _ => Err(INVALID.into()),
    }
}

fn hash(script: &Script, content: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(script.shell.name());
    for arg in &script.args {
        hasher.update([0]);
        hasher.update(arg);
    }
    hasher.update([0, 0]);
    hasher.update(script.file.as_deref().unwrap_or(""));
    hasher.update([0]);
    hasher.update(content);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// What to show the user before running `script` in the instance folder
/// `dir`, and its hash for `run_script`
#[tauri::command(async)]
pub fn prepare_script(dir: String, script: Script) -> Result<ScriptInfo, String> {
    if !script.shell.runs_here() {
        return Ok(ScriptInfo {
            runnable: false,
            content: String::new(),
            hash: String::new(),
        });
    }
    if script
        .run
        .as_ref()
        .is_some_and(|run| run.len() as u64 > MAX_SIZE)
    {
        return Err(TOO_LARGE.into());
    }
    let root = instance_root(&dir)?;
    let (content, _) = load(&root, &script)?;
    Ok(ScriptInfo {
        runnable: true,
        hash: hash(&script, &content),
        content: String::from_utf8_lossy(&content).into_owned(),
    })
}

/// Sends each line of `stream` as output; a line need not be UTF-8 (cmd
/// writes in the console's code page)
async fn forward(reader: impl AsyncRead + Unpin, stream: Stream, channel: Channel<ScriptEvent>) {
    let mut reader = BufReader::new(reader);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                while matches!(buffer.last(), Some(b'\n' | b'\r')) {
                    buffer.pop();
                }
                let line = String::from_utf8_lossy(&buffer).into_owned();
                let _ = channel.send(ScriptEvent::Output { stream, line });
            }
        }
    }
}

/// Stops the script and whatever it started
async fn kill_tree(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        #[cfg(windows)]
        {
            let _ = tokio::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .await;
        }
        #[cfg(unix)]
        {
            // The script leads its own process group (see spawn)
            let _ = tokio::process::Command::new("kill")
                .args(["-KILL", "--", &format!("-{pid}")])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
        }
    }
    let _ = child.start_kill();
}

/// Runs `script` in the instance folder `dir`, when it still has the `hash`
/// `prepare_script` gave (the one the user agreed to). Its output comes
/// through `channel`. Resolves with its exit code (`None` when it ended
/// without one); `cancel_download` with `download_id` stops it, and it then
/// fails with the cancelled error.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn run_script(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadCancels>,
    download_id: String,
    dir: String,
    script: Script,
    hash: String,
    channel: Channel<ScriptEvent>,
) -> Result<Option<i32>, String> {
    if !script.shell.runs_here() {
        return Err(UNSUPPORTED.into());
    }
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    let root = instance_root(&dir)?;
    let (content, file) = load(&root, &script)?;
    if self::hash(&script, &content) != hash {
        return Err(CHANGED.into());
    }

    // An inline script runs from a file of its own, named after its hash
    let inline = match file {
        Some(_) => None,
        None => {
            let folder = app
                .path()
                .app_cache_dir()
                .map_err(|_| START_FAILED.to_string())?
                .join("scripts");
            std::fs::create_dir_all(&folder).map_err(|_| START_FAILED.to_string())?;
            let path = folder.join(format!("{hash}.{}", script.shell.inline_extension()));
            let mut bytes = content.clone();
            // Windows PowerShell reads a file without a BOM in the ANSI code page
            if matches!(script.shell, Shell::Powershell) && !bytes.starts_with(b"\xEF\xBB\xBF") {
                bytes.splice(0..0, *b"\xEF\xBB\xBF");
            }
            std::fs::write(&path, bytes).map_err(|_| START_FAILED.to_string())?;
            Some(path)
        }
    };
    let path = display_path(file.or_else(|| inline.clone()).ok_or(INVALID)?);

    let (run, mut cancel) = state.register(&download_id);
    let result = execute(&script, &path, &root, &channel, &mut cancel).await;
    state.release(&download_id, run);
    if let Some(inline) = inline {
        let _ = std::fs::remove_file(inline);
    }
    result
}

async fn execute(
    script: &Script,
    path: &Path,
    root: &Path,
    channel: &Channel<ScriptEvent>,
    cancel: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<Option<i32>, String> {
    let mut command = match script.shell {
        // Rust quotes the arguments of a .bat file for cmd itself
        Shell::Cmd => tokio::process::Command::new(path),
        Shell::Powershell => {
            let mut command = tokio::process::Command::new("powershell.exe");
            command
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ])
                .arg(path);
            command
        }
        Shell::Sh | Shell::Bash => {
            let mut command = tokio::process::Command::new(script.shell.name());
            command.arg(path);
            command
        }
    };
    let workdir = display_path(root.to_path_buf());
    // The launcher's own environment without what an AppImage adds, as a
    // game gets it (launch::host_env)
    let cleaned = crate::launch::host_env::clean_current();
    command.envs(&cleaned.set);
    for name in &cleaned.unset {
        command.env_remove(name);
    }
    command
        .args(&script.args)
        .current_dir(&workdir)
        .env("LAUNCHER_INSTANCE_DIR", &workdir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    #[cfg(unix)]
    command.process_group(0);

    let mut child = command.spawn().map_err(|_| START_FAILED.to_string())?;
    // Its file activity counts as the launcher's on the Downloads page
    let _tracked = child.id().map(crate::download::activity::track_process);
    let _ = channel.send(ScriptEvent::Started {
        command: format!(
            "{} {}{}",
            script.shell.name(),
            path.display(),
            script
                .args
                .iter()
                .map(|arg| format!(" {arg}"))
                .collect::<String>()
        ),
    });

    let readers = [
        child
            .stdout
            .take()
            .map(|out| tokio::spawn(forward(out, Stream::Stdout, channel.clone()))),
        child
            .stderr
            .take()
            .map(|err| tokio::spawn(forward(err, Stream::Stderr, channel.clone()))),
    ];

    let status = tokio::select! {
        status = child.wait() => status.ok(),
        _ = wait_cancelled(cancel) => {
            kill_tree(&mut child).await;
            let _ = child.wait().await;
            for reader in readers.into_iter().flatten() {
                reader.abort();
            }
            return Err(CANCELLED.into());
        }
    };

    // The rest of the output. Something the script started in the
    // background can keep the pipes open, so this waits only a little.
    for reader in readers.into_iter().flatten() {
        let _ = tokio::time::timeout(Duration::from_secs(2), reader).await;
    }

    let code = status.and_then(|status| status.code());
    let _ = channel.send(ScriptEvent::Exited { code });
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn script(shell: Shell, run: Option<&str>, file: Option<&str>) -> Script {
        Script {
            shell,
            run: run.map(Into::into),
            file: file.map(Into::into),
            args: vec![],
        }
    }

    #[test]
    fn the_hash_covers_what_runs() {
        let a = script(Shell::Sh, Some("echo hi"), None);
        let base = hash(&a, b"echo hi");
        assert_ne!(base, hash(&a, b"echo bye"));
        assert_ne!(
            base,
            hash(&script(Shell::Bash, Some("echo hi"), None), b"echo hi")
        );
        let mut with_args = script(Shell::Sh, Some("echo hi"), None);
        with_args.args = vec!["x".into()];
        assert_ne!(base, hash(&with_args, b"echo hi"));
    }

    #[test]
    fn needs_one_source() {
        let root = scratch("script-source");
        assert_eq!(
            load(&root, &script(Shell::Sh, None, None)).err().as_deref(),
            Some(INVALID)
        );
        assert_eq!(
            load(&root, &script(Shell::Sh, Some("x"), Some("x.sh")))
                .err()
                .as_deref(),
            Some(INVALID)
        );
        assert_eq!(
            load(&root, &script(Shell::Sh, None, Some("missing.sh")))
                .err()
                .as_deref(),
            Some(MISSING)
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Runs a script file from a scratch instance folder, collecting its events
    fn run_file(
        name: &str,
        file: &str,
        body: &str,
        shell: Shell,
        cancel_after: Option<Duration>,
    ) -> (Result<Option<i32>, String>, Vec<String>) {
        let dir = scratch(name);
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        std::fs::write(root.join(file), body).unwrap();
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let sink = events.clone();
        let channel: Channel<ScriptEvent> = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                sink.lock().unwrap().push(json);
            }
            Ok(())
        });
        let script = script(shell, None, Some(file));
        let path = existing_file(&root, file).unwrap().unwrap();
        let (tx, mut rx) = tokio::sync::watch::channel(false);
        let result = tauri::async_runtime::block_on(async {
            if let Some(after) = cancel_after {
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(after).await;
                    let _ = tx.send(true);
                });
            }
            execute(&script, &display_path(path), &root, &channel, &mut rx).await
        });
        let _ = std::fs::remove_dir_all(dir);
        let events = events.lock().unwrap().clone();
        (result, events)
    }

    #[cfg(windows)]
    #[test]
    fn runs_a_batch_file_and_streams_its_output() {
        let (result, events) = run_file(
            "script-run",
            "setup.bat",
            "@echo off\r\necho hello\r\necho oops 1>&2\r\nexit /b 3\r\n",
            Shell::Cmd,
            None,
        );
        assert_eq!(result, Ok(Some(3)));
        let all = events.join("\n");
        assert!(all.contains(r#""line":"hello""#), "{all}");
        assert!(all.contains(r#""stream":"stderr""#), "{all}");
        assert!(all.contains(r#""code":3"#), "{all}");
    }

    #[cfg(windows)]
    #[test]
    fn a_cancel_stops_the_script() {
        let started = std::time::Instant::now();
        let (result, _) = run_file(
            "script-cancel",
            "wait.bat",
            "@echo off\r\nping -n 30 127.0.0.1 > nul\r\n",
            Shell::Cmd,
            Some(Duration::from_millis(500)),
        );
        assert_eq!(result, Err(CANCELLED.to_string()));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[cfg(unix)]
    #[test]
    fn runs_a_shell_script_and_streams_its_output() {
        let (result, events) = run_file(
            "script-run",
            "setup.sh",
            "echo hello\necho oops >&2\nexit 3\n",
            Shell::Sh,
            None,
        );
        assert_eq!(result, Ok(Some(3)));
        let all = events.join("\n");
        assert!(all.contains(r#""line":"hello""#), "{all}");
        assert!(all.contains(r#""code":3"#), "{all}");
    }

    #[test]
    fn a_file_needs_its_shells_extension() {
        let dir = scratch("script-extension");
        let root = instance_root(dir.to_str().unwrap()).unwrap();
        std::fs::write(root.join("setup.txt"), "echo hi").unwrap();
        std::fs::write(root.join("setup.BAT"), "echo hi").unwrap();
        assert_eq!(
            load(&root, &script(Shell::Cmd, None, Some("setup.txt")))
                .err()
                .as_deref(),
            Some(BAD_FILE)
        );
        let (content, path) = load(&root, &script(Shell::Cmd, None, Some("setup.BAT"))).unwrap();
        assert_eq!(content, b"echo hi");
        assert!(path.unwrap().ends_with("setup.BAT"));
        // sh takes any name
        assert!(load(&root, &script(Shell::Sh, None, Some("setup.txt"))).is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
