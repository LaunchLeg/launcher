//! Connecting: the player approves this launcher in the browser, which comes
//! back with a code (`<scheme>://cloud/connect`). The code is only good with
//! the secret made here (PKCE), so whoever else sees the link can't use it.

use std::sync::Mutex;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Url;
use sha2::{Digest, Sha256};

use crate::error::CommandError;

const NOT_WAITING: &str = "errors.cloud.not_waiting";

/// What this launcher asks for: `profile` is the name and opening the panel
pub const SCOPES: [&str; 3] = ["profile", "data", "saves"];

pub struct Attempt {
    pub server: Url,
    pub features: Vec<String>,
    state: String,
    pub verifier: String,
}

/// The one under way. Not kept past the launcher's end: connect again then.
static WAITING: Mutex<Option<Attempt>> = Mutex::new(None);

fn waiting() -> std::sync::MutexGuard<'static, Option<Attempt>> {
    WAITING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn secret() -> Result<String, CommandError> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|err| {
        eprintln!("[cloud] no randomness: {err}");
        CommandError::new("errors.cloud_connect.failed")
    })?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

impl Attempt {
    pub fn new(server: Url, features: Vec<String>) -> Result<Self, CommandError> {
        Ok(Self {
            server,
            features,
            state: secret()?,
            verifier: secret()?,
        })
    }

    /// The page to approve it on
    pub fn page(&self, computer: &str, scheme: &str) -> Url {
        let mut url = self.server.clone();
        url.set_path("/connect");
        url.query_pairs_mut()
            .append_pair("name", computer)
            .append_pair(
                "challenge",
                &URL_SAFE_NO_PAD.encode(Sha256::digest(&self.verifier)),
            )
            .append_pair("state", &self.state)
            .append_pair("scheme", scheme)
            .append_pair("scopes", &SCOPES.join(" "));
        url
    }

    /// Takes the place of one before it
    pub fn wait(self) {
        *waiting() = Some(self);
    }
}

/// The attempt a code belongs to, which is over with it. A link has to carry
/// its state; a code the player pasted has none.
pub fn take(state: Option<&str>) -> Result<Attempt, CommandError> {
    let mut waiting = waiting();
    let ours = waiting
        .as_ref()
        .is_some_and(|attempt| state.is_none_or(|state| state == attempt.state));
    if !ours {
        return Err(NOT_WAITING.into());
    }
    waiting.take().ok_or_else(|| NOT_WAITING.into())
}

/// After a code that didn't work, so another can be pasted
pub fn put_back(attempt: Attempt) {
    waiting().get_or_insert(attempt);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_attempt_under_way_is_finished() {
        let attempt =
            || Attempt::new(Url::parse("https://cloud.example/").unwrap(), Vec::new()).unwrap();
        assert!(take(None).is_err());
        let first = attempt();
        let state = first.state.clone();
        let page = first.page("My PC & more", "launchleg");
        assert!(!page.as_str().contains(&first.verifier));
        let query: std::collections::HashMap<_, _> = page.query_pairs().into_owned().collect();
        assert_eq!(page.path(), "/connect");
        assert_eq!(query["name"], "My PC & more");
        assert_eq!(query["scopes"], "profile data saves");
        assert_eq!(query["challenge"].len(), 43);

        first.wait();
        assert!(take(Some("other")).is_err());
        let taken = take(Some(&state)).ok().unwrap();
        // Once
        assert!(take(Some(&state)).is_err());
        put_back(taken);
        assert!(take(None).is_ok());
    }
}
