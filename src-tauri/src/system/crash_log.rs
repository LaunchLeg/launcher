//! What made the launcher's window fail, written to `launcher.log` among the
//! games' launch logs: errors that took the whole page down (the page hands
//! them over, see src/components/shell/errorScreen.tsx) and, on Windows,
//! WebView2 processes that crashed, which the page can't notice itself.

use std::{
    fs, io,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use tauri::AppHandle;

use crate::{error::CommandError, launch::start::logs_dir};

const FAILED: &str = "errors.log_page_error.failed";
const FILE: &str = "launcher.log";
/// A log bigger than this starts over with its newer half
const MAX_BYTES: usize = 256 * 1024;
/// The most one entry takes: a stack can be very long
const MAX_ENTRY_CHARS: usize = 16 * 1024;

/// A time as `2026-12-22 18:05:09 UTC`
fn timestamp(seconds: u64) -> String {
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Days to a date in the proleptic Gregorian calendar, with years that
    // start in March so the leap day comes last
    let days = days + 719_468;
    let (era, day_of_era) = (days / 146_097, days % 146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 {
        shifted + 3
    } else {
        shifted - 9
    };
    let year = era * 400 + year_of_era + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC",
        rest / 3_600,
        rest / 60 % 60,
        rest % 60
    )
}

fn append(dir: &Path, entry: &str) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let file = dir.join(FILE);
    let mut log = match fs::read(&file) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(err) if err.kind() == io::ErrorKind::NotFound => String::new(),
        Err(err) => return Err(err),
    };
    if log.len() > MAX_BYTES {
        let half = log.len() - MAX_BYTES / 2;
        // From the start of a line
        let from = log.as_bytes()[half..]
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(log.len(), |at| half + at + 1);
        log.drain(..from);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    log.push_str(&format!(
        "[{}] v{}\n",
        timestamp(now),
        env!("CARGO_PKG_VERSION")
    ));
    log.extend(entry.trim().chars().take(MAX_ENTRY_CHARS));
    log.push_str("\n\n");
    fs::write(file, log)
}

fn write(app: &AppHandle, entry: &str) -> io::Result<()> {
    let dir = logs_dir(app).ok_or(io::ErrorKind::NotFound)?;
    append(&dir, entry)
}

/// Keeps an error that took the whole page down
#[tauri::command(async)]
pub fn log_page_error(app: AppHandle, text: String) -> Result<(), CommandError> {
    write(&app, &text).map_err(|err| {
        eprintln!("The page's error could not be logged: {err}");
        CommandError::new(FAILED)
    })
}

/// Logs the crashes of the main window's WebView2 processes
#[cfg(windows)]
pub fn watch(app: &AppHandle) {
    use tauri::Manager;
    use webview2_com::ProcessFailedEventHandler;

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let app = app.clone();
    let watching = window.with_webview(move |webview| {
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                if let Err(err) = write(&app, &describe(&args)) {
                    eprintln!("WebView2's crash could not be logged: {err}");
                }
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: plain COM calls on the window's own thread, where
        // with_webview runs this, with pointers that outlive them
        let added = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.add_ProcessFailed(&handler, &mut token))
        };
        if let Err(err) = added {
            eprintln!("WebView2's crashes can't be watched: {err}");
        }
    });
    if let Err(err) = watching {
        eprintln!("WebView2's crashes can't be watched: {err}");
    }
}

/// Which process failed and why, as far as this WebView2 tells
#[cfg(windows)]
fn describe(
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2ProcessFailedEventArgs,
) -> String {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND,
        COREWEBVIEW2_PROCESS_FAILED_REASON,
    };
    use windows::core::Interface;

    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
    // SAFETY: getters that write to a value of ours
    let known = unsafe { args.ProcessFailedKind(&mut kind) }.is_ok();
    let mut text = format!(
        "WebView2 process failed: {}",
        if known { kind_name(kind.0) } else { "unknown" }
    );
    // Not in the oldest WebView2 versions
    if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
        let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
        let mut code = 0;
        // SAFETY: as above
        unsafe {
            if more.Reason(&mut reason).is_ok() {
                text.push_str(&format!(", reason: {}", reason_name(reason.0)));
            }
            if more.ExitCode(&mut code).is_ok() {
                text.push_str(&format!(", exit code: {code} ({code:#x})"));
            }
        }
    }
    text
}

/// COREWEBVIEW2_PROCESS_FAILED_KIND in words
#[cfg(windows)]
fn kind_name(kind: i32) -> &'static str {
    match kind {
        0 => "browser process exited",
        1 => "page process exited",
        2 => "page process unresponsive",
        3 => "frame process exited",
        4 => "utility process exited",
        5 => "sandbox helper process exited",
        6 => "GPU process exited",
        7 => "plugin process exited",
        8 => "plugin broker process exited",
        _ => "unknown process exited",
    }
}

/// COREWEBVIEW2_PROCESS_FAILED_REASON in words
#[cfg(windows)]
fn reason_name(reason: i32) -> &'static str {
    match reason {
        1 => "unresponsive",
        2 => "terminated",
        3 => "crashed",
        4 => "launch failed",
        5 => "out of memory",
        6 => "profile deleted",
        _ => "unexpected",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    #[test]
    fn writes_times_as_dates() {
        assert_eq!(timestamp(0), "1970-01-01 00:00:00 UTC");
        assert_eq!(timestamp(951_782_399), "2000-02-28 23:59:59 UTC");
        assert_eq!(timestamp(951_782_400), "2000-02-29 00:00:00 UTC");
        assert_eq!(timestamp(1_798_761_599), "2026-12-31 23:59:59 UTC");
    }

    #[test]
    fn adds_entries_and_drops_the_oldest() {
        let dir = scratch("crash-log").join("logs");
        append(&dir, "first").unwrap();
        append(&dir, "second").unwrap();
        let read = || fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(read().find("first") < read().find("second"));

        for _ in 0..40 {
            append(&dir, &"ż\n".repeat(MAX_ENTRY_CHARS)).unwrap();
        }
        append(&dir, "last").unwrap();
        assert!(!read().contains("first"));
        assert!(read().ends_with("last\n\n"));
        assert!(read().len() < 2 * MAX_BYTES);
        fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }
}
