//! INI files: `key=value` lines, grouped under `[section]` headers. Keys
//! before the first header are the file's own. A path is `[key]` for one of
//! those, `[section, key]` for a key in a section, or `[section]` for a whole
//! section. Names match without regard to case; with a name written twice,
//! the first counts.
//!
//! `;` and `#` start a comment line. Keys and values are separated by `=` or
//! `:`, whichever comes first on the line, and new lines use the separator the
//! file already does. Values are text, trimmed: numbers are written as
//! written and `true`/`false` as those words. A comment after a value is part
//! of it, as most readers of INI files take it.

use super::tree::{
    indentation, line_end, line_start, past_newline, whole_lines, Entry, Kind, Node, Parent,
    Segment, Splice, Val,
};
use super::{Ctx, PatchError, Syntax, PARSE_FAILED, PATH_BLOCKED, UNSUPPORTED_VALUE};

pub struct Ini;

/// A section being read: its entry, with the keys found so far
struct Open {
    key: String,
    key_start: usize,
    key_end: usize,
    start: usize,
    end: usize,
    entries: Vec<Entry>,
}

impl Open {
    fn close(self) -> Entry {
        Entry {
            key: self.key,
            key_start: self.key_start,
            key_end: self.key_end,
            value: Node {
                start: self.start,
                end: self.end,
                kind: Kind::Map {
                    entries: self.entries,
                    flow: false,
                },
            },
        }
    }
}

/// The file as a map: its own keys, then a map per section. A section's node
/// runs from the end of its header line to the end of its last key, so
/// comments after that stay where they are when it changes.
pub fn parse(text: &str) -> Result<Node, PatchError> {
    let mut root = Vec::new();
    let mut section: Option<Open> = None;
    let mut pos = 0;
    while pos < text.len() {
        let end = line_end(text, pos);
        let line = &text[pos..end];
        let from = pos + (line.len() - line.trim_start().len());
        let content = line.trim();
        let content_end = from + content.len();
        if content.is_empty() || content.starts_with(';') || content.starts_with('#') {
            // Nothing to read
        } else if let Some(rest) = content.strip_prefix('[') {
            let close = rest
                .find(']')
                .ok_or_else(|| PatchError::at_line(PARSE_FAILED, text, from))?;
            let name = rest[..close].trim();
            if name.is_empty() {
                return Err(PatchError::at_line(PARSE_FAILED, text, from));
            }
            if let Some(open) = section.take() {
                root.push(open.close());
            }
            section = Some(Open {
                key: name.to_string(),
                key_start: from,
                key_end: from + close + 2,
                start: end,
                end,
                entries: Vec::new(),
            });
        } else {
            let (key, value_start) = match content.find(['=', ':']) {
                Some(at) => {
                    let rest = &content[at + 1..];
                    let value = rest.trim();
                    let start = if value.is_empty() {
                        content_end
                    } else {
                        from + at + 1 + (rest.len() - rest.trim_start().len())
                    };
                    (content[..at].trim_end(), start)
                }
                // A key without a value
                None => (content, content_end),
            };
            if key.is_empty() {
                return Err(PatchError::at_line(PARSE_FAILED, text, from));
            }
            let entry = Entry {
                key: key.to_string(),
                key_start: from,
                key_end: from + key.len(),
                value: Node {
                    start: value_start,
                    end: content_end,
                    kind: Kind::Scalar(Val::Str(text[value_start..content_end].to_string())),
                },
            };
            match &mut section {
                Some(open) => {
                    open.end = content_end;
                    open.entries.push(entry);
                }
                None => root.push(entry),
            }
        }
        let next = past_newline(text, end);
        if next == end {
            break;
        }
        pos = next;
    }
    if let Some(open) = section.take() {
        root.push(open.close());
    }
    Ok(Node {
        start: 0,
        end: text.len(),
        kind: Kind::Map {
            entries: root,
            flow: false,
        },
    })
}

/// A key a line can hold: it would read back as itself
fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.trim() == key
        && !key.contains(['=', ':', '\n', '\r'])
        && !key.starts_with(['[', ';', '#'])
}

/// A section name a header can hold
fn valid_section(name: &str) -> bool {
    !name.is_empty() && name.trim() == name && !name.contains([']', '\n', '\r'])
}

/// A value a line can hold: one line, read back trimmed
fn valid_value(value: &str) -> bool {
    value.trim() == value && !value.contains(['\n', '\r'])
}

