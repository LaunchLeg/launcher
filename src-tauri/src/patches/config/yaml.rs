//! YAML 1.2, one document per file. Anchors, aliases, tags and merge keys
//! (`<<`) are refused: an edit to a value shared through them can't be made
//! in one place.
//!
//! Positions come from saphyr's parser, which counts characters, so they are
//! turned into byte offsets first. Its end positions are not all exact: a
//! quoted value's runs on to the end of the line and a block value's (`|`,
//! `>`) into the next line, so those ends are found again here.

use std::sync::LazyLock;

use regex::Regex;
use saphyr_parser::{Event, Parser, ScalarStyle};

use super::json::{append_member, members, remove_member};
use super::tree::{
    first_on_line, json_string, line_end, line_start, past_newline, whole_lines, Entry, Kind, Node,
    Parent, Segment, Splice, Val,
};
use super::{Ctx, PatchError, Syntax, PARSE_FAILED, UNSUPPORTED_YAML};

pub struct Yaml;

pub fn parse(text: &str) -> Result<Node, PatchError> {
    let offsets = Offsets::new(text);
    let mut events = Vec::new();
    for item in Parser::new_from_str(text) {
        let (event, span) = item.map_err(|error| {
            PatchError::at_line(PARSE_FAILED, text, offsets.byte(error.marker().index()))
        })?;
        events.push((
            event,
            offsets.byte(span.start.index()),
            offsets.byte(span.end.index()),
        ));
    }
    let mut builder = Builder {
        text,
        events,
        next: 0,
    };
    builder.document()
}

/// Character positions to byte offsets
struct Offsets {
    starts: Option<Vec<usize>>,
    len: usize,
}

impl Offsets {
    fn new(text: &str) -> Self {
        let starts = (!text.is_ascii()).then(|| {
            text.char_indices()
                .map(|(at, _)| at)
                .chain([text.len()])
                .collect()
        });
        Offsets {
            starts,
            len: text.len(),
        }
    }

    fn byte(&self, chars: usize) -> usize {
        match &self.starts {
            None => chars.min(self.len),
            Some(starts) => starts[chars.min(starts.len() - 1)],
        }
    }
}

struct Builder<'a> {
    text: &'a str,
    events: Vec<(Event<'a>, usize, usize)>,
    next: usize,
}

impl<'a> Builder<'a> {
    fn unsupported(&self, pos: usize) -> PatchError {
        PatchError::at_line(UNSUPPORTED_YAML, self.text, pos)
    }

    fn take(&mut self) -> Result<(Event<'a>, usize, usize), PatchError> {
        let item = self
            .events
            .get(self.next)
            .cloned()
            .ok_or_else(|| PatchError::at_line(PARSE_FAILED, self.text, self.text.len()))?;
        self.next += 1;
        Ok(item)
    }

