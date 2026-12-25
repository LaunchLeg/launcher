//! The error a command returns: a message key the frontend translates, with
//! values for its placeholders. The frontend reads it as `{ key, params }`
//! (src/lib/core/errors.ts); a command that returns a bare `String` key can only
//! give the key.

use std::collections::BTreeMap;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CommandError {
    pub key: String,
    pub params: BTreeMap<String, String>,
}

impl CommandError {
    pub fn new(key: &str) -> Self {
        Self {
            key: key.to_string(),
            params: BTreeMap::new(),
        }
    }

    /// Adds the value for one of the message's placeholders
    pub fn with(mut self, name: &str, value: impl ToString) -> Self {
        self.params.insert(name.to_string(), value.to_string());
        self
    }

    /// A key with the values for several placeholders at once
    pub fn with_params(key: &str, params: &[(&str, &str)]) -> Self {
        params.iter().fold(Self::new(key), |error, (name, value)| {
            error.with(name, value)
        })
    }
}

impl From<String> for CommandError {
    fn from(key: String) -> Self {
        Self::new(&key)
    }
}

impl From<&str> for CommandError {
    fn from(key: &str) -> Self {
        Self::new(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_key_and_params() {
        let error = CommandError::new("errors.x")
            .with("game", "Game")
            .with("count", 2);
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({ "key": "errors.x", "params": { "count": "2", "game": "Game" } })
        );
    }

    #[test]
    fn with_params_matches_with() {
        assert_eq!(
            CommandError::with_params("errors.x", &[("a", "1"), ("b", "2")]),
            CommandError::new("errors.x").with("a", "1").with("b", "2")
        );
    }

    #[test]
    fn converts_from_a_key() {
        assert_eq!(
            CommandError::from("errors.x"),
            CommandError::new("errors.x")
        );
        assert_eq!(
            CommandError::from(String::from("errors.x")),
            CommandError::new("errors.x")
        );
    }
}