impl Ini {
    /// What goes between a key and its value, as the file has it
    fn separator<'a>(&self, text: &'a str, root: &Node) -> &'a str {
        fn find<'a>(text: &'a str, node: &Node) -> Option<&'a str> {
            let Kind::Map { entries, .. } = &node.kind else {
                return None;
            };
            entries.iter().find_map(|entry| match entry.value.kind {
                Kind::Scalar(_) if entry.value.start < entry.value.end => {
                    Some(&text[entry.key_end..entry.value.start])
                }
                Kind::Scalar(_) => None,
                _ => find(text, &entry.value),
            })
        }
        find(text, root).unwrap_or("=")
    }

    fn sep<'a>(&self, ctx: &Ctx<'a>) -> &'a str {
        parse(ctx.text)
            .ok()
            .map_or("=", |root| self.separator(ctx.text, &root))
    }

    /// A `key=value` line, without its line break
    fn line(
        &self,
        key: &str,
        value: &Val,
        sep: &str,
        path: &Segment,
    ) -> Result<String, PatchError> {
        let Val::Str(value) = value else {
            return Err(PatchError::new(PATH_BLOCKED).with("path", path.key()));
        };
        if !valid_key(key) || !valid_value(value) {
            return Err(PatchError::new(UNSUPPORTED_VALUE));
        }
        Ok(format!("{key}{sep}{value}"))
    }

    /// The lines of a section's keys, each after a line break
    fn body(
        &self,
        ctx: &Ctx,
        entries: &[(String, Val)],
        sep: &str,
        at: &Segment,
    ) -> Result<String, PatchError> {
        let mut out = String::new();
        for (key, value) in entries {
            out.push_str(ctx.nl);
            out.push_str(&self.line(key, value, sep, at)?);
        }
        Ok(out)
    }
}

impl Syntax for Ini {
    fn parse(&self, text: &str) -> Result<Node, PatchError> {
        parse(text)
    }

    fn same_key(&self) -> fn(&str, &str) -> bool {
        |a, b| a.eq_ignore_ascii_case(b)
    }

    fn normalize(&self, value: Val, path: &[Segment]) -> Result<Val, PatchError> {
        match value {
            Val::Str(text) if valid_value(&text) => Ok(Val::Str(text)),
            Val::Num(raw) => Ok(Val::Str(raw)),
            Val::Bool(on) => Ok(Val::Str(on.to_string())),
            // A whole section, at the top only
            Val::Obj(entries) if path.len() <= 1 => entries
                .into_iter()
                .map(|(key, value)| match value {
                    Val::Obj(_) | Val::Arr(_) | Val::Null => {
                        Err(PatchError::at(UNSUPPORTED_VALUE, path))
                    }
                    value => Ok((key, self.normalize(value, path)?)),
                })
                .collect::<Result<_, _>>()
                .map(Val::Obj),
            _ => Err(PatchError::at(UNSUPPORTED_VALUE, path)),
        }
    }

    fn write_string(&self, _ctx: &Ctx, _node: &Node, new: &str) -> String {
        new.into()
    }

