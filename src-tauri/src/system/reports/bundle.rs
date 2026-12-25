//! What the player hands on themselves when they report a problem: a log to
//! read and copy, and a zip with the logs and what the launcher knows about
//! itself, the system and the library. Nothing here is sent anywhere, and all
//! of it is cleaned first, as an error report is (see `scrub`).

use std::{
    fs::{self, File},
    io::{self, Cursor, Read, Seek, SeekFrom, Write},
    path::Path,
    time::UNIX_EPOCH,
};

use serde::Serialize;
use serde_json::{json, Value};
use sysinfo::System;
use tauri::{ipc::Response, AppHandle};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use super::{read_preferences, scrub::Scrubber, PREFERENCES, SCRUBBER};
use crate::{
    error::CommandError,
    files::confine::{existing_file, is_plain_name},
    launch::start::logs_dir,
    providers::steam::session,
    system::app_dirs,
};

const LIST_FAILED: &str = "errors.list_logs.failed";
const READ_FAILED: &str = "errors.read_log.failed";
const BUILD_FAILED: &str = "errors.build_report.failed";

/// How much of a log's end is shown, and how much goes into a report: Proton's
/// can grow to gigabytes
const SHOWN_BYTES: u64 = 256 * 1024;
const REPORTED_BYTES: u64 = 1024 * 1024;
/// The most logs a report takes
const MAX_LOGS: usize = 20;
const CUT: &str = "[older lines left out]\n";

#[derive(Debug, PartialEq, Serialize)]
pub struct LogFile {
    name: String,
    size: u64,
    /// When it was written last, in milliseconds since 1970
    modified: u64,
}

/// The logs in a folder, the newest first
fn logs_in(dir: &Path) -> io::Result<Vec<LogFile>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let mut logs: Vec<LogFile> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let meta = entry.metadata().ok()?;
            if !meta.is_file() || !name.ends_with(".log") {
                return None;
            }
            let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
            Some(LogFile {
                name,
                size: meta.len(),
                modified: u64::try_from(modified.as_millis()).unwrap_or(u64::MAX),
            })
        })
        .collect();
    logs.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.name.cmp(&b.name)));
    Ok(logs)
}

/// The last `max` bytes of a file, from the start of a line
fn tail(file: &Path, max: u64) -> io::Result<String> {
    let mut file = File::open(file)?;
    let from = file.metadata()?.len().saturating_sub(max);
    file.seek(SeekFrom::Start(from))?;
    let mut bytes = Vec::new();
    // A running game goes on writing
    file.take(max).read_to_end(&mut bytes)?;
    if from == 0 {
        return Ok(String::from_utf8_lossy(&bytes).into_owned());
    }
    let start = bytes
        .iter()
        .position(|byte| *byte == b'\n')
        .map_or(0, |at| at + 1);
    Ok(format!("{CUT}{}", String::from_utf8_lossy(&bytes[start..])))
}

/// A log of `dir`, cleaned; None when there is none of that name
fn clean_log(
    dir: &Path,
    name: &str,
    max: u64,
    scrubber: &Scrubber,
) -> Result<Option<String>, String> {
    if !is_plain_name(name) || !name.ends_with(".log") {
        return Err(format!("{name} is no log"));
    }
    let Ok(dir) = fs::canonicalize(dir) else {
        return Ok(None);
    };
    let Some(file) = existing_file(&dir, name)? else {
        return Ok(None);
    };
    let text = tail(&file, max).map_err(|err| err.to_string())?;
    Ok(Some(scrubber.text(&text)))
}

/// The scrubber, once it knows the Steam accounts there are
fn scrubber(app: &AppHandle) -> &'static Scrubber {
    // Hides each one it lists
    session::list_accounts();
    if let Some(account) = app_dirs::data_dir(app.config())
        .and_then(|dir| read_preferences(&dir.join(PREFERENCES)).account)
    {
        super::hide(&account);
    }
    &SCRUBBER
}

/// What this launcher runs as and on
fn about(app: &AppHandle) -> (Value, Value) {
    let package = app.package_info();
    let memory = System::new().ok().map(|mut system| {
        system.refresh_memory();
        system.total_memory().div_ceil(1 << 30)
    });
    let mut about = json!({
        "os": System::long_os_version().ok(),
        "kernel": System::kernel_version().ok(),
        "arch": System::cpu_arch(),
        "memoryGiB": memory,
        "webview": tauri::webview_version().ok(),
    });
    if cfg!(target_os = "linux") {
        let var = |name: &str| std::env::var(name).ok();
        about["desktop"] = json!(var("XDG_CURRENT_DESKTOP"));
        about["session"] = json!(var("XDG_SESSION_TYPE"));
        about["appImage"] = json!(std::env::var_os("APPIMAGE").is_some());
    }
    (
        json!({
            "name": app.config().product_name,
            "version": package.version.to_string(),
        }),
        about,
    )
}