    fn peek(&self) -> Option<&Event<'a>> {
        self.events.get(self.next).map(|(event, ..)| event)
    }

    fn document(&mut self) -> Result<Node, PatchError> {
        self.take()?; // StreamStart
        let (event, start, _) = self.take()?;
        match event {
            Event::StreamEnd => {
                // Nothing but comments: an empty mapping to add keys to
                return Ok(Node {
                    start: self.text.len(),
                    end: self.text.len(),
                    kind: Kind::Map {
                        entries: Vec::new(),
                        flow: false,
                    },
                });
            }
            Event::DocumentStart(_) => {}
            _ => return Err(PatchError::at_line(PARSE_FAILED, self.text, start)),
        }
        let root = self.node(0, None)?;
        self.take()?; // DocumentEnd
        match self.take()? {
            (Event::StreamEnd, ..) => Ok(root),
            (_, start, _) => Err(self.unsupported(start)),
        }
    }

    /// The next value. `owner` is the column of what it belongs to: its key,
    /// or the `-` of its list item; a block value (`|`, `>`) is the lines
    /// indented deeper than that.
    fn node(&mut self, depth: usize, owner: Option<usize>) -> Result<Node, PatchError> {
        let (event, start, end) = self.take()?;
        if depth > 256 {
            return Err(self.unsupported(start));
        }
        match event {
            Event::Scalar(value, style, anchor, tag) => {
                if anchor != 0 || tag.is_some() {
                    return Err(self.unsupported(start));
                }
                let (start, end, value) = match style {
                    // An empty value is placed on the `:` or `-` before it
                    ScalarStyle::Plain if value.is_empty() && start == end => {
                        let at = if self.text[start..].starts_with([':', '-']) {
                            start + 1
                        } else {
                            start
                        };
                        (at, at, Val::Null)
                    }
                    ScalarStyle::Plain => (start, end, resolve(&value)),
                    ScalarStyle::SingleQuoted | ScalarStyle::DoubleQuoted => {
                        (start, self.quoted_end(start)?, Val::Str(value.into_owned()))
                    }
                    _ => (
                        start,
                        self.block_end(start, owner),
                        Val::Str(value.into_owned()),
                    ),
                };
                Ok(Node {
                    start,
                    end,
                    kind: Kind::Scalar(value),
                })
            }
            Event::SequenceStart(anchor, tag) => {
                if anchor != 0 || tag.is_some() {
                    return Err(self.unsupported(start));
                }
                let flow = self.text[start..].starts_with('[');
                // A block list starts at its first `-`, which the parser
                // puts after it when the list is at its key's own column
                let start = match dash_before(self.text, start) {
                    Some(dash) if !flow && !self.text[start..].starts_with('-') => dash,
                    _ => start,
                };
                let mut items = Vec::new();
                while !matches!(self.peek(), Some(Event::SequenceEnd)) {
                    items.push(self.node(depth + 1, Some(column(self.text, start)))?);
                }
                let (_, _, close) = self.take()?;
                let end = if flow {
                    close
                } else {
                    items.last().map_or(start, |item| item.end)
                };
                Ok(Node {
                    start,
                    end,
                    kind: Kind::Seq { items, flow },
                })
            }
            Event::MappingStart(anchor, tag) => {
                if anchor != 0 || tag.is_some() {
                    return Err(self.unsupported(start));
                }
                let flow = self.text[start..].starts_with('{');
                let mut entries = Vec::new();
                while !matches!(self.peek(), Some(Event::MappingEnd)) {
                    let key = self.node(depth + 1, owner)?;
                    let Kind::Scalar(name) = &key.kind else {
                        return Err(self.unsupported(key.start));
                    };
                    let name = match name {
                        Val::Str(text) | Val::Num(text) => text.clone(),
                        Val::Bool(on) => on.to_string(),
                        Val::Null => self.text[key.start..key.end].to_string(),
                        _ => return Err(self.unsupported(key.start)),
                    };
                    if name == "<<" && !self.text[key.start..].starts_with(['"', '\'']) {
                        return Err(self.unsupported(key.start));
                    }
                    let value = self.node(depth + 1, Some(column(self.text, key.start)))?;
                    entries.push(Entry {
                        key: name,
                        key_start: key.start,
                        key_end: key.end,
                        value,
                    });
                }
                let (_, _, close) = self.take()?;
                let end = if flow {
                    close
                } else {
                    entries.last().map_or(start, |entry| entry.value.end)
                };
                Ok(Node {
                    start,
                    end,
                    kind: Kind::Map { entries, flow },
                })
            }
            _ => Err(self.unsupported(start)),
        }
    }

    /// Just past the quote that closes the quoted value at `start`
    fn quoted_end(&self, start: usize) -> Result<usize, PatchError> {
        let bytes = self.text.as_bytes();
        let quote = bytes[start];
        let mut pos = start + 1;
        while pos < bytes.len() {
            match bytes[pos] {
                b'\\' if quote == b'"' => pos += 2,
                b'\'' if quote == b'\'' && bytes.get(pos + 1) == Some(&b'\'') => pos += 2,
                b if b == quote => return Ok(pos + 1),
                _ => pos += 1,
            }
        }
        Err(PatchError::at_line(PARSE_FAILED, self.text, start))
    }

    /// The end of the last line of the block value whose `|` or `>` is at
    /// `start`: its lines are indented deeper than `owner`, the column of its
    /// key or list item (any line, at the top of the file)
    fn block_end(&self, start: usize, owner: Option<usize>) -> usize {
        let text = self.text;
        let mut end = line_end(text, start);
        let mut pos = past_newline(text, end);
        while pos < text.len() {
            let to = line_end(text, pos);
            let line = &text[pos..to];
            if !line.trim().is_empty() {
                if owner.is_some_and(|owner| indent_width(text, pos) <= owner) {
                    break;
                }
                end = to;
            }
            let next = past_newline(text, to);
            if next == pos {
                break;
            }
            pos = next;
        }
        end
    }
}

