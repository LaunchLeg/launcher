//! The cloud this launcher is connected to. The token is in the system's
//! keychain, and a file names the server and the account. Without a keychain
//! the file holds the token too, as for Steam sign-ins
//! (providers/steam/store.rs). The page never gets the token.

use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};

use crate::error::CommandError;
use crate::system::keychain::{
    delete_secret, read_secret, write_secret, Keychain, SystemKeychain, DATA_DIR,
};

const SECRET: &str = "device";
const NOT_SAVED: &str = "errors.cloud.not_saved";
const KEYCHAIN_LOCKED: &str = "errors.cloud.keychain_locked";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// The server's address, without a path
    pub url: String,
    pub id: String,
    pub username: String,
    #[serde(default)]
    pub display_name: Option<String>,
    /// What the server can do, and what this launcher may ask of it
    #[serde(default)]
    pub features: Vec<String>,
    #[serde(default)]
    pub scopes: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    #[serde(flatten)]
    account: Account,
    /// Only without a keychain
    #[serde(default, skip_serializing_if = "Option::is_none")]
    token: Option<String>,
}

pub struct Accounts {
    path: PathBuf,
    /// The only server whose account counts; None for any
    server: Option<String>,
    keychain: Box<dyn Keychain>,
    turn: Mutex<()>,
}

pub static ACCOUNTS: LazyLock<Accounts> = LazyLock::new(|| {
    Accounts::new(
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(DATA_DIR)
            .join("cloud.json"),
        super::own_server(),
        Box::new(SystemKeychain::new(format!(
            "{} Cloud",
            DATA_DIR.trim_start_matches('.')
        ))),
    )
});

/// Runs `action` on the connection, off the async runtime: the keychain blocks
pub async fn with_accounts<T: Send + 'static>(
    action: impl FnOnce(&Accounts) -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    tokio::task::spawn_blocking(move || action(&ACCOUNTS))
        .await
        .unwrap_or_else(|_| Err(NOT_SAVED.into()))
}

impl Accounts {
    fn new(path: PathBuf, server: Option<String>, keychain: Box<dyn Keychain>) -> Self {
        Self {
            path,
            server,
            keychain,
            turn: Mutex::new(()),
        }
    }

    fn load(&self) -> Option<Saved> {
        let text = std::fs::read(&self.path).ok()?;
        serde_json::from_slice::<Saved>(&text)
            .inspect_err(|err| eprintln!("[cloud] the connection can't be read: {err}"))
            .ok()
            .filter(|saved| match &self.server {
                Some(server) => *server == saved.account.url,
                None => true,
            })
    }

