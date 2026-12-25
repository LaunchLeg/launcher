//! JSON, with `//` and `/* */` comments allowed (as many games' settings files
//! have them). A parser of its own, as it has to tell where every value is.

use super::tree::{
    first_on_line, indentation, json_string, line_end, whole_lines, Entry, Kind, Node, Parent,
    Segment, Splice, Val,
};
use super::{Ctx, PatchError, Syntax, PARSE_FAILED};

/// Nesting deeper than this is refused rather than risk the stack
const MAX_DEPTH: usize = 256;

pub struct Json;

/// A value a registry gives, as JSON text
pub fn parse_value(text: &str) -> Result<Val, PatchError> {
    Ok(parse(text)?.to_val())
}

pub fn parse(text: &str) -> Result<Node, PatchError> {
    let mut reader = Reader { text, pos: 0 };
    reader.skip()?;
    let root = reader.value(0)?;
    reader.skip()?;
    if reader.pos < text.len() {
        return Err(reader.error());
    }
    Ok(root)
}

struct Reader<'a> {
    text: &'a str,
    pos: usize,
}

impl Reader<'_> {
    fn error(&self) -> PatchError {
        PatchError::at_line(PARSE_FAILED, self.text, self.pos)
    }

    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.pos).copied()
    }

    fn rest(&self) -> &str {
        &self.text[self.pos..]
    }

    /// Past whitespace and comments
    fn skip(&mut self) -> Result<(), PatchError> {
        loop {
            match self.peek() {
                Some(b' ' | b'\t' | b'\n' | b'\r') => self.pos += 1,
                Some(b'/') if self.rest().starts_with("//") => {
                    self.pos = self.text[self.pos..]
                        .find('\n')
                        .map_or(self.text.len(), |at| self.pos + at);
                }
                Some(b'/') if self.rest().starts_with("/*") => match self.rest()[2..].find("*/") {
                    Some(at) => self.pos += at + 4,
                    None => return Err(self.error()),
                },
                _ => return Ok(()),
            }
        }
    }

    fn expect(&mut self, byte: u8) -> Result<(), PatchError> {
        if self.peek() == Some(byte) {
            self.pos += 1;
            Ok(())
        } else {
            Err(self.error())
        }
    }

    fn value(&mut self, depth: usize) -> Result<Node, PatchError> {
        if depth > MAX_DEPTH {
            return Err(self.error());
        }
        let start = self.pos;
        let kind = match self.peek() {
            Some(b'{') => {
                self.pos += 1;
                let mut entries = Vec::new();
                self.skip()?;
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                } else {
                    loop {
                        let key_start = self.pos;
                        let key = self.string()?;
                        let key_end = self.pos;
                        self.skip()?;
                        self.expect(b':')?;
                        self.skip()?;
                        let value = self.value(depth + 1)?;
                        entries.push(Entry {
                            key,
                            key_start,
                            key_end,
                            value,
                        });
                        self.skip()?;
                        match self.peek() {
                            Some(b',') => {
                                self.pos += 1;
                                self.skip()?;
                            }
                            Some(b'}') => {
                                self.pos += 1;
                                break;
                            }
                            _ => return Err(self.error()),
                        }
                    }
                }
                Kind::Map {
                    entries,
                    flow: true,
                }
            }
            Some(b'[') => {
                self.pos += 1;
                let mut items = Vec::new();
                self.skip()?;
                if self.peek() == Some(b']') {
                    self.pos += 1;
                } else {
                    loop {
                        items.push(self.value(depth + 1)?);
                        self.skip()?;
                        match self.peek() {
                            Some(b',') => {
                                self.pos += 1;
                                self.skip()?;
                            }
                            Some(b']') => {
                                self.pos += 1;
                                break;
                            }
                            _ => return Err(self.error()),
                        }
                    }
                }
                Kind::Seq { items, flow: true }
            }
            Some(b'"') => Kind::Scalar(Val::Str(self.string()?)),
            Some(b'-' | b'0'..=b'9') => {
                let len = self
                    .rest()
                    .find(|c: char| !matches!(c, '-' | '+' | '.' | 'e' | 'E' | '0'..='9'))
                    .unwrap_or(self.rest().len());
                let raw = self.rest()[..len].to_string();
                if serde_json::from_str::<serde_json::Number>(&raw).is_err() {
                    return Err(self.error());
                }
                self.pos += len;
                Kind::Scalar(Val::Num(raw))
            }
            _ => {
                let word = self
                    .rest()
                    .find(|c: char| !c.is_ascii_alphanumeric())
                    .map_or(self.rest(), |at| &self.rest()[..at]);
                let value = match word {
                    "true" => Val::Bool(true),
                    "false" => Val::Bool(false),
                    "null" => Val::Null,
                    _ => return Err(self.error()),
                };
                self.pos += word.len();
                Kind::Scalar(value)
            }
        };
        Ok(Node {
            start,
            end: self.pos,
            kind,
        })
    }

    fn string(&mut self) -> Result<String, PatchError> {
        let start = self.pos;
        self.expect(b'"')?;
        let bytes = self.text.as_bytes();
        loop {
            match bytes.get(self.pos) {
                Some(b'\\') => self.pos += 2,
                Some(b'"') => {
                    self.pos += 1;
                    break;
                }
                Some(&b) if b >= 0x20 => self.pos += 1,
                _ => return Err(self.error()),
            }
        }
        serde_json::from_str(&self.text[start..self.pos]).map_err(|_| {
            self.pos = start;
            self.error()
        })
    }
}