/// The report's files as a zip
fn zipped(files: &[(String, String)]) -> io::Result<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, text) in files {
        zip.start_file(name.as_str(), options)?;
        zip.write_all(text.as_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

fn failed(key: &'static str) -> impl Fn(String) -> CommandError {
    move |err| {
        eprintln!("{key}: {err}");
        CommandError::new(key)
    }
}

/// The launch logs and the launcher's own, the newest first
#[tauri::command(async)]
pub fn list_logs(app: AppHandle) -> Result<Vec<LogFile>, CommandError> {
    let failed = failed(LIST_FAILED);
    let dir = logs_dir(&app).ok_or_else(|| failed("no config folder".into()))?;
    logs_in(&dir).map_err(|err| failed(err.to_string()))
}

/// The end of a log as it can be shown to anyone; none when there is no log
/// of that name
#[tauri::command(async)]
pub fn read_log(app: AppHandle, name: String) -> Result<Option<String>, CommandError> {
    let failed = failed(READ_FAILED);
    let dir = logs_dir(&app).ok_or_else(|| failed("no config folder".into()))?;
    clean_log(&dir, &name, SHOWN_BYTES, scrubber(&app)).map_err(failed)
}

/// A zip for the player to save: `details`, which is what the page knows, and
/// the logs of those names
#[tauri::command(async)]
pub fn build_report(
    app: AppHandle,
    mut details: Value,
    logs: Vec<String>,
) -> Result<Response, CommandError> {
    let failed = failed(BUILD_FAILED);
    let dir = logs_dir(&app).ok_or_else(|| failed("no config folder".into()))?;
    let scrubber = scrubber(&app);
    let Some(fields) = details.as_object_mut() else {
        return Err(failed("the details are no object".into()));
    };
    let (launcher, system) = about(&app);
    fields.insert("launcher".into(), launcher);
    fields.insert("system".into(), system);
    let details = serde_json::to_string_pretty(&scrubber.json(details))
        .map_err(|err| failed(err.to_string()))?;
    let mut files = vec![("report.json".to_string(), details)];
    for name in logs.iter().take(MAX_LOGS) {
        // One deleted or locked meanwhile doesn't keep the rest from the zip
        match clean_log(&dir, name, REPORTED_BYTES, scrubber) {
            Ok(Some(text)) => files.push((format!("logs/{name}"), text)),
            Ok(None) => {}
            Err(err) => eprintln!("{name} is not in the report: {err}"),
        }
    }
    zipped(&files)
        .map(Response::new)
        .map_err(|err| failed(err.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    fn scrubber() -> Scrubber {
        Scrubber::new(Some(Path::new("/home/gabe")), Some("gabe"), None)
    }

    #[test]
    fn lists_only_logs() {
        let dir = scratch("report-list");
        assert_eq!(logs_in(&dir.join("none")).unwrap(), []);
        fs::write(dir.join("game-1.log"), "abc").unwrap();
        fs::write(dir.join("notes.txt"), "abc").unwrap();
        fs::create_dir(dir.join("folder.log")).unwrap();
        let logs = logs_in(&dir).unwrap();
        assert_eq!(logs.len(), 1);
        assert_eq!((logs[0].name.as_str(), logs[0].size), ("game-1.log", 3));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cleans_a_log_and_keeps_its_end() {
        let dir = scratch("report-read");
        fs::write(
            dir.join("game-1.log"),
            "Folder: /home/gabe/Games\nline two\nlast\n",
        )
        .unwrap();
        let read = |name: &str, max| clean_log(&dir, name, max, &scrubber());
        assert_eq!(
            read("game-1.log", 1000).unwrap().unwrap(),
            "Folder: ~/Games\nline two\nlast\n"
        );
        // Never half a line
        assert_eq!(
            read("game-1.log", 10).unwrap().unwrap(),
            format!("{CUT}last\n")
        );
        assert_eq!(read("game-2.log", 1000).unwrap(), None);
        assert!(read("../game-1.log", 1000).is_err());
        assert!(read("preferences.json", 1000).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn zips_the_files() {
        let files = [
            ("report.json".to_string(), "{}".to_string()),
            ("logs/a.log".to_string(), "ż".to_string()),
        ];
        let mut zip = zip::ZipArchive::new(Cursor::new(zipped(&files).unwrap())).unwrap();
        assert_eq!(zip.len(), 2);
        let text = io::read_to_string(zip.by_name("logs/a.log").unwrap()).unwrap();
        assert_eq!(text, "ż");
    }
}
