//! A registry's list of files in an instance folder, as mods' `remove` and
//! `keep` lists give it: like a Steam file list (see files::filter), a path
//! from the instance folder matched whole (any case, either slash), or
//! `regex:` and a pattern tested against the path with "/" slashes. A path
//! ending in a slash is a folder, with everything in it.

use regex::Regex;

enum Rule {
    File(String),
    Folder(String),
    Pattern(Regex),
}

pub struct Rules(Vec<Rule>);

/// A list entry that is not a valid regular expression
#[derive(Debug)]
pub struct InvalidPattern;

impl Rules {
    /// Blank entries are left out. No entries means no files: unlike a
    /// download's file list, an empty list never stands for everything.
    pub fn parse(lines: &[String]) -> Result<Self, InvalidPattern> {
        let mut rules = Vec::new();
        for line in lines.iter().map(|line| line.trim()) {
            if line.is_empty() {
                continue;
            }
            if let Some(pattern) = line.strip_prefix("regex:") {
                let regex = Regex::new(pattern).map_err(|_| InvalidPattern)?;
                rules.push(Rule::Pattern(regex));
                continue;
            }
            let path = line.replace('\\', "/");
            let path = path.trim_start_matches("./");
            if let Some(folder) = path.strip_suffix('/') {
                let folder = folder.trim_end_matches('/');
                if !folder.is_empty() {
                    rules.push(Rule::Folder(folder.to_ascii_lowercase()));
                }
            } else if !path.is_empty() {
                rules.push(Rule::File(path.to_ascii_lowercase()));
            }
        }
        Ok(Self(rules))
    }

    /// A list of no files
    pub fn none() -> Self {
        Self(Vec::new())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Whether the file (or link) at `path` is listed
    pub fn matches_file(&self, path: &str) -> bool {
        let lower = path.to_ascii_lowercase();
        self.0.iter().any(|rule| match rule {
            Rule::File(file) => lower == *file,
            Rule::Folder(folder) => is_under(&lower, folder),
            Rule::Pattern(regex) => regex.is_match(path),
        })
    }

    /// Whether the folder at `path` is listed as a whole
    pub fn covers_folder(&self, path: &str) -> bool {
        let lower = path.to_ascii_lowercase();
        self.0.iter().any(|rule| match rule {
            Rule::Folder(folder) => lower == *folder || is_under(&lower, folder),
            _ => false,
        })
    }

    /// Whether the folder at `path` may hold a file listed: a walk needn't
    /// look into the others
    pub fn may_hold(&self, path: &str) -> bool {
        let lower = path.to_ascii_lowercase();
        self.0.iter().any(|rule| match rule {
            Rule::File(file) => is_under(file, &lower),
            Rule::Folder(folder) => {
                lower == *folder || is_under(&lower, folder) || is_under(folder, &lower)
            }
            Rule::Pattern(_) => true,
        })
    }
}

fn is_under(path: &str, folder: &str) -> bool {
    path.len() > folder.len() && path.starts_with(folder) && path.as_bytes()[folder.len()] == b'/'
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(list: &[&str]) -> Rules {
        Rules::parse(&list.iter().map(|l| l.to_string()).collect::<Vec<_>>()).unwrap()
    }

    #[test]
    fn matches_paths_folders_and_patterns() {
        let list = rules(&["Cfg\\Game.ini", "BepInEx/config/", r"regex:^saves/.*\.sav$"]);
        assert!(list.matches_file("cfg/game.ini"));
        assert!(list.matches_file("BepInEx/config/a/b.cfg"));
        assert!(!list.matches_file("BepInEx/configs.cfg"));
        assert!(list.matches_file("saves/1.sav"));
        assert!(!list.matches_file("other/cfg/game.ini"));
        assert!(list.covers_folder("bepinex/config"));
        assert!(!list.covers_folder("bepinex"));
        assert!(list.may_hold("anywhere"));
        let list = rules(&["cfg/a/game.ini", "Mods/x/"]);
        for held in ["CFG", "cfg/a", "mods", "Mods/X", "mods/x/deep"] {
            assert!(list.may_hold(held), "{held}");
        }
        assert!(!list.may_hold("cfg/b") && !list.may_hold("data"));
    }

    #[test]
    fn blank_entries_list_nothing() {
        assert!(rules(&["", "  "]).is_empty());
        assert!(Rules::parse(&["regex:(".to_string()]).is_err());
    }
}
