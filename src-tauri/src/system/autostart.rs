//! Starting with the computer: a value under the user's `Run` key on Windows,
//! a `.desktop` file in the autostart folder on Linux, named after the build
//! so a dev one keeps apart. The system's own list is the only record of it:
//! the settings show what is there, also after the user changed it in the
//! Task Manager. Started hidden (`HIDDEN_ARG`), the launcher opens in the
//! tray, or as usual when it has no tray icon.

use serde::{Deserialize, Serialize};
use tauri::{utils::config::Config, AppHandle, Runtime};

use crate::{error::CommandError, system::shortcuts::launcher_exe};

const FAILED: &str = "errors.set_autostart.failed";
const HIDDEN_ARG: &str = "--hidden";
const MAIN: &str = "main";

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Autostart {
    on: bool,
    /// Opens in the tray
    hidden: bool,
}

fn failed(err: impl std::fmt::Display) -> CommandError {
    CommandError::from(FAILED).with("reason", err)
}

/// Whether this run was started hidden
fn started_hidden() -> bool {
    std::env::args().any(|arg| arg == HIDDEN_ARG)
}

/// Before the window opens: keeps it out of sight until `reveal`
pub fn hide_window(config: &mut Config) {
    if !started_hidden() {
        return;
    }
    for window in &mut config.app.windows {
        if window.label == MAIN {
            window.visible = false;
        }
    }
}

/// Once the tray is up: a window started hidden shows after all when there is
/// no icon to bring it back
pub fn reveal<R: Runtime>(app: &AppHandle<R>, has_tray: bool) {
    if started_hidden() && !has_tray {
        super::background::show_main(app);
    }
}

fn name<R: Runtime>(app: &AppHandle<R>) -> String {
    app.config()
        .product_name
        .clone()
        .unwrap_or_else(|| app.config().identifier.clone())
}

#[tauri::command]
pub fn get_autostart(app: AppHandle) -> Autostart {
    entry::read(&name(&app))
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, autostart: Autostart) -> Result<(), CommandError> {
    let name = name(&app);
    if !autostart.on {
        return entry::remove(&name).map_err(failed);
    }
    entry::write(&name, &launcher_exe(&app)?, autostart.hidden).map_err(failed)
}

#[cfg(windows)]
mod entry {
    use std::path::Path;

    use windows::{
        core::{Error, HSTRING, PCWSTR},
        Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, WIN32_ERROR},
            System::Registry::{
                RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ,
                RRF_RT_REG_BINARY, RRF_RT_REG_SZ,
            },
        },
    };

    use super::{Autostart, HIDDEN_ARG};

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// Where the Task Manager keeps what the user turned off there
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    /// The command line Windows runs at sign-in
    pub fn command(program: &Path, hidden: bool) -> String {
        let program = program.display();
        if hidden {
            format!("\"{program}\" {HIDDEN_ARG}")
        } else {
            format!("\"{program}\"")
        }
    }

    fn command_line(name: &str) -> Option<String> {
        let (key, name) = (HSTRING::from(RUN), HSTRING::from(name));
        let mut text = [0u16; 2048];
        let mut size = std::mem::size_of_val(&text) as u32;
        // SAFETY: the buffer outlives the call, and its size is told
        let result = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &key,
                &name,
                RRF_RT_REG_SZ,
                None,
                Some(text.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        result.ok().ok()?;
        let end = text.iter().position(|unit| *unit == 0)?;
        Some(String::from_utf16_lossy(&text[..end]))
    }

    /// Whether the user turned it off in the Task Manager: the first byte is
    /// odd then
    fn turned_off(name: &str) -> bool {
        let (key, name) = (HSTRING::from(APPROVED), HSTRING::from(name));
        let mut state = [0u8; 64];
        let mut size = state.len() as u32;
        // SAFETY: as above
        let result = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &key,
                &name,
                RRF_RT_REG_BINARY,
                None,
                Some(state.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        result.is_ok() && size > 0 && state[0] & 1 == 1
    }

    fn delete(key: &str, name: &str) -> Result<(), Error> {
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        // SAFETY: plain strings that outlive the call
        match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, &key, &name) } {
            WIN32_ERROR(0) | ERROR_FILE_NOT_FOUND => Ok(()),
            err => err.ok(),
        }
    }

    pub fn read(name: &str) -> Autostart {
        let line = command_line(name);
        Autostart {
            on: line.is_some() && !turned_off(name),
            hidden: line.is_some_and(|line| line.ends_with(HIDDEN_ARG)),
        }
    }

    pub fn write(name: &str, program: &Path, hidden: bool) -> Result<(), Error> {
        let line: Vec<u16> = command(program, hidden)
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let (key, value) = (HSTRING::from(RUN), HSTRING::from(name));
        // SAFETY: the text ends with a zero, and its size is told in bytes
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                &key,
                PCWSTR(value.as_ptr()),
                REG_SZ.0,
                Some(line.as_ptr().cast()),
                std::mem::size_of_val(line.as_slice()) as u32,
            )
        }
        .ok()?;
        // Turned on here, it is on again there
        delete(APPROVED, name)
    }

    pub fn remove(name: &str) -> Result<(), Error> {
        delete(RUN, name)?;
        delete(APPROVED, name)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn is_kept_in_the_users_registry() {
            let name = format!("launchleg-test-{}", std::process::id());
            let program = Path::new(r"C:\Program Files\Launcher\launcher.exe");
            assert_eq!(read(&name), Autostart::default());
            write(&name, program, true).unwrap();
            let hidden = read(&name);
            write(&name, program, false).unwrap();
            let shown = (read(&name), command_line(&name));
            remove(&name).unwrap();
            assert!(hidden.on && hidden.hidden);
            assert!(shown.0.on && !shown.0.hidden);
            assert_eq!(
                shown.1.as_deref(),
                Some(r#""C:\Program Files\Launcher\launcher.exe""#)
            );
            assert_eq!(read(&name), Autostart::default());
            // Nothing there to remove is fine
            remove(&name).unwrap();
        }
    }
}

