//! The system's own store for secrets, where Steam sign-ins and the cloud's
//! token are kept: the Credential Manager on Windows, the Secret Service (GNOME Keyring, KWallet)
//! on Linux. Its calls block, and on Linux may wait for the user to unlock
//! it: never make them on the async runtime.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use keyring_core::{CredentialStore, Entry, Error};

/// The launcher's folder in the user's home, set when it is built
/// (scripts/tauri.mjs). Each brand and each dev build has its own. Sign-ins
/// that can't be in the keychain are in files there.
pub const DATA_DIR: &str = match option_env!("BRAND_DATA_DIR") {
    Some(dir) => dir,
    None => ".launchleg",
};

/// Named secrets. The errors are for the log.
pub trait Keychain: Send + Sync {
    /// None when there is no such secret; an error when that isn't known
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String>;
    /// Adds or replaces a secret of at most `PART_SIZE` bytes
    fn set(&self, name: &str, secret: &[u8]) -> Result<(), String>;
    /// Fine when there is no such secret
    fn delete(&self, name: &str) -> Result<(), String>;
}

/// The most put in one entry. Windows takes 2560 bytes; a longer secret is
/// split into numbered entries, and its own says how many there are.
pub const PART_SIZE: usize = 2048;
const PARTS: &str = "parts:";

fn part_name(name: &str, part: usize) -> String {
    format!("{name}/{part}")
}

/// How many parts the secret in the entry has; 0 for one kept whole
fn part_count(entry: &[u8]) -> usize {
    std::str::from_utf8(entry)
        .ok()
        .and_then(|text| text.strip_prefix(PARTS))
        .and_then(|count| count.parse().ok())
        .unwrap_or(0)
}

pub fn read_secret(keychain: &dyn Keychain, name: &str) -> Result<Option<Vec<u8>>, String> {
    let Some(entry) = keychain.get(name)? else {
        return Ok(None);
    };
    let parts = part_count(&entry);
    if parts == 0 {
        return Ok(Some(entry));
    }
    let mut secret = Vec::new();
    for part in 1..=parts {
        match keychain.get(&part_name(name, part))? {
            Some(bytes) => secret.extend(bytes),
            None => return Ok(None),
        }
    }
    Ok(Some(secret))
}

pub fn write_secret(keychain: &dyn Keychain, name: &str, secret: &[u8]) -> Result<(), String> {
    let old = keychain.get(name)?.map_or(0, |entry| part_count(&entry));
    let new = if secret.len() <= PART_SIZE {
        keychain.set(name, secret)?;
        0
    } else {
        let parts = secret.chunks(PART_SIZE);
        let count = parts.len();
        for (index, part) in parts.enumerate() {
            keychain.set(&part_name(name, index + 1), part)?;
        }
        keychain.set(name, format!("{PARTS}{count}").as_bytes())?;
        count
    };
    for part in new + 1..=old {
        keychain.delete(&part_name(name, part))?;
    }
    Ok(())
}

/// The entry goes last: until then it says which parts are left
pub fn delete_secret(keychain: &dyn Keychain, name: &str) -> Result<(), String> {
    let parts = keychain.get(name)?.map_or(0, |entry| part_count(&entry));
    for part in 1..=parts {
        keychain.delete(&part_name(name, part))?;
    }
    keychain.delete(name)
}

/// The real one. Its entries are named after `service`, so each brand and
/// each dev build has its own.
pub struct SystemKeychain {
    service: String,
}

impl SystemKeychain {
    pub fn new(service: String) -> Self {
        Self { service }
    }

    fn entry(&self, name: &str) -> Result<Entry, String> {
        #[cfg(windows)]
        // Not "Enterprise", the default, which follows the user to other
        // computers of a domain
        let options = HashMap::from([("persistence", "Local")]);
        #[cfg(not(windows))]
        let label = format!("{} ({name})", self.service);
        #[cfg(not(windows))]
        let options = HashMap::from([("label", label.as_str())]);
        system_store()?
            .build(&self.service, name, Some(&options))
            .map_err(describe)
    }
}