/* Writing values */

/// `value` as JSON over several lines, its nested lines starting with
/// `indent` and one `unit` more per level
pub fn pretty(value: &Val, indent: &str, unit: &str, nl: &str) -> String {
    let inner = format!("{indent}{unit}");
    match value {
        Val::Obj(entries) if !entries.is_empty() => {
            let lines: Vec<_> = entries
                .iter()
                .map(|(key, value)| {
                    format!(
                        "{inner}{}: {}",
                        json_string(key),
                        pretty(value, &inner, unit, nl)
                    )
                })
                .collect();
            format!("{{{nl}{}{nl}{indent}}}", lines.join(&format!(",{nl}")))
        }
        Val::Arr(items) if !items.is_empty() => {
            let lines: Vec<_> = items
                .iter()
                .map(|item| format!("{inner}{}", pretty(item, &inner, unit, nl)))
                .collect();
            format!("[{nl}{}{nl}{indent}]", lines.join(&format!(",{nl}")))
        }
        _ => value.inline(),
    }
}

/// `value` as JSON on one line, without spaces
pub fn compact(value: &Val) -> String {
    match value {
        Val::Arr(items) => format!(
            "[{}]",
            items.iter().map(compact).collect::<Vec<_>>().join(",")
        ),
        Val::Obj(entries) => format!(
            "{{{}}}",
            entries
                .iter()
                .map(|(key, value)| format!("{}:{}", json_string(key), compact(value)))
                .collect::<Vec<_>>()
                .join(",")
        ),
        _ => value.inline(),
    }
}

/* Editing inline collections: JSON's, and YAML's flow style */

/// Where each entry or item of a collection starts (its key, for an entry)
/// and where its value ends
pub fn members(node: &Node) -> Vec<(usize, usize)> {
    match &node.kind {
        Kind::Map { entries, .. } => entries
            .iter()
            .map(|entry| (entry.key_start, entry.value.end))
            .collect(),
        Kind::Seq { items, .. } => items.iter().map(|item| (item.start, item.end)).collect(),
        Kind::Scalar(_) => Vec::new(),
    }
}

/// Whether nothing but a comma, whitespace and a comment follows `end` on
/// its line
fn ends_its_line(text: &str, end: usize) -> bool {
    let rest = text[end..line_end(text, end)].trim_start();
    let rest = rest.strip_prefix(',').unwrap_or(rest).trim_start();
    rest.is_empty() || rest.starts_with("//") || rest.starts_with('#')
}

/// The first comma at or after `from`, past whitespace and comments
fn comma_after(text: &str, from: usize) -> Option<usize> {
    let mut pos = from;
    loop {
        let rest = &text[pos..];
        let trimmed = rest.trim_start();
        pos += rest.len() - trimmed.len();
        if trimmed.starts_with(',') {
            return Some(pos);
        } else if trimmed.starts_with("//") || trimmed.starts_with('#') {
            pos = line_end(text, pos);
        } else if trimmed.starts_with("/*") {
            pos += trimmed.find("*/")? + 2;
        } else {
            return None;
        }
    }
}

/// Removes member `index` of a `{}` or `[]` collection, with the comma that
/// went with it. A member on lines of its own takes those lines with it.
pub fn remove_member(text: &str, node: &Node, index: usize) -> Vec<Splice> {
    let members = members(node);
    let (start, end) = members[index];
    let last = index + 1 == members.len();
    if first_on_line(text, start) && ends_its_line(text, end) {
        let (from, to) = whole_lines(text, start, end);
        if last && index > 0 {
            // The comma before it goes; it is on an earlier line
            match comma_after(text, members[index - 1].1) {
                Some(comma) if comma < from => {
                    return vec![Splice::new(comma, comma + 1, ""), Splice::new(from, to, "")];
                }
                _ => {}
            }
        } else {
            return vec![Splice::new(from, to, "")];
        }
    }
    if !last {
        vec![Splice::new(start, members[index + 1].0, "")]
    } else if index > 0 {
        vec![Splice::new(members[index - 1].1, end, "")]
    } else {
        vec![Splice::new(start, end, "")]
    }
}