#[cfg(not(windows))]
mod entry {
    use std::{
        fs, io,
        path::{Path, PathBuf},
    };

    use super::{Autostart, HIDDEN_ARG};
    use crate::system::shortcuts::{desktop_string, exec_arg};

    fn file(name: &str) -> io::Result<PathBuf> {
        let dir = dirs::config_dir().ok_or(io::ErrorKind::NotFound)?;
        Ok(dir.join("autostart").join(format!("{name}.desktop")))
    }

    fn contents(name: &str, program: &Path, hidden: bool) -> String {
        let hidden = if hidden {
            format!(" {HIDDEN_ARG}")
        } else {
            String::new()
        };
        format!(
            "[Desktop Entry]\nType=Application\nVersion=1.0\nName={}\nExec={}{hidden}\nTerminal=false\n",
            desktop_string(name),
            exec_arg(&program.to_string_lossy()),
        )
    }

    fn parse(text: &str) -> Autostart {
        let has = |wanted: &str| text.lines().any(|line| line.trim() == wanted);
        Autostart {
            // How desktops turn an entry off without deleting it
            on: !has("Hidden=true") && !has("X-GNOME-Autostart-enabled=false"),
            hidden: text
                .lines()
                .any(|line| line.starts_with("Exec=") && line.trim_end().ends_with(HIDDEN_ARG)),
        }
    }

    pub fn read(name: &str) -> Autostart {
        file(name)
            .and_then(fs::read_to_string)
            .map(|text| parse(&text))
            .unwrap_or_default()
    }

    pub fn write(name: &str, program: &Path, hidden: bool) -> io::Result<()> {
        let file = file(name)?;
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        fs::write(file, contents(name, program, hidden))
    }

    pub fn remove(name: &str) -> io::Result<()> {
        match fs::remove_file(file(name)?) {
            Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
            _ => Ok(()),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn reads_what_it_writes() {
            let program = Path::new("/opt/My Launcher/launcher");
            let text = contents("Launcher", program, true);
            assert!(text.contains("Exec=\"/opt/My Launcher/launcher\" --hidden\n"));
            let on = |hidden| Autostart { on: true, hidden };
            assert_eq!(parse(&text), on(true));
            assert_eq!(parse(&contents("Launcher", program, false)), on(false));
            assert!(!parse(&format!("{text}Hidden=true\n")).on);
        }
    }
}