/// How many spaces the line holding `pos` is indented by
fn indent_width(text: &str, pos: usize) -> usize {
    let start = line_start(text, pos);
    text[start..].len() - text[start..].trim_start_matches(' ').len()
}

/// The column `pos` is at, in characters
fn column(text: &str, pos: usize) -> usize {
    text[line_start(text, pos)..pos].chars().count()
}

static INT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+)$").unwrap());
static FLOAT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^([-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?|[-+]?\.(inf|Inf|INF)|\.(nan|NaN|NAN))$",
    )
    .unwrap()
});
static PLAIN_KEY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_-]*$").unwrap());

/// What a plain (unquoted) value means, by YAML 1.2's core schema
pub fn resolve(raw: &str) -> Val {
    match raw {
        "" | "~" | "null" | "Null" | "NULL" => Val::Null,
        "true" | "True" | "TRUE" => Val::Bool(true),
        "false" | "False" | "FALSE" => Val::Bool(false),
        _ if INT.is_match(raw) || FLOAT.is_match(raw) => Val::Num(raw.into()),
        _ => Val::Str(raw.into()),
    }
}

/// Words older YAML (1.1) reads as booleans, which many programs still do
fn old_boolean(text: &str) -> bool {
    matches!(
        text.to_ascii_lowercase().as_str(),
        "y" | "n" | "yes" | "no" | "on" | "off"
    )
}

/// Whether `text` can be written without quotes and still read back as
/// the same string, inside `{}` and `[]` too
pub fn plain_ok(text: &str) -> bool {
    let Some(first) = text.chars().next() else {
        return false;
    };
    text == text.trim()
        && matches!(resolve(text), Val::Str(_))
        && !old_boolean(text)
        && !"-?:,[]{}#&*!|>'\"%@`".contains(first)
        && !text.contains(": ")
        && !text.contains(" #")
        && !text.ends_with(':')
        && !text.contains([',', '[', ']', '{', '}'])
        && !text.chars().any(char::is_control)
}

fn key_text(key: &str) -> String {
    if PLAIN_KEY.is_match(key) && matches!(resolve(key), Val::Str(_)) && !old_boolean(key) {
        key.into()
    } else {
        json_string(key)
    }
}

