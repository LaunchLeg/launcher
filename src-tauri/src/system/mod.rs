//! The launcher's place on the user's system: its folders, the tray and
//! running in the background, starting with the computer, Discord activity, desktop shortcuts, the links
//! that open it, how its window was left, the system's store for secrets, opening folders and files with its programs, the log
//! of its own crashes, its updates, the error reports it sends and those the player saves, and the computer's sleep.

pub mod app_dirs;
pub mod autostart;
pub mod background;
pub mod crash_log;
pub mod keychain;
pub mod links;
pub mod open;
pub mod power;
pub mod presence;
pub mod reports;
pub mod shortcuts;
pub mod steam_shortcuts;
pub mod updates;
#[cfg(target_os = "linux")]
pub mod webkit;
pub mod window;