/// Adds a member after the last one of a non-empty `{}` or `[]` collection:
/// on a line of its own when the members are, otherwise inline after the
/// separator the members use. `write` makes the member's text for the
/// indentation it starts at.
pub fn append_member(ctx: &Ctx, node: &Node, write: &dyn Fn(&str) -> String) -> Vec<Splice> {
    let text = ctx.text;
    let members = members(node);
    let (start, end) = *members.last().expect("a collection with members");
    if first_on_line(text, start) {
        let indent = indentation(text, start);
        let line = format!("{}{indent}{}", ctx.nl, write(indent));
        let after = line_end(text, end);
        if after == end || !ends_its_line(text, end) {
            vec![Splice::new(end, end, format!(",{line}"))]
        } else {
            // A comment after the last member stays on its line
            vec![Splice::new(end, end, ","), Splice::new(after, after, line)]
        }
    } else {
        let separator = match members.as_slice() {
            [.., (_, before), (next, _)] if text[*before..*next].trim() == "," => {
                text[*before..*next].to_string()
            }
            _ if text[node.start + 1..].starts_with(' ') => ", ".into(),
            _ => ",".into(),
        };
        let indent = indentation(text, start);
        vec![Splice::new(
            end,
            end,
            format!("{separator}{}", write(indent)),
        )]
    }
}

/// Fills an empty `{}` or `[]` (`open` and `close` its brackets): over lines
/// when the file has them, otherwise inline
pub fn fill_empty(
    ctx: &Ctx,
    node: &Node,
    open: char,
    close: char,
    write: &dyn Fn(&str) -> String,
) -> Splice {
    let text = ctx.text;
    if text.contains('\n') {
        let indent = indentation(text, node.start);
        let inner = format!("{indent}{}", ctx.unit);
        Splice::new(
            node.start,
            node.end,
            format!(
                "{open}{nl}{inner}{}{nl}{indent}{close}",
                write(&inner),
                nl = ctx.nl
            ),
        )
    } else {
        Splice::new(node.start, node.end, format!("{open}{}{close}", write("")))
    }
}

impl Json {
    fn value_text(&self, ctx: &Ctx, value: &Val, indent: &str) -> String {
        if ctx.text.contains('\n') {
            pretty(value, indent, &ctx.unit, ctx.nl)
        } else {
            compact(value)
        }
    }
}

impl Syntax for Json {
    fn parse(&self, text: &str) -> Result<Node, PatchError> {
        parse(text)
    }

    fn write_string(&self, _ctx: &Ctx, _node: &Node, new: &str) -> String {
        json_string(new)
    }

