//! The saved Steam sign-ins. The tokens are in the system's keychain
//! (keychain.rs), and a file names the accounts that have one there. Without a
//! keychain, as on a Linux system with no Secret Service, the file holds the
//! tokens too, as every version before did.

use std::collections::HashMap;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use super::keychain::{delete_secret, read_secret, write_secret, Keychain, SystemKeychain};

/// The launcher's folder in the user's home, set when it is built
/// (scripts/tauri.mjs). Each brand and each dev build has its own.
const DATA_DIR: &str = match option_env!("BRAND_DATA_DIR") {
    Some(dir) => dir,
    None => ".launchleg",
};

/// The file: `<home>/<BRAND_DATA_DIR>/tokens.json`
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub struct TokenStore {
    /// The tokens kept here, by account
    pub tokens: HashMap<String, String>,
    /// The accounts whose token is in the keychain
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keychain: Vec<String>,
}

impl TokenStore {
    pub fn default_path() -> PathBuf {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(DATA_DIR)
            .join("tokens.json")
    }

    /// The saved sessions; none when there is no file yet. A file that is not
    /// a token store is an error (`InvalidData`), so that saving cannot
    /// replace the sessions it may still hold.
    pub fn load(path: &Path) -> io::Result<Self> {
        match std::fs::read_to_string(path) {
            Ok(contents) => serde_json::from_str(&contents)
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err)),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(TokenStore::default()),
            Err(err) => Err(err),
        }
    }

    /// Like `load`, but a file that is not a token store is moved aside to
    /// `tokens.json.<seconds>.bak` and an empty store is returned: for a
    /// change that replaces the file anyway, like a new session.
    pub fn load_or_set_aside(path: &Path) -> io::Result<Self> {
        match Self::load(path) {
            Err(err) if err.kind() == io::ErrorKind::InvalidData => {
                let seconds = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or_default();
                let mut backup = path.as_os_str().to_owned();
                backup.push(format!(".{seconds}.bak"));
                std::fs::rename(path, &backup)?;
                eprintln!(
                    "[auth] {} is not a token store ({err}); kept as {}",
                    path.display(),
                    Path::new(&backup).display()
                );
                Ok(TokenStore::default())
            }
            result => result,
        }
    }

    /// Writes the store through a temporary file, so a crash mid-write
    /// cannot leave half a file. Only the user may read it: it may hold tokens.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(self).map_err(io::Error::other)?;
        let mut temp = path.as_os_str().to_owned();
        temp.push(".tmp");
        // One left by a crash would keep its own permissions
        match std::fs::remove_file(&temp) {
            Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err),
            _ => {}
        }
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(&temp)?.write_all(json.as_bytes())?;
        std::fs::rename(&temp, path)
    }

    pub fn get(&self, account: &str) -> Option<&str> {
        self.tokens.get(account).map(|s| s.as_str())
    }

    pub fn set(&mut self, account: String, token: String) {
        self.tokens.insert(account, token);
    }

    fn list(&mut self, account: &str) {
        if !self.keychain.iter().any(|name| name == account) {
            self.keychain.push(account.to_string());
        }
    }

    fn unlist(&mut self, account: &str) {
        self.keychain.retain(|name| name != account);
    }

    fn lists(&self, account: &str) -> bool {
        self.keychain.iter().any(|name| name == account)
    }
}

/// Why a sign-in couldn't be read, saved or removed, as a message key
pub const LOAD_FAILED: &str = "errors.token_store.load_failed";
pub const SAVE_FAILED: &str = "errors.token_store.save_failed";
/// The keychain has the sign-in, but can't be opened
pub const KEYCHAIN_LOCKED: &str = "errors.token_store.keychain_locked";
/// Signed out, but the keychain still has the sign-in
pub const KEYCHAIN_KEPT: &str = "errors.token_store.keychain_kept";

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Keychain,
    File,
}

/// The saved sign-ins, wherever they are. Its calls block (see `Keychain`):
/// go through `with_sessions` from async code.
pub struct Sessions {
    path: PathBuf,
    keychain: Box<dyn Keychain>,
    /// One change at a time. Whether moving the file's tokens to the keychain
    /// was tried: once a run, as it may ask the user to unlock it.
    move_tried: Mutex<bool>,
}