    fn replace(
        &self,
        ctx: &Ctx,
        node: &Node,
        parent: Option<Parent>,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError> {
        let Some(Parent {
            node:
                Node {
                    kind: Kind::Map { entries, .. },
                    ..
                },
            index,
        }) = parent
        else {
            return Err(PatchError::new(PATH_BLOCKED));
        };
        let entry = &entries[index];
        let sep = self.sep(ctx);
        let splice = match (value, &node.kind) {
            (Val::Str(new), Kind::Scalar(_)) => {
                if !valid_value(new) {
                    return Err(PatchError::new(UNSUPPORTED_VALUE));
                }
                // A key written without a separator gets one
                if ctx.text[entry.key_end..node.start].contains(['=', ':']) {
                    Splice::new(node.start, node.end, new.as_str())
                } else {
                    Splice::new(entry.key_end, node.end, format!("{sep}{new}"))
                }
            }
            (Val::Obj(new), Kind::Map { .. }) => Splice::new(
                node.start,
                node.end,
                self.body(ctx, new, sep, &Segment::Key(entry.key.clone()))?,
            ),
            _ => return Err(PatchError::new(PATH_BLOCKED)),
        };
        Ok(vec![splice])
    }

    fn insert(
        &self,
        ctx: &Ctx,
        parent: &Node,
        at: &Segment,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError> {
        let text = ctx.text;
        let nl = ctx.nl;
        let Kind::Map { entries, .. } = &parent.kind else {
            return Err(PatchError::new(PATH_BLOCKED));
        };
        let key = at.key();
        let sep = self.sep(ctx);
        // Only the file itself starts at 0: a section's node starts after its
        // header line. A key of a section goes after its last key, or its
        // header.
        if parent.start != 0 {
            let line = self.line(&key, value, sep, at)?;
            let (pos, indent) = match entries.last() {
                Some(last) => (
                    line_end(text, last.key_start),
                    indentation(text, last.key_start).to_string(),
                ),
                None => (parent.start, String::new()),
            };
            return Ok(vec![Splice::new(pos, pos, format!("{nl}{indent}{line}"))]);
        }

        match value {
            // A new section, at the end of the file
            Val::Obj(keys) => {
                if !valid_section(&key) {
                    return Err(PatchError::new(UNSUPPORTED_VALUE));
                }
                let lead =
                    if text.is_empty() || text.ends_with("\n\n") || text.ends_with("\r\n\r\n") {
                        String::new()
                    } else if text.ends_with('\n') {
                        nl.to_string()
                    } else {
                        format!("{nl}{nl}")
                    };
                let body = self.body(ctx, keys, sep, at)?;
                let end = text.len();
                Ok(vec![Splice::new(
                    end,
                    end,
                    format!("{lead}[{key}]{body}{nl}"),
                )])
            }
            // A key of the file's own: after the last one, else before the
            // first section, else at the end
            _ => {
                let line = self.line(&key, value, sep, at)?;
                let own = entries
                    .iter()
                    .rev()
                    .find(|entry| matches!(entry.value.kind, Kind::Scalar(_)));
                let first_section = entries
                    .iter()
                    .find(|entry| matches!(entry.value.kind, Kind::Map { .. }));
                let splice = match (own, first_section) {
                    (Some(last), _) => {
                        let pos = line_end(text, last.key_start);
                        Splice::new(pos, pos, format!("{nl}{line}"))
                    }
                    (None, Some(section)) => {
                        let pos = line_start(text, section.key_start);
                        Splice::new(pos, pos, format!("{line}{nl}"))
                    }
                    (None, None) => {
                        let lead = if text.is_empty() || text.ends_with('\n') {
                            ""
                        } else {
                            nl
                        };
                        let end = text.len();
                        Splice::new(end, end, format!("{lead}{line}{nl}"))
                    }
                };
                Ok(vec![splice])
            }
        }
    }

    fn remove(&self, ctx: &Ctx, parent: &Node, index: usize) -> Result<Vec<Splice>, PatchError> {
        let Kind::Map { entries, .. } = &parent.kind else {
            return Err(PatchError::new(PATH_BLOCKED));
        };
        let entry = &entries[index];
        let end = entry.value.end.max(entry.key_end);
        let (from, to) = whole_lines(ctx.text, entry.key_start, end);
        Ok(vec![Splice::new(from, to, "")])
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fails, run};
    use super::super::{read_values, ConfigFormat, PATH_BLOCKED, UNSUPPORTED_VALUE};
    use super::*;

    const INI: ConfigFormat = ConfigFormat::Ini;

    #[test]
    fn reads_keys_sections_and_comments() {
        let text = "; top\nname = Game\n\n[Video]\n# size\nWidth=1920\nFullscreen\n[audio]\nvolume: 0.5 ; loud\n";
        let root = parse(text).unwrap();
        assert!(root.to_val().same(&Val::Obj(vec![
            ("name".into(), Val::Str("Game".into())),
            (
                "Video".into(),
                Val::Obj(vec![
                    ("Width".into(), Val::Str("1920".into())),
                    ("Fullscreen".into(), Val::Str("".into())),
                ])
            ),
            (
                "audio".into(),
                Val::Obj(vec![("volume".into(), Val::Str("0.5 ; loud".into()))])
            ),
        ])));
        assert!(parse("[open\n").is_err());
        assert!(parse("= 1\n").is_err());
    }

    #[test]
    fn sets_values_in_place_matching_any_case() {
        let (out, count) = run(
            INI,
            "; video\r\n[Video]\r\nWidth = 1280 \r\nHeight = 720\r\n",
            r#"{"set": [{"path": ["video", "width"], "value": 1920}, {"path": ["Video", "Height"], "value": "1080"}]}"#,
        );
        assert_eq!(count, 2);
        assert_eq!(
            out,
            "; video\r\n[Video]\r\nWidth = 1920 \r\nHeight = 1080\r\n"
        );
    }

    #[test]
    fn adds_keys_after_the_last_one_with_the_files_separator() {
        let (out, _) = run(
            INI,
            "[Video]\n  Width: 1\n; later\n\n[Audio]\nOn: 1\n",
            r#"{"set": [{"path": ["Video", "VSync"], "value": true}, {"path": ["Audio", "Off"], "value": false}]}"#,
        );
        assert_eq!(
            out,
            "[Video]\n  Width: 1\n  VSync: true\n; later\n\n[Audio]\nOn: 1\nOff: false\n"
        );
        // A key with no value gets one, and an empty section its first key
        let (out, _) = run(
            INI,
            "[A]\nFlag\n[B]\n",
            r#"{"set": [{"path": ["A", "Flag"], "value": 1}, {"path": ["B", "x"], "value": 2}]}"#,
        );
        assert_eq!(out, "[A]\nFlag=1\n[B]\nx=2\n");
    }

    #[test]
    fn adds_sections_at_the_end_and_own_keys_before_the_first_section() {
        let (out, _) = run(
            INI,
            "[A]\nx=1",
            r#"{"set": [{"path": ["B", "y"], "value": 2}, {"path": ["top"], "value": "t"}]}"#,
        );
        assert_eq!(out, "top=t\n[A]\nx=1\n\n[B]\ny=2\n");
        let (out, _) = run(INI, "", r#"{"set": [{"path": ["S", "k"], "value": "v"}]}"#);
        assert_eq!(out, "[S]\nk=v\n");
        let (out, _) = run(
            INI,
            "a=1\n[S]\n",
            r#"{"set": [{"path": ["b"], "value": 2}]}"#,
        );
        assert_eq!(out, "a=1\nb=2\n[S]\n");
    }

    #[test]
    fn writes_keys_with_backslashes_as_eden_names_them() {
        // Eden's External Content folders, in user/config/qt-config.ini
        let patch = r#"{"set": [
            {"path": ["UI", "Paths\\external_content_dirs\\size"], "value": 1},
            {"path": ["UI", "Paths\\external_content_dirs\\1\\path"], "value": "C:/Eden/Games"}
        ]}"#;
        let (out, count) = run(INI, "", patch);
        assert_eq!(count, 2);
        assert_eq!(
            out,
            "[UI]\nPaths\\external_content_dirs\\size=1\nPaths\\external_content_dirs\\1\\path=C:/Eden/Games\n"
        );
        // Eden's own file, with its keys around them: set in place
        let (out, _) = run(
            INI,
            "[UI]\nPaths\\external_content_dirs\\size=1\nPaths\\external_content_dirs\\1\\path=D:/Old\nPaths\\gamedirs\\size=0\n",
            patch,
        );
        assert_eq!(
            out,
            "[UI]\nPaths\\external_content_dirs\\size=1\nPaths\\external_content_dirs\\1\\path=C:/Eden/Games\nPaths\\gamedirs\\size=0\n"
        );
    }

    #[test]
    fn replaces_a_whole_section() {
        let (out, _) = run(
            INI,
            "[S] ; keep\na=1\nb=2\n[T]\n",
            r#"{"set": [{"path": ["S"], "value": {"c": 3}}]}"#,
        );
        assert_eq!(out, "[S] ; keep\nc=3\n[T]\n");
    }

    #[test]
    fn removes_keys_and_sections() {
        let (out, count) = run(
            INI,
            "a=1\n[S]\nx=1\ny=2\n\n[T]\nz=3",
            r#"{"remove": [["S", "x"], ["T"], ["missing"]]}"#,
        );
        assert_eq!(count, 2);
        assert_eq!(out, "a=1\n[S]\ny=2\n");
    }

    #[test]
    fn replaces_text_in_values_only() {
        let (out, count) = run(
            INI,
            "[Net]\nhost=old.example\nold=1\n",
            r#"{"replacements": [{"from": "old", "to": "new"}]}"#,
        );
        assert_eq!(count, 1);
        assert_eq!(out, "[Net]\nhost=new.example\nold=1\n");
    }

    #[test]
    fn refuses_what_a_line_cannot_hold() {
        let deep = fails(
            INI,
            "[S]\na=1\n",
            r#"{"set": [{"path": ["S", "a", "b"], "value": 1}]}"#,
        );
        assert_eq!(deep.key, PATH_BLOCKED);
        let lines = fails(INI, "", r#"{"set": [{"path": ["a"], "value": "x\ny"}]}"#);
        assert_eq!(lines.key, UNSUPPORTED_VALUE);
        let list = fails(INI, "", r#"{"set": [{"path": ["a"], "value": [1]}]}"#);
        assert_eq!(list.key, UNSUPPORTED_VALUE);
        let key = fails(INI, "", r#"{"set": [{"path": ["S", "a=b"], "value": 1}]}"#);
        assert_eq!(key.key, UNSUPPORTED_VALUE);
    }

    #[test]
    fn reads_values_at_paths() {
        let values = read_values(
            INI,
            "a=1\n[S]\nb = two\n",
            &[
                vec![Segment::Key("a".into())],
                vec![Segment::Key("s".into()), Segment::Key("B".into())],
                vec![Segment::Key("S".into()), Segment::Key("c".into())],
            ],
        )
        .unwrap();
        assert_eq!(
            values,
            [
                Some(serde_json::json!("1")),
                Some(serde_json::json!("two")),
                None
            ]
        );
    }
}