    fn replace(
        &self,
        ctx: &Ctx,
        node: &Node,
        _parent: Option<Parent>,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError> {
        let indent = indentation(ctx.text, node.start);
        Ok(vec![Splice::new(
            node.start,
            node.end,
            self.value_text(ctx, value, indent),
        )])
    }

    fn insert(
        &self,
        ctx: &Ctx,
        parent: &Node,
        at: &Segment,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError> {
        let text = ctx.text;
        let write = |indent: &str| -> String {
            let value = self.value_text(ctx, value, indent);
            match &parent.kind {
                Kind::Map { entries, .. } => {
                    // The colon as the file writes it
                    let colon = entries
                        .first()
                        .map(|entry| &text[entry.key_end..entry.value.start])
                        .filter(|colon| colon.trim() == ":" && !colon.contains('\n'))
                        .unwrap_or(if text.contains('\n') { ": " } else { ":" });
                    format!("{}{colon}{value}", json_string(&at.key()))
                }
                _ => value,
            }
        };
        let (open, close) = match parent.kind {
            Kind::Map { .. } => ('{', '}'),
            _ => ('[', ']'),
        };
        Ok(if members(parent).is_empty() {
            vec![fill_empty(ctx, parent, open, close, &write)]
        } else {
            append_member(ctx, parent, &write)
        })
    }

    fn remove(&self, ctx: &Ctx, parent: &Node, index: usize) -> Result<Vec<Splice>, PatchError> {
        Ok(remove_member(ctx.text, parent, index))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fails, run};
    use super::super::ConfigFormat::Json;
    use super::super::{PARSE_FAILED, PATH_BLOCKED};

    const SETTINGS: &str = r#"{
    // Where the game connects
    "server": {
        "host": "api.example.com",
        "port": 7777 // the default
    },
    "name": "Zażółć gęślą jaźń",
    "volume": 0.8,
    "mods": ["core", "maps"],
    "fullscreen": true,
    "notes": null
}
"#;

    #[test]
    fn sets_a_value_in_place_and_keeps_comments() {
        let (updated, count) = run(
            Json,
            SETTINGS,
            r#"{"set": [{"path": ["server", "port"], "value": 7778}, {"path": ["volume"], "value": 0.80}]}"#,
        );
        assert_eq!(count, 1);
        assert_eq!(updated, SETTINGS.replace("7777", "7778"));
    }

    #[test]
    fn adds_missing_keys_with_their_parents() {
        let (updated, count) = run(
            Json,
            SETTINGS,
            r#"{"set": [
                {"path": ["server", "region"], "value": "eu"},
                {"path": ["graphics", "shadows", "quality"], "value": "high"},
                {"path": ["mods", 2], "value": "extra"}
            ]}"#,
        );
        assert_eq!(count, 3);
        assert_eq!(
            updated,
            SETTINGS
                .replace(
                    "\"port\": 7777 // the default\n",
                    "\"port\": 7777, // the default\n        \"region\": \"eu\"\n"
                )
                .replace(
                    "\"notes\": null\n",
                    "\"notes\": null,\n    \"graphics\": {\n        \"shadows\": {\n            \"quality\": \"high\"\n        }\n    }\n"
                )
                .replace("\"maps\"]", "\"maps\", \"extra\"]")
        );
    }

    #[test]
    fn fills_an_empty_value() {
        let (updated, _) = run(
            Json,
            SETTINGS,
            r#"{"set": [{"path": ["notes", "first"], "value": "hello"}]}"#,
        );
        assert!(updated.contains("\"notes\": {\n        \"first\": \"hello\"\n    }\n"));
    }

    #[test]
    fn removes_entries_and_their_commas() {
        let (updated, count) = run(
            Json,
            SETTINGS,
            r#"{"remove": [["notes"], ["server", "host"], ["mods", 1], ["missing"]]}"#,
        );
        assert_eq!(count, 3);
        assert_eq!(
            updated,
            SETTINGS
                .replace("        \"host\": \"api.example.com\",\n", "")
                .replace(
                    "\"fullscreen\": true,\n    \"notes\": null\n",
                    "\"fullscreen\": true\n"
                )
                .replace("[\"core\", \"maps\"]", "[\"core\"]")
        );
    }

    #[test]
    fn replaces_strings_but_not_keys() {
        let (updated, count) = run(
            Json,
            r#"{"api.example.com": "https://api.example.com/v1", "list": ["api.example.com"]}"#,
            r#"{"replacements": [{"from": "api.example.com", "to": "cs.example.org"}]}"#,
        );
        assert_eq!(count, 2);
        assert_eq!(
            updated,
            r#"{"api.example.com": "https://cs.example.org/v1", "list": ["cs.example.org"]}"#
        );
    }

    #[test]
    fn edits_compact_files_compactly() {
        let (updated, _) = run(
            Json,
            r#"{"a":1,"b":{"c":2}}"#,
            r#"{"set": [{"path": ["d"], "value": {"e": [1, 2]}}], "remove": [["a"]]}"#,
        );
        assert_eq!(updated, r#"{"b":{"c":2},"d":{"e":[1,2]}}"#);
        let (updated, _) = run(Json, "{}", r#"{"set": [{"path": ["a"], "value": "b"}]}"#);
        assert_eq!(updated, r#"{"a":"b"}"#);
    }

    #[test]
    fn keeps_crlf_line_ends() {
        let text = "{\r\n  \"a\": 1\r\n}\r\n";
        let (updated, _) = run(Json, text, r#"{"set": [{"path": ["b"], "value": true}]}"#);
        assert_eq!(updated, "{\r\n  \"a\": 1,\r\n  \"b\": true\r\n}\r\n");
    }

    #[test]
    fn refuses_a_path_through_a_value_and_a_broken_file() {
        assert_eq!(
            fails(
                Json,
                SETTINGS,
                r#"{"set": [{"path": ["volume", "x"], "value": 1}]}"#
            )
            .key,
            PATH_BLOCKED
        );
        assert_eq!(
            fails(
                Json,
                SETTINGS,
                r#"{"set": [{"path": ["mods", 5], "value": 1}]}"#
            )
            .key,
            PATH_BLOCKED
        );
        let error = fails(Json, "{\n  \"a\": 1,\n}", r#"{"remove": [["a"]]}"#);
        assert_eq!(error.key, PARSE_FAILED);
        assert_eq!(error.params["line"], "3");
    }
}