static SESSIONS: LazyLock<Sessions> = LazyLock::new(|| {
    let service = format!("{} Steam sign-in", DATA_DIR.trim_start_matches('.'));
    Sessions::new(
        TokenStore::default_path(),
        Box::new(SystemKeychain::new(service)),
    )
});

/// Runs `action` on the user's sign-ins, off the async runtime
pub async fn with_sessions<T: Send + 'static>(
    action: impl FnOnce(&Sessions) -> Result<T, &'static str> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(move || action(&SESSIONS))
        .await
        .unwrap_or(Err(LOAD_FAILED))
        .map_err(str::to_string)
}

impl Sessions {
    fn new(path: PathBuf, keychain: Box<dyn Keychain>) -> Self {
        Self {
            path,
            keychain,
            move_tried: Mutex::new(false),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// A damaged file is set aside: its accounts read as signed out, so the
    /// frontend asks to sign in again
    fn load(&self) -> Result<TokenStore, &'static str> {
        TokenStore::load_or_set_aside(&self.path).map_err(|err| {
            eprintln!("[auth] reading the sign-ins failed: {err}");
            LOAD_FAILED
        })
    }

    fn save(&self, store: &TokenStore) -> Result<(), &'static str> {
        store.save(&self.path).map_err(|err| {
            eprintln!("[auth] saving the sign-ins failed: {err}");
            SAVE_FAILED
        })
    }

    /// Puts a token in the keychain and reads it back: only a true says the
    /// keychain has it.
    fn keep(&self, account: &str, token: &str) -> bool {
        // Names of the parts of a long token hold a slash
        if account.is_empty() || account.contains('/') {
            return false;
        }
        let kept = write_secret(&*self.keychain, account, token.as_bytes())
            .and_then(|()| read_secret(&*self.keychain, account));
        match kept {
            Ok(Some(back)) if back == token.as_bytes() => true,
            Ok(_) => {
                eprintln!("[auth] the keychain gave another sign-in back");
                false
            }
            Err(err) => {
                eprintln!("[auth] the keychain can't be used: {err}");
                false
            }
        }
    }

    /// Moves the file's tokens to the keychain. Any that fails stays in the
    /// file, which is written only once the keychain has given the others back.
    fn move_tokens(&self, store: &mut TokenStore) {
        let mut moved = store.clone();
        for (account, token) in &store.tokens {
            if !self.keep(account, token) {
                let _ = delete_secret(&*self.keychain, account);
                break;
            }
            moved.tokens.remove(account);
            moved.list(account);
        }
        if moved.tokens.len() == store.tokens.len() {
            return;
        }
        if self.save(&moved).is_ok() {
            *store = moved;
        } else {
            for account in store.tokens.keys() {
                let _ = delete_secret(&*self.keychain, account);
            }
        }
    }

    fn moved(&self, tried: &mut bool) -> Result<TokenStore, &'static str> {
        let mut store = self.load()?;
        if !*tried && !store.tokens.is_empty() {
            *tried = true;
            self.move_tokens(&mut store);
        }
        Ok(store)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, bool> {
        self.move_tried
            .lock()
            .unwrap_or_else(|err| err.into_inner())
    }