    /// Through a temporary file only the user may read, as it may hold the token
    fn save(&self, saved: &Saved) -> Result<(), CommandError> {
        let write = || -> io::Result<()> {
            if let Some(parent) = self.path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let temp = self.path.with_extension("json.tmp");
            match std::fs::remove_file(&temp) {
                Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err),
                _ => {}
            }
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            options
                .open(&temp)?
                .write_all(&serde_json::to_vec_pretty(saved)?)?;
            std::fs::rename(&temp, &self.path)
        };
        write().map_err(|err| {
            eprintln!("[cloud] saving the connection failed: {err}");
            NOT_SAVED.into()
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.turn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn account(&self) -> Option<Account> {
        self.load().map(|saved| saved.account)
    }

    /// The account and its token; None when no cloud is connected
    pub fn signed_in(&self) -> Result<Option<(Account, String)>, CommandError> {
        let _turn = self.lock();
        let Some(Saved { account, token }) = self.load() else {
            return Ok(None);
        };
        if let Some(token) = token {
            return Ok(Some((account, token)));
        }
        match read_secret(&*self.keychain, SECRET) {
            Ok(Some(secret)) => match String::from_utf8(secret) {
                Ok(token) => Ok(Some((account, token))),
                Err(_) => Err(super::SIGNED_OUT.into()),
            },
            // Someone deleted it: the server has to be asked again
            Ok(None) => Err(super::SIGNED_OUT.into()),
            Err(err) => {
                eprintln!("[cloud] the keychain can't be read: {err}");
                Err(KEYCHAIN_LOCKED.into())
            }
        }
    }

    pub fn connect(&self, account: Account, token: &str) -> Result<(), CommandError> {
        let _turn = self.lock();
        let kept = write_secret(&*self.keychain, SECRET, token.as_bytes())
            .and_then(|()| read_secret(&*self.keychain, SECRET))
            .inspect_err(|err| eprintln!("[cloud] the keychain can't be used: {err}"));
        let in_keychain = matches!(kept, Ok(Some(back)) if back == token.as_bytes());
        self.save(&Saved {
            account,
            token: (!in_keychain).then(|| token.to_string()),
        })
    }

    /// Another name, or what the server learnt since
    pub fn update(&self, account: Account) -> Result<(), CommandError> {
        let _turn = self.lock();
        match self.load() {
            // Connected to another one meanwhile
            Some(saved)
                if (&saved.account.url, &saved.account.id) != (&account.url, &account.id) =>
            {
                Ok(())
            }
            Some(saved) if saved.account != account => self.save(&Saved {
                account,
                token: saved.token,
            }),
            _ => Ok(()),
        }
    }

    /// Forgets the connection. A token the keychain kept is no use without
    /// it, and the next one takes its place.
    pub fn forget(&self) -> Result<(), CommandError> {
        let _turn = self.lock();
        if let Err(err) = delete_secret(&*self.keychain, SECRET) {
            eprintln!("[cloud] the keychain kept the token: {err}");
        }
        match std::fs::remove_file(&self.path) {
            Err(err) if err.kind() != io::ErrorKind::NotFound => {
                eprintln!("[cloud] forgetting the connection failed: {err}");
                Err(NOT_SAVED.into())
            }
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{atomic::Ordering, Arc};

    use super::*;
    use crate::files::confine::tests::scratch;
    use crate::system::keychain::fake::FakeKeychain;

    #[test]
    fn keeps_the_token_in_the_keychain_else_in_the_file() {
        let dir = scratch("cloud-account");
        let keychain = Arc::new(FakeKeychain::default());
        let accounts = Accounts::new(dir.join("cloud.json"), None, Box::new(keychain.clone()));
        let account = Account {
            url: "https://cloud.example".into(),
            id: "1".into(),
            username: "ann".into(),
            display_name: None,
            features: vec!["saves".into()],
            scopes: vec!["saves".into()],
        };
        let text = || std::fs::read_to_string(dir.join("cloud.json")).unwrap();
        assert_eq!(accounts.signed_in(), Ok(None));

        accounts.connect(account.clone(), "secret-1").unwrap();
        assert!(!text().contains("secret-1"));
        let both = |token: &str| Ok(Some((account.clone(), token.to_string())));
        assert_eq!(accounts.signed_in(), both("secret-1"));
        // A launcher with a cloud of its own takes no other's
        let only = |server: &str| {
            Accounts::new(
                dir.join("cloud.json"),
                Some(server.into()),
                Box::new(keychain.clone()),
            )
        };
        assert_eq!(
            only("https://cloud.example").account(),
            Some(account.clone())
        );
        assert_eq!(only("https://own.example").account(), None);
        assert_eq!(only("https://own.example").signed_in(), Ok(None));
        // Locked is not signed out
        keychain.unavailable.store(true, Ordering::Relaxed);
        assert_eq!(accounts.signed_in(), Err(KEYCHAIN_LOCKED.into()));

        accounts.connect(account.clone(), "secret-2").unwrap();
        assert!(text().contains("secret-2"));
        assert_eq!(accounts.signed_in(), both("secret-2"));

        // A new name keeps the token; another account's is not taken
        let renamed = Account {
            username: "anna".into(),
            ..account.clone()
        };
        accounts.update(renamed.clone()).unwrap();
        accounts
            .update(Account {
                id: "2".into(),
                ..account.clone()
            })
            .unwrap();
        assert_eq!(
            accounts.signed_in(),
            Ok(Some((renamed, "secret-2".to_string())))
        );

        keychain.unavailable.store(false, Ordering::Relaxed);
        accounts.forget().unwrap();
        assert_eq!(accounts.account(), None);
        assert!(keychain.names().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