impl Keychain for SystemKeychain {
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        match self.entry(name)?.get_secret() {
            Ok(secret) => Ok(Some(secret)),
            Err(Error::NoEntry) => Ok(None),
            Err(err) => Err(describe(err)),
        }
    }

    fn set(&self, name: &str, secret: &[u8]) -> Result<(), String> {
        self.entry(name)?.set_secret(secret).map_err(describe)
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        match self.entry(name)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(err) => Err(describe(err)),
        }
    }
}

/// The error without the secret two of them carry
fn describe(err: Error) -> String {
    match err {
        Error::BadEncoding(_) | Error::BadDataFormat(..) => "the entry is damaged".to_string(),
        err => err.to_string(),
    }
}

/// Connects once. A failure isn't kept: a Secret Service may start later.
fn system_store() -> Result<Arc<CredentialStore>, String> {
    static STORE: OnceLock<Arc<CredentialStore>> = OnceLock::new();
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let store = connect()?;
    Ok(STORE.get_or_init(|| store).clone())
}

#[cfg(windows)]
fn connect() -> Result<Arc<CredentialStore>, String> {
    let store = windows_native_keyring_store::Store::new().map_err(describe)?;
    Ok(store)
}

#[cfg(target_os = "linux")]
fn connect() -> Result<Arc<CredentialStore>, String> {
    let store = zbus_secret_service_keyring_store::Store::new().map_err(describe)?;
    Ok(store)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn connect() -> Result<Arc<CredentialStore>, String> {
    Err("this system has no supported keychain".to_string())
}

/// Stands in for the system's in tests, which must never touch the real one
#[cfg(test)]
pub mod fake {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct FakeKeychain {
        pub entries: Mutex<HashMap<String, Vec<u8>>>,
        /// Every call fails, as without a Secret Service
        pub unavailable: AtomicBool,
        /// Takes a secret but gives another back
        pub garbles: AtomicBool,
    }

    impl FakeKeychain {
        fn check(&self) -> Result<(), String> {
            if self.unavailable.load(Ordering::Relaxed) {
                return Err("unavailable".to_string());
            }
            Ok(())
        }

        pub fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = self.entries.lock().unwrap().keys().cloned().collect();
            names.sort();
            names
        }
    }

    impl Keychain for Arc<FakeKeychain> {
        fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
            self.check()?;
            Ok(self.entries.lock().unwrap().get(name).cloned())
        }

        fn set(&self, name: &str, secret: &[u8]) -> Result<(), String> {
            self.check()?;
            if secret.len() > 2560 {
                return Err("too long".to_string());
            }
            let secret = if self.garbles.load(Ordering::Relaxed) {
                b"?".to_vec()
            } else {
                secret.to_vec()
            };
            self.entries
                .lock()
                .unwrap()
                .insert(name.to_string(), secret);
            Ok(())
        }

        fn delete(&self, name: &str) -> Result<(), String> {
            self.check()?;
            self.entries.lock().unwrap().remove(name);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeKeychain;
    use super::*;

    #[test]
    fn splits_long_secrets_and_leaves_no_parts_behind() {
        let fake = Arc::new(FakeKeychain::default());
        let read = || read_secret(&fake, "a").unwrap();
        assert_eq!(read(), None);

        let long: Vec<u8> = (0..PART_SIZE * 2 + 1).map(|i| i as u8).collect();
        write_secret(&fake, "a", &long).unwrap();
        assert_eq!(read(), Some(long));
        assert_eq!(fake.names(), ["a", "a/1", "a/2", "a/3"]);

        let shorter = vec![7; PART_SIZE + 1];
        write_secret(&fake, "a", &shorter).unwrap();
        assert_eq!(read(), Some(shorter));
        assert_eq!(fake.names(), ["a", "a/1", "a/2"]);

        // A part someone deleted: no secret, rather than half of one
        fake.entries.lock().unwrap().remove("a/2");
        assert_eq!(read(), None);

        write_secret(&fake, "a", b"short").unwrap();
        assert_eq!(read(), Some(b"short".to_vec()));
        assert_eq!(fake.names(), ["a"]);

        write_secret(&fake, "a", &vec![7; PART_SIZE + 1]).unwrap();
        delete_secret(&fake, "a").unwrap();
        assert!(fake.names().is_empty());
        delete_secret(&fake, "a").unwrap();
    }
}
