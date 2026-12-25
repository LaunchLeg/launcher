//! Error reports: panics, crashes and the page's errors, sent to the Sentry or
//! GlitchTip project the brand names (BRAND_ERROR_DSN, see .env.example). A
//! build without one sends nothing and has no setting for it.
//!
//! The setting is in the preferences store the frontend writes
//! (src/lib/settings/preferences.ts), on unless turned off. It is read before
//! the client starts, and `set_error_reports` hands it over after it changed.
//! Everything goes out through one transport (`Gate`), the page's errors
//! included, and that sends nothing while the setting is off.
//!
//! Crashes that aren't panics are caught by a second process of the launcher
//! (tauri-plugin-sentry's minidump), which reports them once this one is gone.
//! It reads the setting from the file when a crash happens.
//!
//! What a report holds is cleaned first: see `scrub`, and `minidump` for the
//! crash dump's part. `bundle` holds what the player hands on themselves, which
//! works without a DSN too.

pub mod bundle;
mod minidump;
mod scrub;

use std::io::ErrorKind;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};

use sentry::protocol::{AttachmentType, EnvelopeItem};
use sentry::transports::DefaultTransportFactory;
use sentry::types::Dsn;
use sentry::{Client, ClientInitGuard, ClientOptions, Envelope, Hub, Transport, TransportFactory};
use tauri::utils::config::Config;
use tauri_plugin_sentry::minidump::Handle;

use crate::system::app_dirs;
use scrub::Scrubber;

const DSN: Option<&str> = option_env!("BRAND_ERROR_DSN");

const PREFERENCES: &str = "preferences.json";
const SETTING: &str = "errorReports";
const ACCOUNT: &str = "account";
/// The argument the minidump crate starts its reporter process with
const REPORTER_ARG: &str = "--crash-reporter-server";

/// The setting, as last read or handed over; nothing is sent before `init`
static ENABLED: AtomicBool = AtomicBool::new(false);
/// The crash reporter process's own: the file to read the setting from
static REPORTER_FILE: OnceLock<PathBuf> = OnceLock::new();
/// Watches for crashes while it is kept
static WATCH: Mutex<Option<Handle>> = Mutex::new(None);
static SCRUBBER: LazyLock<Scrubber> = LazyLock::new(Scrubber::for_this_computer);

/// The client to keep while the app runs, for the page's plugin too. Without
/// a DSN it is one that sends nothing.
pub enum Reports {
    On(ClientInitGuard),
    Off(Box<Client>),
}

impl Deref for Reports {
    type Target = Client;

    fn deref(&self) -> &Client {
        match self {
            Self::On(guard) => guard,
            Self::Off(client) => client,
        }
    }
}

/// Starts the client and, with the setting on, the crash reporter process.
/// In that process this doesn't return: it reports the crash and exits. So
/// whatever runs before it runs in both processes.
pub fn init(config: &Config) -> Reports {
    let Some(dsn) = DSN.and_then(|dsn| dsn.parse::<Dsn>().ok()) else {
        // Not sentry::init, which would take a DSN from the environment
        return Reports::Off(Box::new(Client::with_options(ClientOptions::default())));
    };
    let file = app_dirs::data_dir(config).map(|dir| dir.join(PREFERENCES));
    let preferences = file.as_deref().map(read_preferences).unwrap_or_default();
    ENABLED.store(preferences.enabled, Ordering::Relaxed);
    if let Some(account) = &preferences.account {
        hide(account);
    }

    let guard = sentry::init((
        dsn,
        ClientOptions {
            release: sentry::release_name!(),
            auto_session_tracking: false,
            send_default_pii: false,
            before_send: Some(Arc::new(|event| {
                enabled().then(|| SCRUBBER.event(event)).flatten()
            })),
            before_breadcrumb: Some(Arc::new(|breadcrumb| {
                enabled().then(|| SCRUBBER.breadcrumb(breadcrumb)).flatten()
            })),
            transport: Some(Arc::new(GateFactory)),
            ..Default::default()
        },
    ));

    if std::env::args().any(|arg| arg.starts_with(REPORTER_ARG)) {
        if let Some(file) = file {
            let _ = REPORTER_FILE.set(file);
        }
        watch_crashes(&guard);
    } else if preferences.enabled {
        watch_crashes(&guard);
    }
    Reports::On(guard)
}

/// Takes the setting the page just saved
#[tauri::command(async)]
pub fn set_error_reports(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
    if enabled {
        // None in a build without a DSN
        if let Some(client) = Hub::main().client() {
            watch_crashes(&client);
        }
    }
}

/// Leaves a name, like that of a Steam account, out of the reports from now on
pub fn hide(name: &str) {
    SCRUBBER.hide(name, "[account]");
}

fn watch_crashes(client: &Client) {
    let mut watch = WATCH.lock().unwrap_or_else(|err| err.into_inner());
    if watch.is_none() {
        match tauri_plugin_sentry::minidump::init(client) {
            Ok(handle) => *watch = Some(handle),
            Err(err) => eprintln!("The crash reporter could not be started: {err}"),
        }
    }
}