/// A value on one line: a scalar, or a collection in flow style
fn inline(value: &Val) -> String {
    match value {
        Val::Str(text) if plain_ok(text) => text.clone(),
        Val::Arr(items) => format!(
            "[{}]",
            items.iter().map(inline).collect::<Vec<_>>().join(", ")
        ),
        Val::Obj(entries) => format!(
            "{{{}}}",
            entries
                .iter()
                .map(|(key, value)| format!("{}: {}", key_text(key), inline(value)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        _ => value.inline(),
    }
}

/// An object's entries in block style, one per line, each line starting
/// with `indent`
fn block(entries: &[(String, Val)], indent: &str, unit: &str, nl: &str) -> String {
    entries
        .iter()
        .map(|(key, value)| match value {
            Val::Obj(inner) if !inner.is_empty() => format!(
                "{indent}{}:{nl}{}",
                key_text(key),
                block(inner, &format!("{indent}{unit}"), unit, nl)
            ),
            _ => format!("{indent}{}: {}", key_text(key), inline(value)),
        })
        .collect::<Vec<_>>()
        .join(nl)
}

impl Yaml {
    fn unit<'c>(&self, ctx: &'c Ctx) -> &'c str {
        if ctx.unit.contains('\t') {
            "  "
        } else {
            &ctx.unit
        }
    }

    /// An object in block style for a list item, its first line going right
    /// after the `- ` that starts at column `dash`
    fn item_block(&self, ctx: &Ctx, entries: &[(String, Val)], dash: usize) -> String {
        let indent = " ".repeat(dash + 2);
        block(entries, &indent, self.unit(ctx), ctx.nl)[indent.len()..].to_string()
    }
}

/// Where the `-` of a block list item at `start` is
fn dash_before(text: &str, start: usize) -> Option<usize> {
    let before = text[..start].trim_end_matches(' ');
    before.ends_with('-').then(|| before.len() - 1)
}

impl Syntax for Yaml {
    fn parse(&self, text: &str) -> Result<Node, PatchError> {
        parse(text)
    }

    fn write_string(&self, ctx: &Ctx, node: &Node, new: &str) -> String {
        let text = ctx.text;
        match text.as_bytes().get(node.start) {
            Some(b'\'') if !new.chars().any(char::is_control) => {
                format!("'{}'", new.replace('\'', "''"))
            }
            Some(b'"' | b'|' | b'>') => json_string(new),
            _ if node.start < node.end && plain_ok(new) => new.into(),
            _ => json_string(new),
        }
    }

    fn replace(
        &self,
        ctx: &Ctx,
        node: &Node,
        parent: Option<Parent>,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError> {
        let text = ctx.text;
        let unit = self.unit(ctx);
        let in_flow = parent.is_some_and(|parent| parent.node.is_flow());
        let block_value = value.is_block() && !in_flow;

        // A string in place of a written value keeps the way it was quoted
        if let (Val::Str(new), Kind::Scalar(_), true) = (value, &node.kind, node.start < node.end) {
            return Ok(vec![Splice::new(
                node.start,
                node.end,
                self.write_string(ctx, node, new),
            )]);
        }

        let Some(parent) = parent else {
            // The whole document
            let new = match value {
                Val::Obj(entries) if block_value => block(entries, "", unit, ctx.nl),
                _ => inline(value),
            };
            return Ok(vec![Splice::new(node.start, node.end, new)]);
        };

        match &parent.node.kind {
            Kind::Map {
                entries,
                flow: false,
            } => {
                let entry = &entries[parent.index];
                let colon = entry.key_end
                    + text[entry.key_end..].find(':').ok_or_else(|| {
                        PatchError::at_line(UNSUPPORTED_YAML, text, entry.key_end)
                    })?;
                let block_node = !node.is_flow() && !matches!(node.kind, Kind::Scalar(_));
                if let (true, Val::Obj(new)) = (block_value, value) {
                    let indent = match node.kind {
                        Kind::Map { flow: false, .. } => " ".repeat(column(text, node.start)),
                        _ => format!("{}{unit}", " ".repeat(column(text, entry.key_start))),
                    };
                    // A comment after the colon stays on its line
                    let (from, to) = if node.start == node.end {
                        (line_end(text, colon), line_end(text, colon))
                    } else if line_start(text, node.start) > colon {
                        (line_end(text, colon), node.end)
                    } else {
                        (colon + 1, node.end)
                    };
                    Ok(vec![Splice::new(
                        from,
                        to,
                        format!("{}{}", ctx.nl, block(new, &indent, unit, ctx.nl)),
                    )])
                } else if block_node || node.start == node.end {
                    Ok(vec![Splice::new(
                        colon + 1,
                        node.end,
                        format!(" {}", inline(value)),
                    )])
                } else {
                    Ok(vec![Splice::new(node.start, node.end, inline(value))])
                }
            }
            Kind::Seq { flow: false, .. } => {
                let new = match value {
                    Val::Obj(entries) if block_value => {
                        let dash = dash_before(text, node.start).ok_or_else(|| {
                            PatchError::at_line(UNSUPPORTED_YAML, text, node.start)
                        })?;
                        self.item_block(ctx, entries, column(text, dash))
                    }
                    _ => inline(value),
                };
                if node.start == node.end {
                    Ok(vec![Splice::new(node.start, node.end, format!(" {new}"))])
                } else {
                    Ok(vec![Splice::new(node.start, node.end, new)])
                }
            }
            _ => Ok(vec![Splice::new(node.start, node.end, inline(value))]),
        }
    }

    fn insert(
        &self,
        ctx: &Ctx,
        parent: &Node,
        at: &Segment,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError> {
        let text = ctx.text;
        let unit = self.unit(ctx);
        let key = key_text(&at.key());
        match &parent.kind {
            Kind::Map { flow: true, .. } | Kind::Seq { flow: true, .. } => {
                let member = match parent.kind {
                    Kind::Map { .. } => format!("{key}: {}", inline(value)),
                    _ => inline(value),
                };
                if members(parent).is_empty() {
                    let (open, close) = (
                        &text[parent.start..parent.start + 1],
                        &text[parent.end - 1..parent.end],
                    );
                    Ok(vec![Splice::new(
                        parent.start,
                        parent.end,
                        format!("{open}{member}{close}"),
                    )])
                } else {
                    Ok(append_member(ctx, parent, &|_| member.clone()))
                }
            }
            Kind::Map { entries, .. } => {
                let (pos, indent, before) = match (entries.first(), entries.last()) {
                    (Some(first), Some(last)) => (
                        line_end(text, last.value.end),
                        " ".repeat(column(text, first.key_start)),
                        ctx.nl,
                    ),
                    // An empty file
                    _ => (
                        text.len(),
                        String::new(),
                        if text.is_empty() || text.ends_with('\n') {
                            ""
                        } else {
                            ctx.nl
                        },
                    ),
                };
                let line = match value {
                    Val::Obj(inner) if !inner.is_empty() => format!(
                        "{indent}{key}:{}{}",
                        ctx.nl,
                        block(inner, &format!("{indent}{unit}"), unit, ctx.nl)
                    ),
                    _ => format!("{indent}{key}: {}", inline(value)),
                };
                let after = if entries.is_empty() { ctx.nl } else { "" };
                Ok(vec![Splice::new(
                    pos,
                    pos,
                    format!("{before}{line}{after}"),
                )])
            }
            Kind::Seq { items, .. } => {
                let last = items.last().expect("a block list has items");
                let dash = column(text, parent.start);
                let item = match value {
                    Val::Obj(entries) if !entries.is_empty() => self.item_block(ctx, entries, dash),
                    _ => inline(value),
                };
                let pos = line_end(text, last.end);
                Ok(vec![Splice::new(
                    pos,
                    pos,
                    format!("{}{}- {item}", ctx.nl, " ".repeat(dash)),
                )])
            }
            Kind::Scalar(_) => Err(PatchError::at_line(UNSUPPORTED_YAML, text, parent.start)),
        }
    }

    fn remove(&self, ctx: &Ctx, parent: &Node, index: usize) -> Result<Vec<Splice>, PatchError> {
        let text = ctx.text;
        match &parent.kind {
            Kind::Map { flow: true, .. } | Kind::Seq { flow: true, .. } => {
                Ok(remove_member(text, parent, index))
            }
            Kind::Map { entries, .. } => {
                let entry = &entries[index];
                Ok(vec![if entries.len() == 1 {
                    Splice::new(entry.key_start, entry.value.end, "{}")
                } else if first_on_line(text, entry.key_start) {
                    let (from, to) = whole_lines(text, entry.key_start, entry.value.end);
                    Splice::new(from, to, "")
                } else {
                    // The first entry of a list item, after its `- `
                    Splice::new(entry.key_start, entries[index + 1].key_start, "")
                }])
            }
            Kind::Seq { items, .. } => {
                let item = &items[index];
                let dash = dash_before(text, item.start)
                    .ok_or_else(|| PatchError::at_line(UNSUPPORTED_YAML, text, item.start))?;
                Ok(vec![if items.len() == 1 {
                    Splice::new(dash, item.end, "[]")
                } else if first_on_line(text, dash) {
                    let (from, to) = whole_lines(text, dash, item.end);
                    Splice::new(from, to, "")
                } else {
                    let next = items
                        .get(index + 1)
                        .and_then(|next| dash_before(text, next.start))
                        .ok_or_else(|| PatchError::at_line(UNSUPPORTED_YAML, text, item.start))?;
                    Splice::new(dash, next, "")
                }])
            }
            Kind::Scalar(_) => Err(PatchError::at_line(UNSUPPORTED_YAML, text, parent.start)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fails, run};
    use super::super::ConfigFormat::Yaml;
    use super::super::{PATH_BLOCKED, UNSUPPORTED_YAML};

    const CONFIG: &str = r#"# Server settings
server:
  name: "Zażółć server" # shown in the browser
  port: 7777
  motd: |
    Welcome!
    Have fun.

  tags: [pvp, 'eu']
  admins:
    - alice
    - name: bob
      role: owner
  password:
flow: {x: 1, y: "two"}
enabled: yes
version: 1.0
"#;

    #[test]
    fn sets_values_in_place_and_keeps_comments_and_quotes() {
        let (updated, count) = run(
            Yaml,
            CONFIG,
            r#"{"set": [
                {"path": ["server", "port"], "value": 7778},
                {"path": ["server", "name"], "value": "Gęś server"},
                {"path": ["server", "tags", 1], "value": "na"},
                {"path": ["flow", "y"], "value": "three"},
                {"path": ["version"], "value": 1.0}
            ]}"#,
        );
        assert_eq!(count, 4);
        assert_eq!(
            updated,
            CONFIG
                .replace("7777", "7778")
                .replace("\"Zażółć server\"", "\"Gęś server\"")
                .replace("'eu'", "'na'")
                .replace("\"two\"", "\"three\"")
        );
    }

    #[test]
    fn adds_keys_items_and_whole_objects() {
        let (updated, count) = run(
            Yaml,
            CONFIG,
            r#"{"set": [
                {"path": ["server", "limits", "players"], "value": 32},
                {"path": ["server", "password", "hash"], "value": "abc"},
                {"path": ["server", "admins", 2], "value": {"name": "carol", "role": "mod"}},
                {"path": ["server", "tags", 2], "value": "asia"},
                {"path": ["flow", "z"], "value": true},
                {"path": ["logging"], "value": {"level": "info", "files": ["a.log", "b.log"], "rotate": {"days": 7}}}
            ]}"#,
        );
        assert_eq!(count, 6);
        assert_eq!(
            updated,
            CONFIG
                .replace(
                    "      role: owner\n  password:\n",
                    "      role: owner\n    - name: carol\n      role: mod\n  password:\n    hash: abc\n  limits:\n    players: 32\n"
                )
                .replace("[pvp, 'eu']", "[pvp, 'eu', asia]")
                .replace("y: \"two\"}", "y: \"two\", z: true}")
                .replace(
                    "version: 1.0\n",
                    "version: 1.0\nlogging:\n  level: info\n  files: [a.log, b.log]\n  rotate:\n    days: 7\n"
                )
        );
    }

    #[test]
    fn ends_a_block_value_in_a_list_item_at_the_next_key() {
        const ITEMS: &str = "users:\n  - name: |\n      Bob\n    role: owner\n";
        let (updated, _) = run(
            Yaml,
            ITEMS,
            r#"{"set": [{"path": ["users", 0, "name"], "value": "Alice"}]}"#,
        );
        assert_eq!(updated, "users:\n  - name: \"Alice\"\n    role: owner\n");
    }

    #[test]
    fn edits_common_shapes() {
        // A list at its key's own column
        const INDENTLESS: &str = "key:\n- a\n- b\nother: 1\n";
        let (updated, _) = run(
            Yaml,
            INDENTLESS,
            r#"{"set": [{"path": ["key", 2], "value": "c"}]}"#,
        );
        assert_eq!(updated, "key:\n- a\n- b\n- c\nother: 1\n");
        let (updated, _) = run(Yaml, INDENTLESS, r#"{"remove": [["key", 1]]}"#);
        assert_eq!(updated, "key:\n- a\nother: 1\n");

        // An explicit document start
        let (updated, _) = run(
            Yaml,
            "---\na: 1\n",
            r#"{"set": [{"path": ["b"], "value": 2}], "remove": [["a"]]}"#,
        );
        assert_eq!(updated, "---\nb: 2\n");

        // A key whose value is a nested mapping goes with all of it
        let (updated, _) = run(
            Yaml,
            "a:\n  b:\n    c: 1\n  d: 2\ne: 3\n",
            r#"{"remove": [["a", "b"]]}"#,
        );
        assert_eq!(updated, "a:\n  d: 2\ne: 3\n");

        // An empty value with a comment keeps the comment on its line
        let (updated, _) = run(
            Yaml,
            "key: # filled in later\nnext: 1\n",
            r#"{"set": [{"path": ["key", "child"], "value": 1}]}"#,
        );
        assert_eq!(updated, "key: # filled in later\n  child: 1\nnext: 1\n");
        let (updated, _) = run(
            Yaml,
            "key: # filled in later\nnext: 1\n",
            r#"{"set": [{"path": ["key"], "value": 5}]}"#,
        );
        assert_eq!(updated, "key: 5 # filled in later\nnext: 1\n");
    }

    #[test]
    fn swaps_list_items_and_whole_collections() {
        const LIST: &str = "list:\n  - a: 1\n    b: 2\n  - plain\nonly:\n  key: 1\n";
        let (updated, _) = run(
            Yaml,
            LIST,
            r#"{"set": [{"path": ["list", 0], "value": "x"}, {"path": ["list", 1], "value": {"c": 3}}]}"#,
        );
        assert_eq!(updated, "list:\n  - x\n  - c: 3\nonly:\n  key: 1\n");
        let (updated, _) = run(Yaml, LIST, r#"{"remove": [["only", "key"]]}"#);
        assert_eq!(
            updated,
            "list:\n  - a: 1\n    b: 2\n  - plain\nonly:\n  {}\n"
        );
        let (updated, _) = run(Yaml, LIST, r#"{"set": [{"path": ["only"], "value": 5}]}"#);
        assert_eq!(updated, "list:\n  - a: 1\n    b: 2\n  - plain\nonly: 5\n");
    }

    #[test]
    fn quotes_strings_that_would_read_as_something_else() {
        let (updated, _) = run(
            Yaml,
            CONFIG,
            r#"{"set": [
                {"path": ["enabled"], "value": true},
                {"path": ["version"], "value": "1.0"},
                {"path": ["new"], "value": "a: b"},
                {"path": ["empty"], "value": ""},
                {"path": ["Off"], "value": null},
                {"path": ["flag"], "value": "on"}
            ]}"#,
        );
        assert!(updated.ends_with(
            "enabled: true\nversion: \"1.0\"\nnew: \"a: b\"\nempty: \"\"\n\"Off\": null\nflag: \"on\"\n"
        ));
    }

    #[test]
    fn removes_entries_items_and_block_values() {
        let (updated, count) = run(
            Yaml,
            CONFIG,
            r#"{"remove": [
                ["server", "motd"],
                ["server", "admins", 1, "name"],
                ["flow", "x"],
                ["server", "tags", 1],
                ["server", "nothing"]
            ]}"#,
        );
        assert_eq!(count, 4);
        assert_eq!(
            updated,
            CONFIG
                .replace("  motd: |\n    Welcome!\n    Have fun.\n", "")
                .replace(
                    "    - name: bob\n      role: owner\n",
                    "    - role: owner\n"
                )
                .replace("{x: 1, y: \"two\"}", "{y: \"two\"}")
                .replace("[pvp, 'eu']", "[pvp]")
        );
    }

    #[test]
    fn replaces_strings_keeping_their_style() {
        let (updated, count) = run(
            Yaml,
            "url: https://api.example.com/v1 # main\nquoted: 'api.example.com'\nblock: |\n  host api.example.com\napi.example.com: 1\n",
            r#"{"replacements": [{"from": "api.example.com", "to": "cs.example.org"}]}"#,
        );
        assert_eq!(count, 3);
        assert_eq!(
            updated,
            "url: https://cs.example.org/v1 # main\nquoted: 'cs.example.org'\nblock: \"host cs.example.org\\n\"\napi.example.com: 1\n"
        );
    }

    #[test]
    fn edits_empty_and_crlf_files() {
        let (updated, _) = run(Yaml, "", r#"{"set": [{"path": ["a", "b"], "value": 1}]}"#);
        assert_eq!(updated, "a:\n  b: 1\n");
        let (updated, _) = run(
            Yaml,
            "# only a comment",
            r#"{"set": [{"path": ["a"], "value": 1}]}"#,
        );
        assert_eq!(updated, "# only a comment\na: 1\n");
        let (updated, _) = run(
            Yaml,
            "a:\r\n  b: 1\r\nc: 2\r\n",
            r#"{"set": [{"path": ["a", "d"], "value": {"e": 3}}], "remove": [["c"]]}"#,
        );
        assert_eq!(updated, "a:\r\n  b: 1\r\n  d:\r\n    e: 3\r\n");
    }

    #[test]
    fn refuses_what_it_cannot_edit_in_one_place() {
        for text in [
            "base: &b {a: 1}\nother: *b\n",
            "a: !secret x\n",
            "<<: {a: 1}\n",
            "a: 1\n---\nb: 2\n",
        ] {
            assert_eq!(
                fails(Yaml, text, r#"{"set": [{"path": ["a"], "value": 2}]}"#).key,
                UNSUPPORTED_YAML,
                "{text}"
            );
        }
        assert_eq!(
            fails(
                Yaml,
                CONFIG,
                r#"{"set": [{"path": ["server", "port", "x"], "value": 1}]}"#
            )
            .key,
            PATH_BLOCKED
        );
    }
}
