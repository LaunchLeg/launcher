//! The rules a registry's string patches apply

use regex::{NoExpand, Regex};
use serde::Deserialize;

pub const INVALID_REGEX: &str = "errors.patch.invalid_regex";

/// One rule: `from` (a literal, or a Rust regex with `regex`) becomes `to`,
/// taken as written (no `$1` groups).
#[derive(Clone, Debug, Deserialize)]
pub struct Replacement {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub regex: bool,
}

/// What kind of file a string patch reads
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    /// Unity IL2CPP `global-metadata.dat`
    Metadata,
    /// A .NET (Mono) assembly
    Assembly,
}

/// Rules ready to apply, in order, each to the result of the one before
pub struct Rules(Vec<(Regex, String)>);

impl Rules {
    pub fn compile(replacements: &[Replacement]) -> Result<Rules, String> {
        replacements
            .iter()
            .map(|r| {
                let pattern = if r.regex {
                    r.from.clone()
                } else {
                    regex::escape(&r.from)
                };
                Regex::new(&pattern)
                    .map(|re| (re, r.to.clone()))
                    .map_err(|_| INVALID_REGEX.to_string())
            })
            .collect::<Result<_, _>>()
            .map(Rules)
    }

    pub fn apply(&self, original: &str) -> String {
        let mut updated = original.to_string();
        for (re, to) in &self.0 {
            if let std::borrow::Cow::Owned(changed) = re.replace_all(&updated, NoExpand(to)) {
                updated = changed;
            }
        }
        updated
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(from: &str, to: &str, regex: bool) -> Replacement {
        Replacement {
            from: from.into(),
            to: to.into(),
            regex,
        }
    }

    #[test]
    fn applies_rules_in_order() {
        let rules = Rules::compile(&[
            rule("api.example.com", "cs.example.org", false),
            rule(r"^cs\.", "https://cs.", true),
        ])
        .unwrap();
        assert_eq!(rules.apply("api.example.com"), "https://cs.example.org");
        // A literal's dot is not a wildcard
        assert_eq!(rules.apply("apixexample.com"), "apixexample.com");
    }

    #[test]
    fn takes_the_replacement_as_written() {
        let rules = Rules::compile(&[rule("(a)", "$1$$", true)]).unwrap();
        assert_eq!(rules.apply("a"), "$1$$");
    }

    #[test]
    fn refuses_a_bad_pattern() {
        assert_eq!(
            Rules::compile(&[rule("(", "x", true)]).err().as_deref(),
            Some(INVALID_REGEX)
        );
        // The same text as a literal is fine
        assert!(Rules::compile(&[rule("(", "x", false)]).is_ok());
    }
}