/// Whether a report may be sent right now
fn enabled() -> bool {
    match REPORTER_FILE.get() {
        Some(file) => read_preferences(file).enabled,
        None => ENABLED.load(Ordering::Relaxed),
    }
}

#[derive(Debug, Default, PartialEq)]
struct Preferences {
    enabled: bool,
    /// The signed-in Steam account
    account: Option<String>,
}

/// The setting is on when nothing was saved yet. Off when the file can't be
/// read: it may be the one that says so.
fn read_preferences(file: &Path) -> Preferences {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(err) => {
            return Preferences {
                enabled: err.kind() == ErrorKind::NotFound,
                account: None,
            }
        }
    };
    let Ok(saved) = serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&text)
    else {
        return Preferences::default();
    };
    Preferences {
        enabled: saved.get(SETTING).and_then(|value| value.as_bool()) != Some(false),
        account: saved
            .get(ACCOUNT)
            .and_then(|value| value.as_str())
            .map(str::to_string),
    }
}

struct GateFactory;

impl TransportFactory for GateFactory {
    fn create_transport(&self, options: &ClientOptions) -> Arc<dyn Transport> {
        Arc::new(Gate {
            inner: DefaultTransportFactory.create_transport(options),
            open: enabled,
        })
    }
}

/// The only way out: passes events and their crash dump on, while `open`.
/// The page's plugin sends some envelopes without asking `before_send`; those
/// hold no event, and stay here.
struct Gate {
    inner: Arc<dyn Transport>,
    open: fn() -> bool,
}

impl Transport for Gate {
    fn send_envelope(&self, envelope: Envelope) {
        if !(self.open)() {
            return;
        }
        if let Some(envelope) = only_reports(&envelope) {
            self.inner.send_envelope(envelope);
        }
    }

    fn flush(&self, timeout: std::time::Duration) -> bool {
        self.inner.flush(timeout)
    }

    fn shutdown(&self, timeout: std::time::Duration) -> bool {
        self.inner.shutdown(timeout)
    }
}

fn only_reports(envelope: &Envelope) -> Option<Envelope> {
    let mut kept = Envelope::new();
    kept.add_item(envelope.event()?.clone());
    for item in envelope.items() {
        if let EnvelopeItem::Attachment(attachment) = item {
            if attachment.ty == Some(AttachmentType::Minidump) {
                let mut dump = attachment.clone();
                minidump::blank_environment(&mut dump.buffer);
                kept.add_item(dump);
            }
        }
    }
    Some(kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sentry::protocol::{Attachment, Event, SessionAggregates};

    #[test]
    fn reads_the_setting_from_the_preferences_file() {
        let file =
            std::env::temp_dir().join(format!("launchleg-reports-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&file);
        // Nothing saved yet: on
        assert!(read_preferences(&file).enabled);
        let read = |text: &str| {
            std::fs::write(&file, text).unwrap();
            read_preferences(&file)
        };
        assert!(read("{}").enabled);
        assert_eq!(
            read(r#"{"errorReports": true, "account": "gabe"}"#),
            Preferences {
                enabled: true,
                account: Some("gabe".into())
            }
        );
        assert!(!read(r#"{"errorReports": false}"#).enabled);
        // Half a file may have said off
        assert!(!read(r#"{"errorReports": fal"#).enabled);
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn passes_on_only_events_and_crash_dumps() {
        let attachment = |ty| Attachment {
            buffer: vec![1, 2, 3],
            filename: "file".into(),
            ty,
            ..Default::default()
        };
        let mut envelope = Envelope::new();
        envelope.add_item(Event::default());
        envelope.add_item(attachment(Some(AttachmentType::Minidump)));
        envelope.add_item(attachment(None));
        let kept = only_reports(&envelope).unwrap();
        assert_eq!(kept.items().count(), 2);
        assert_eq!(kept.uuid(), envelope.uuid());

        // A page's session holds no event
        let mut envelope = Envelope::new();
        envelope.add_item(EnvelopeItem::SessionAggregates(
            serde_json::from_str::<SessionAggregates>(
                r#"{"aggregates": [], "attrs": {"release": "x"}}"#,
            )
            .unwrap(),
        ));
        assert!(only_reports(&envelope).is_none());
    }

    #[test]
    fn a_closed_gate_sends_nothing() {
        #[derive(Default)]
        struct Sent(Mutex<usize>);
        impl Transport for Sent {
            fn send_envelope(&self, _: Envelope) {
                *self.0.lock().unwrap() += 1;
            }
        }
        for (open, expected) in [((|| true) as fn() -> bool, 1), (|| false, 0)] {
            let sent = Arc::new(Sent::default());
            let gate = Gate {
                inner: sent.clone(),
                open,
            };
            let mut envelope = Envelope::new();
            envelope.add_item(Event::default());
            gate.send_envelope(envelope);
            assert_eq!(*sent.0.lock().unwrap(), expected);
        }
    }
}
