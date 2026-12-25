//! Find-and-replace over a whole text file

use regex::{NoExpand, RegexBuilder};

use super::PatchError;
use crate::patches::replacements::{Replacement, INVALID_REGEX};

/// Applies the rules in order, each to the result of the one before. In a
/// regex, `^` and `$` match at every line, before a `\r\n` too. Counts the
/// matches replaced.
pub fn replace(text: &str, rules: &[Replacement]) -> Result<(String, usize), PatchError> {
    let mut current = text.to_string();
    let mut count = 0;
    for rule in rules {
        let pattern = if rule.regex {
            rule.from.clone()
        } else {
            regex::escape(&rule.from)
        };
        let re = RegexBuilder::new(&pattern)
            .multi_line(true)
            .crlf(true)
            .build()
            .map_err(|_| PatchError::new(INVALID_REGEX))?;
        let found = re
            .find_iter(&current)
            .filter(|found| found.as_str() != rule.to)
            .count();
        if found > 0 {
            current = re.replace_all(&current, NoExpand(&rule.to)).into_owned();
            count += found;
        }
    }
    Ok((current, count))
}

#[cfg(test)]
mod tests {
    use super::super::tests::run;
    use super::super::ConfigFormat::Text;

    const INI: &str = "; Game settings\r\n[Network]\r\nHost=api.example.com\r\nPort=7777\r\n\r\n[Video]\r\nFullscreen=1\r\n";

    #[test]
    fn replaces_literals_and_line_patterns() {
        let (updated, count) = run(
            Text,
            INI,
            r#"{"replacements": [
                {"from": "api.example.com", "to": "cs.example.org"},
                {"from": "^Port=.*$", "to": "Port=7778", "regex": true},
                {"from": "Fullscreen=1", "to": "Fullscreen=1"}
            ]}"#,
        );
        assert_eq!(count, 2);
        assert_eq!(
            updated,
            INI.replace("api.example.com", "cs.example.org")
                .replace("Port=7777", "Port=7778")
        );
    }

    #[test]
    fn leaves_text_without_matches_as_it_is() {
        let (updated, count) = run(
            Text,
            INI,
            r#"{"replacements": [{"from": "nothing", "to": "x"}]}"#,
        );
        assert_eq!((updated.as_str(), count), (INI, 0));
    }
}
