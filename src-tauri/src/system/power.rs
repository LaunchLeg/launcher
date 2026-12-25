//! The computer's own power: kept from falling asleep while the launcher
//! works (the "keep the computer awake" setting), and put to sleep or shut
//! down once everything has downloaded, when the user picked that. When either
//! happens is the page's to say (src/components/download/unattended.tsx).

use std::sync::{Mutex, PoisonError};

use serde::Deserialize;

use crate::error::CommandError;

/// What keeps the computer awake; it may sleep again once this is dropped
static AWAKE: Mutex<Option<imp::Awake>> = Mutex::new(None);

/// Keeps the computer from falling asleep by itself, or no longer does. The
/// screen still turns off, and the user can still put it to sleep. `reason`
/// is for the system's own list of what keeps it awake.
#[tauri::command]
pub async fn keep_awake(on: bool, reason: String) -> Result<(), CommandError> {
    // Linux asks the desktop, which may take a moment
    tauri::async_runtime::spawn_blocking(move || {
        let mut awake = AWAKE.lock().unwrap_or_else(PoisonError::into_inner);
        if !on {
            *awake = None;
        } else if awake.is_none() {
            *awake = Some(imp::Awake::new(&reason)?);
        }
        Ok(())
    })
    .await
    .unwrap_or_else(|err| Err(err.to_string()))
    .map_err(|err| {
        eprintln!("Keeping the computer awake failed: {err}");
        CommandError::new("errors.keep_awake.failed")
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PowerAction {
    Sleep,
    Shutdown,
}

/// Puts the computer to sleep or shuts it down, now. Other programs are asked
/// to close as when the user does it: one with unsaved work can still refuse.
#[tauri::command]
pub async fn power_off(app: tauri::AppHandle, action: PowerAction) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || match action {
        PowerAction::Sleep => imp::sleep(&app),
        PowerAction::Shutdown => imp::shut_down(),
    })
    .await
    .unwrap_or_else(|err| Err(err.to_string()))
    .map_err(|err| {
        eprintln!("{action:?} failed: {err}");
        CommandError::new("errors.power_off.failed")
    })
}

/// Runs one of the system's own programs to its end
fn run(command: &mut std::process::Command) -> Result<(), String> {
    let output = command.output().map_err(|err| err.to_string())?;
    if output.status.success() {
        return Ok(());
    }
    Err(format!(
        "{}: {}",
        output.status,
        String::from_utf8_lossy(&output.stderr).trim()
    ))
}

#[cfg(windows)]
mod imp {
    use std::os::windows::{
        io::{FromRawHandle, OwnedHandle},
        process::CommandExt,
    };

    use tauri::Manager;
    use windows::{
        core::{HSTRING, PWSTR},
        Win32::{
            Foundation::{LPARAM, WPARAM},
            System::{
                Power::{
                    GetPwrCapabilities, PowerCreateRequest, PowerRequestSystemRequired,
                    PowerSetRequest, SetSuspendState, SYSTEM_POWER_CAPABILITIES,
                },
                Threading::{
                    POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
                },
            },
            UI::WindowsAndMessaging::{PostMessageW, SC_MONITORPOWER, WM_SYSCOMMAND},
        },
    };

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    /// A power request, listed by `powercfg /requests`. Closing its handle
    /// ends it, and so does the launcher's end.
    pub struct Awake(#[allow(dead_code)] OwnedHandle);

    impl Awake {
        pub fn new(reason: &str) -> Result<Self, String> {
            let reason = HSTRING::from(reason);
            let context = REASON_CONTEXT {
                // POWER_REQUEST_CONTEXT_VERSION
                Version: 0,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 {
                    SimpleReasonString: PWSTR(reason.as_ptr().cast_mut()),
                },
            };
            // SAFETY: the context and its string outlive the call, which
            // copies them; the handle is this function's own
            unsafe {
                let handle = PowerCreateRequest(&context).map_err(|err| err.to_string())?;
                let request = OwnedHandle::from_raw_handle(handle.0);
                PowerSetRequest(handle, PowerRequestSystemRequired)
                    .map_err(|err| err.to_string())?;
                Ok(Self(request))
            }
        }
    }

    pub fn sleep(app: &tauri::AppHandle) -> Result<(), String> {
        let mut can = SYSTEM_POWER_CAPABILITIES::default();
        // SAFETY: a plain call filling the struct it is given
        let known = unsafe { GetPwrCapabilities(&mut can) };
        if known && can.AoAc {
            // Modern Standby has no sleep to ask for: such a computer goes to
            // sleep with its screen
            const SCREEN_OFF: isize = 2;
            let window = app.get_webview_window("main").ok_or("no window")?;
            let hwnd = window.hwnd().map_err(|err| err.to_string())?;
            // SAFETY: a message without pointers, to the launcher's own window
            return unsafe {
                PostMessageW(
                    Some(hwnd),
                    WM_SYSCOMMAND,
                    WPARAM(SC_MONITORPOWER as usize),
                    LPARAM(SCREEN_OFF),
                )
            }
            .map_err(|err| err.to_string());
        }
        // SAFETY: a plain call; it returns once the computer woke up again
        if unsafe { SetSuspendState(false, false, false) } {
            Ok(())
        } else {
            Err(windows::core::Error::from_thread().to_string())
        }
    }

    pub fn shut_down() -> Result<(), String> {
        let system = std::env::var_os("SystemRoot").ok_or("no SystemRoot")?;
        let program = std::path::Path::new(&system).join(r"System32\shutdown.exe");
        // At once: with a delay it would close programs by force
        super::run(
            std::process::Command::new(program)
                .args(["/s", "/t", "0"])
                .creation_flags(CREATE_NO_WINDOW),
        )
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use zbus::blocking::{connection::Builder, Connection};

    use crate::launch::host_env;

    /// How long a desktop may take to answer
    const ANSWER: std::time::Duration = std::time::Duration::from_secs(5);
    /// GNOME's flag for "don't suspend", apart from its one for the screen
    const GNOME_SUSPEND: u32 = 4;

    /// What was asked of the desktop, for as long as this connection to it is
    /// open. Not of logind, whose lock would refuse the user's own suspend too.
    pub struct Awake(#[allow(dead_code)] Connection);

    impl Awake {
        pub fn new(reason: &str) -> Result<Self, String> {
            let bus = Builder::session()
                .and_then(|builder| builder.method_timeout(ANSWER).build())
                .map_err(|err| err.to_string())?;
            let app = env!("CARGO_PKG_NAME");
            // KDE, Xfce, MATE and others
            let others = bus.call_method(
                Some("org.freedesktop.PowerManagement"),
                "/org/freedesktop/PowerManagement/Inhibit",
                Some("org.freedesktop.PowerManagement.Inhibit"),
                "Inhibit",
                &(app, reason),
            );
            let Err(others) = others else {
                return Ok(Self(bus));
            };
            // GNOME, Cinnamon and others
            bus.call_method(
                Some("org.gnome.SessionManager"),
                "/org/gnome/SessionManager",
                Some("org.gnome.SessionManager"),
                "Inhibit",
                &(app, 0u32, reason, GNOME_SUSPEND),
            )
            .map_err(|gnome| format!("{others}; {gnome}"))?;
            Ok(Self(bus))
        }
    }

    fn systemctl(verb: &str) -> Result<(), String> {
        let cleaned = host_env::clean_current();
        let mut command = std::process::Command::new("systemctl");
        command.arg(verb).envs(&cleaned.set);
        for name in &cleaned.unset {
            command.env_remove(name);
        }
        super::run(&mut command)
    }

    pub fn sleep(_app: &tauri::AppHandle) -> Result<(), String> {
        systemctl("suspend")
    }

    pub fn shut_down() -> Result<(), String> {
        systemctl("poweroff")
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod imp {
    const UNSUPPORTED: &str = "not supported on this system";

    pub struct Awake;

    impl Awake {
        pub fn new(_reason: &str) -> Result<Self, String> {
            Err(UNSUPPORTED.into())
        }
    }

    pub fn sleep(_app: &tauri::AppHandle) -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }

    pub fn shut_down() -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_page_asks_for() {
        let read = |text: &str| serde_json::from_str::<PowerAction>(text).ok();
        assert_eq!(read(r#""sleep""#), Some(PowerAction::Sleep));
        assert_eq!(read(r#""shutdown""#), Some(PowerAction::Shutdown));
        assert_eq!(read(r#""none""#), None);
    }

    /// Asking twice keeps one request, and letting go of none is fine
    #[cfg(windows)]
    #[tokio::test]
    async fn keeps_the_computer_awake_until_told_otherwise() {
        let held = || AWAKE.lock().unwrap().is_some();
        for (on, awake) in [(false, false), (true, true), (true, true), (false, false)] {
            keep_awake(on, "Test".into()).await.unwrap();
            assert_eq!(held(), awake);
        }
    }
}