    /// The account's token; None when it is signed out
    pub fn get(&self, account: &str) -> Result<Option<String>, &'static str> {
        let mut tried = self.lock();
        let store = self.moved(&mut tried)?;
        if let Some(token) = store.get(account) {
            return Ok(Some(token.to_string()));
        }
        if !store.lists(account) {
            return Ok(None);
        }
        match read_secret(&*self.keychain, account) {
            Ok(secret) => Ok(secret.and_then(|secret| String::from_utf8(secret).ok())),
            Err(err) => {
                eprintln!("[auth] the keychain can't be read: {err}");
                Err(KEYCHAIN_LOCKED)
            }
        }
    }

    /// Where the account's token is; None when it is signed out
    pub fn place(&self, account: &str) -> Result<Option<Place>, &'static str> {
        let mut tried = self.lock();
        let store = self.moved(&mut tried)?;
        Ok(if store.get(account).is_some() {
            Some(Place::File)
        } else {
            store.lists(account).then_some(Place::Keychain)
        })
    }

    /// Saves a token in the keychain, else in the file
    pub fn set(&self, account: &str, token: &str) -> Result<(), &'static str> {
        let _tried = self.lock();
        let mut store = self.load()?;
        if self.keep(account, token) {
            store.tokens.remove(account);
            store.list(account);
        } else {
            store.set(account.to_string(), token.to_string());
            // An older one it couldn't delete stays listed, for `remove`
            if delete_secret(&*self.keychain, account).is_ok() {
                store.unlist(account);
            }
        }
        self.save(&store)
    }

    /// Removes the token from both places
    pub fn remove(&self, account: &str) -> Result<(), &'static str> {
        let _tried = self.lock();
        let mut store = self.load()?;
        let mut kept = false;
        let in_file = store.tokens.remove(account).is_some();
        let listed = store.lists(account);
        if listed {
            match delete_secret(&*self.keychain, account) {
                Ok(()) => store.unlist(account),
                Err(err) => {
                    eprintln!("[auth] the keychain kept the sign-in: {err}");
                    kept = true;
                }
            }
        }
        if in_file || listed {
            self.save(&store)?;
        }
        if kept {
            Err(KEYCHAIN_KEPT)
        } else {
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_damaged_store_is_an_error_and_is_set_aside_before_a_save() {
        let dir = std::env::temp_dir().join(format!("launcher-tokens-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("tokens.json");

        // No file yet: an empty store, and saving creates the folder
        assert!(TokenStore::load(&path).unwrap().tokens.is_empty());
        let mut store = TokenStore::default();
        store.set("alice".into(), "a".into());
        store.save(&path).unwrap();
        assert_eq!(TokenStore::load(&path).unwrap().get("alice"), Some("a"));

        std::fs::write(&path, "{\"tokens\": {\"alice\": ").unwrap();
        let err = TokenStore::load(&path).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);

        // Set aside, not lost
        let store = TokenStore::load_or_set_aside(&path).unwrap();
        assert!(store.tokens.is_empty());
        assert!(!path.exists());
        let kept: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(kept.len(), 1);
        assert!(kept[0].starts_with("tokens.json.") && kept[0].ends_with(".bak"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    use crate::providers::steam::keychain::fake::FakeKeychain;
    use std::sync::atomic::Ordering;
    use std::sync::Arc;

    /// Sign-ins in a folder of their own, with a stand-in keychain
    fn sessions(name: &str) -> (Sessions, Arc<FakeKeychain>) {
        let dir =
            std::env::temp_dir().join(format!("launcher-sessions-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let keychain = Arc::new(FakeKeychain::default());
        let sessions = Sessions::new(dir.join("tokens.json"), Box::new(keychain.clone()));
        (sessions, keychain)
    }

    fn done(sessions: &Sessions) {
        let _ = std::fs::remove_dir_all(sessions.path().parent().unwrap());
    }

    /// The file as versions before the keychain wrote it
    fn old_file(sessions: &Sessions) {
        std::fs::create_dir_all(sessions.path().parent().unwrap()).unwrap();
        std::fs::write(
            sessions.path(),
            r#"{"tokens": {"alice": "token-a", "bob": "token-b"}}"#,
        )
        .unwrap();
    }

    fn text(sessions: &Sessions) -> String {
        std::fs::read_to_string(sessions.path()).unwrap()
    }

    #[test]
    fn keeps_tokens_in_the_keychain_and_names_in_the_file() {
        let (sessions, keychain) = sessions("keychain");
        assert_eq!(sessions.get("alice"), Ok(None));
        assert_eq!(sessions.place("alice"), Ok(None));
        let token = "t".repeat(5000);
        sessions.set("alice", &token).unwrap();
        assert_eq!(sessions.get("alice"), Ok(Some(token.clone())));
        assert_eq!(sessions.place("alice"), Ok(Some(Place::Keychain)));
        assert!(text(&sessions).contains("alice") && !text(&sessions).contains("ttt"));

        // Locked is not signed out
        keychain.unavailable.store(true, Ordering::Relaxed);
        assert_eq!(sessions.get("alice"), Err(KEYCHAIN_LOCKED));
        // Kept there, so still listed for the next try
        assert_eq!(sessions.remove("alice"), Err(KEYCHAIN_KEPT));
        keychain.unavailable.store(false, Ordering::Relaxed);
        sessions.remove("alice").unwrap();
        assert!(keychain.names().is_empty());
        assert_eq!(sessions.get("alice"), Ok(None));
        assert!(!text(&sessions).contains("alice"));
        done(&sessions);
    }

    #[test]
    fn moves_the_tokens_of_an_older_version() {
        let (sessions, keychain) = sessions("move");
        old_file(&sessions);
        assert_eq!(sessions.get("alice"), Ok(Some("token-a".into())));
        assert_eq!(sessions.get("bob"), Ok(Some("token-b".into())));
        assert_eq!(keychain.names(), ["alice", "bob"]);
        assert!(!text(&sessions).contains("token-"));
        assert_eq!(sessions.place("bob"), Ok(Some(Place::Keychain)));
        done(&sessions);
    }

    #[test]
    fn leaves_the_file_alone_when_the_keychain_fails() {
        for (name, unavailable) in [("none", true), ("garbled", false)] {
            let (sessions, keychain) = sessions(name);
            keychain.unavailable.store(unavailable, Ordering::Relaxed);
            keychain.garbles.store(!unavailable, Ordering::Relaxed);
            old_file(&sessions);
            let before = text(&sessions);
            assert_eq!(sessions.get("alice"), Ok(Some("token-a".into())));
            assert_eq!(sessions.place("alice"), Ok(Some(Place::File)));
            assert_eq!(text(&sessions), before);
            assert!(keychain.names().is_empty());

            // New sign-ins go to the file, and signing out takes them out
            sessions.set("carol", "token-c").unwrap();
            assert_eq!(sessions.get("carol"), Ok(Some("token-c".into())));
            sessions.remove("alice").unwrap();
            assert_eq!(sessions.get("alice"), Ok(None));
            assert_eq!(sessions.get("bob"), Ok(Some("token-b".into())));
            done(&sessions);
        }
    }

    #[test]
    fn keeps_the_file_when_it_cannot_be_rewritten() {
        let (sessions, keychain) = sessions("unwritable");
        old_file(&sessions);
        // The temporary file's name is taken by a folder that isn't empty
        let temp = sessions.path().with_file_name("tokens.json.tmp");
        std::fs::create_dir_all(temp.join("x")).unwrap();
        assert_eq!(sessions.get("alice"), Ok(Some("token-a".into())));
        assert!(text(&sessions).contains("token-a"));
        assert!(keychain.names().is_empty());
        done(&sessions);
    }

    #[test]
    fn a_token_the_keychain_lost_reads_as_signed_out() {
        let (sessions, keychain) = sessions("lost");
        sessions.set("alice", "token-a").unwrap();
        keychain.entries.lock().unwrap().clear();
        assert_eq!(sessions.get("alice"), Ok(None));
        done(&sessions);
    }

    #[test]
    fn a_new_token_in_the_file_wins_over_an_old_one_in_the_keychain() {
        let (sessions, keychain) = sessions("fallback");
        sessions.set("alice", "old").unwrap();
        keychain.unavailable.store(true, Ordering::Relaxed);
        sessions.set("alice", "new").unwrap();
        assert_eq!(sessions.get("alice"), Ok(Some("new".into())));
        keychain.unavailable.store(false, Ordering::Relaxed);
        // Signing out reaches both
        sessions.remove("alice").unwrap();
        assert!(keychain.names().is_empty());
        assert!(!text(&sessions).contains("new"));
        done(&sessions);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_user_may_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let (sessions, keychain) = sessions("mode");
        keychain.unavailable.store(true, Ordering::Relaxed);
        old_file(&sessions);
        sessions.set("alice", "token").unwrap();
        let mode = std::fs::metadata(sessions.path())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        done(&sessions);
    }
}
