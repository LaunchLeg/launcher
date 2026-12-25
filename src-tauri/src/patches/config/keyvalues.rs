//! Valve's KeyValues text (`.vdf`, `.acf`): `"key" "value"` pairs and
//! `"key" { ... }` blocks, `//` comments, and `[$WIN32]`-style conditions,
//! which are kept as they are. Keys match without regard to case, as Valve's
//! own reader does; with a key written twice, the first counts. Values are
//! strings: numbers are written as text and `true`/`false` as `1`/`0`.

use super::tree::{
    first_on_line, indentation, line_end, line_start, whole_lines, Entry, Kind, Node, Parent,
    Segment, Splice, Val,
};
use super::{Ctx, PatchError, Syntax, PARSE_FAILED, UNSUPPORTED_VALUE};

const MAX_DEPTH: usize = 256;

pub struct KeyValues;

pub fn parse(text: &str) -> Result<Node, PatchError> {
    let mut reader = Reader { text, pos: 0 };
    let entries = reader.entries(0)?;
    Ok(Node {
        start: 0,
        end: text.len(),
        kind: Kind::Map {
            entries,
            flow: false,
        },
    })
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

    /// Past whitespace and comments
    fn skip(&mut self) {
        loop {
            match self.peek() {
                Some(b' ' | b'\t' | b'\n' | b'\r') => self.pos += 1,
                Some(b'/') if self.text[self.pos..].starts_with("//") => {
                    self.pos = line_end(self.text, self.pos);
                }
                _ => return,
            }
        }
    }

    /// Past a `[$CONDITION]`, when one comes next
    fn condition(&mut self) -> Result<(), PatchError> {
        self.skip();
        if self.peek() == Some(b'[') {
            match self.text[self.pos..].find(']') {
                Some(at) => self.pos += at + 1,
                None => return Err(self.error()),
            }
        }
        Ok(())
    }

    /// Entries up to the end of the block (`}`, left for the caller) or of
    /// the file
    fn entries(&mut self, depth: usize) -> Result<Vec<Entry>, PatchError> {
        if depth > MAX_DEPTH {
            return Err(self.error());
        }
        let mut entries = Vec::new();
        loop {
            self.skip();
            match self.peek() {
                None if depth == 0 => return Ok(entries),
                Some(b'}') if depth > 0 => return Ok(entries),
                None | Some(b'}' | b'{') => return Err(self.error()),
                _ => {}
            }
            let key_start = self.pos;
            let key = self.string()?;
            let key_end = self.pos;
            self.condition()?;
            self.skip();
            let start = self.pos;
            let value = match self.peek() {
                Some(b'{') => {
                    self.pos += 1;
                    let inner = self.entries(depth + 1)?;
                    if self.peek() != Some(b'}') {
                        return Err(self.error());
                    }
                    self.pos += 1;
                    Node {
                        start,
                        end: self.pos,
                        kind: Kind::Map {
                            entries: inner,
                            flow: false,
                        },
                    }
                }
                None | Some(b'}') => return Err(self.error()),
                _ => {
                    let text = self.string()?;
                    Node {
                        start,
                        end: self.pos,
                        kind: Kind::Scalar(Val::Str(text)),
                    }
                }
            };
            self.condition()?;
            entries.push(Entry {
                key,
                key_start,
                key_end,
                value,
            });
        }
    }

    /// A quoted string, or a word up to whitespace or a bracket
    fn string(&mut self) -> Result<String, PatchError> {
        let bytes = self.text.as_bytes();
        if self.peek() == Some(b'"') {
            self.pos += 1;
            let mut out = String::new();
            let mut from = self.pos;
            loop {
                match bytes.get(self.pos) {
                    Some(b'"') => {
                        out.push_str(&self.text[from..self.pos]);
                        self.pos += 1;
                        return Ok(out);
                    }
                    Some(b'\\') => {
                        out.push_str(&self.text[from..self.pos]);
                        match bytes.get(self.pos + 1) {
                            Some(b'\\') => out.push('\\'),
                            Some(b'"') => out.push('"'),
                            Some(b'n') => out.push('\n'),
                            Some(b't') => out.push('\t'),
                            // Anything else is kept as written
                            _ => {
                                self.pos += 1;
                                from = self.pos - 1;
                                continue;
                            }
                        }
                        self.pos += 2;
                        from = self.pos;
                    }
                    Some(_) => self.pos += 1,
                    None => return Err(self.error()),
                }
            }
        }
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b.is_ascii_whitespace() || matches!(b, b'{' | b'}' | b'"') {
                break;
            }
            self.pos += 1;
        }
        Ok(self.text[start..self.pos].to_string())
    }
}

/// A string as KeyValues writes it, quotes included
pub fn quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

impl KeyValues {
    /// What goes between a key and its value on one line, as the file has it
    fn separator<'a>(&self, text: &'a str, root: &Node) -> &'a str {
        fn find<'a>(text: &'a str, node: &Node) -> Option<&'a str> {
            let Kind::Map { entries, .. } = &node.kind else {
                return None;
            };
            entries.iter().find_map(|entry| match entry.value.kind {
                Kind::Scalar(_) => Some(&text[entry.key_end..entry.value.start])
                    .filter(|gap| !gap.is_empty() && gap.trim().is_empty() && !gap.contains('\n')),
                _ => find(text, &entry.value),
            })
        }
        find(text, root).unwrap_or("\t\t")
    }

    /// A block's text, `{` to `}`, its entries one `unit` in from `indent`
    fn block(&self, ctx: &Ctx, entries: &[(String, Val)], indent: &str, sep: &str) -> String {
        let inner = format!("{indent}{}", ctx.unit);
        let mut out = format!("{{{}", ctx.nl);
        for (key, value) in entries {
            out.push_str(&inner);
            out.push_str(&self.entry(ctx, key, value, &inner, sep));
            out.push_str(ctx.nl);
        }
        out.push_str(indent);
        out.push('}');
        out
    }

    /// An entry's text from its key on, its lines after the first starting
    /// with `indent`
    fn entry(&self, ctx: &Ctx, key: &str, value: &Val, indent: &str, sep: &str) -> String {
        match value {
            Val::Obj(entries) => format!(
                "{}{}{indent}{}",
                quoted(key),
                ctx.nl,
                self.block(ctx, entries, indent, sep)
            ),
            Val::Str(text) => format!("{}{sep}{}", quoted(key), quoted(text)),
            // normalize() leaves only strings and objects
            other => format!("{}{sep}{}", quoted(key), quoted(&other.inline())),
        }
    }

    /// The root `ctx.text` parses to, for the separator
    fn root(&self, ctx: &Ctx) -> Option<Node> {
        parse(ctx.text).ok()
    }
}

impl Syntax for KeyValues {
    fn parse(&self, text: &str) -> Result<Node, PatchError> {
        parse(text)
    }

    fn same_key(&self) -> fn(&str, &str) -> bool {
        |a, b| a.eq_ignore_ascii_case(b)
    }

    fn default_unit(&self) -> &'static str {
        "\t"
    }

    fn normalize(&self, value: Val, path: &[Segment]) -> Result<Val, PatchError> {
        match value {
            Val::Str(_) => Ok(value),
            Val::Num(raw) => Ok(Val::Str(raw)),
            Val::Bool(on) => Ok(Val::Str(if on { "1" } else { "0" }.into())),
            Val::Obj(entries) => entries
                .into_iter()
                .map(|(key, value)| Ok((key, self.normalize(value, path)?)))
                .collect::<Result<_, _>>()
                .map(Val::Obj),
            Val::Null | Val::Arr(_) => Err(PatchError::at(UNSUPPORTED_VALUE, path)),
        }
    }

    fn write_string(&self, _ctx: &Ctx, _node: &Node, new: &str) -> String {
        quoted(new)
    }

    fn replace(
        &self,
        ctx: &Ctx,
        node: &Node,
        parent: Option<Parent>,
        value: &Val,
    ) -> Result<Vec<Splice>, PatchError> {
        let text = ctx.text;
        let Some(Parent {
            node:
                Node {
                    kind: Kind::Map { entries, .. },
                    ..
                },
            index,
        }) = parent
        else {
            return Err(PatchError::new(UNSUPPORTED_VALUE));
        };
        let entry = &entries[index];
        let indent = indentation(text, entry.key_start);
        let root = self.root(ctx);
        let sep = root
            .as_ref()
            .map_or("\t\t", |root| self.separator(text, root));
        let splice = match (value, &node.kind) {
            (Val::Str(new), Kind::Scalar(_)) => Splice::new(node.start, node.end, quoted(new)),
            (Val::Obj(new), Kind::Map { .. }) => {
                Splice::new(node.start, node.end, self.block(ctx, new, indent, sep))
            }
            (Val::Obj(new), _) => Splice::new(
                entry.key_end,
                node.end,
                format!("{}{indent}{}", ctx.nl, self.block(ctx, new, indent, sep)),
            ),
            (Val::Str(new), _) => {
                Splice::new(entry.key_end, node.end, format!("{sep}{}", quoted(new)))
            }
            _ => return Err(PatchError::new(UNSUPPORTED_VALUE)),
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
        let Kind::Map { entries, .. } = &parent.kind else {
            return Err(PatchError::new(UNSUPPORTED_VALUE));
        };
        let root = self.root(ctx);
        let sep = root
            .as_ref()
            .map_or("\t\t", |root| self.separator(text, root));
        let key = at.key();
        if !text[parent.start..].starts_with('{') {
            // The top level: at the end of the file
            let before = if text.is_empty() || text.ends_with('\n') {
                ""
            } else {
                ctx.nl
            };
            let entry = self.entry(ctx, &key, value, "", sep);
            return Ok(vec![Splice::new(
                text.len(),
                text.len(),
                format!("{before}{entry}{}", ctx.nl),
            )]);
        }
        let close = parent.end - 1;
        if !first_on_line(text, close) {
            let entry = self.entry(ctx, &key, value, "", " ");
            return Ok(vec![Splice::new(close, close, format!(" {entry} "))]);
        }
        let indent = match entries.first() {
            Some(first) if first_on_line(text, first.key_start) => {
                indentation(text, first.key_start).to_string()
            }
            _ => format!("{}{}", indentation(text, close), ctx.unit),
        };
        let at = line_start(text, close);
        let entry = self.entry(ctx, &key, value, &indent, sep);
        Ok(vec![Splice::new(
            at,
            at,
            format!("{indent}{entry}{}", ctx.nl),
        )])
    }

    fn remove(&self, ctx: &Ctx, parent: &Node, index: usize) -> Result<Vec<Splice>, PatchError> {
        let text = ctx.text;
        let Kind::Map { entries, .. } = &parent.kind else {
            return Err(PatchError::new(UNSUPPORTED_VALUE));
        };
        let entry = &entries[index];
        let end = entry.value.end;
        let rest = text[end..line_end(text, end)].trim();
        let rest_is_trailer = rest.is_empty()
            || rest.starts_with("//")
            || (rest.starts_with('[') && {
                let after = rest[rest.find(']').map_or(rest.len(), |at| at + 1)..].trim();
                after.is_empty() || after.starts_with("//")
            });
        if first_on_line(text, entry.key_start) && rest_is_trailer {
            let (from, to) = whole_lines(text, entry.key_start, end);
            return Ok(vec![Splice::new(from, to, "")]);
        }
        let until = match entries.get(index + 1) {
            Some(next) => next.key_start,
            None if text[parent.start..].starts_with('{') => parent.end - 1,
            None => text.len(),
        };
        Ok(vec![Splice::new(entry.key_start, until, "")])
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fails, run};
    use super::super::ConfigFormat::Keyvalues;
    use super::super::UNSUPPORTED_VALUE;

    const MANIFEST: &str = "\"AppState\"\n{\n\t\"appid\"\t\t\"4465480\"\n\t\"name\"\t\t\"Example\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"UserConfig\"\n\t{\n\t\t\"language\"\t\t\"english\"\n\t}\n\t\"MountedConfig\"\n\t{\n\t}\n}\n";

    const LOCAL: &str = r#"// Launch options
"UserLocalConfigStore"
{
	"apps"
	{
		"4465480"
		{
			"LaunchOptions"		"-windowed"
			"Path"		"C:\\Games\\Example"	[$WIN32]
		}
	}
}
"#;

    #[test]
    fn sets_values_matching_keys_without_case() {
        let (updated, count) = run(
            Keyvalues,
            MANIFEST,
            r#"{"set": [
                {"path": ["AppState", "UserConfig", "language"], "value": "polish"},
                {"path": ["appstate", "stateflags"], "value": 6},
                {"path": ["AppState", "appid"], "value": 4465480}
            ]}"#,
        );
        assert_eq!(count, 2);
        assert_eq!(
            updated,
            MANIFEST
                .replace("\"english\"", "\"polish\"")
                .replace("\"4\"", "\"6\"")
        );
    }

    #[test]
    fn adds_keys_and_blocks_with_the_file_indentation() {
        let (updated, count) = run(
            Keyvalues,
            MANIFEST,
            r#"{"set": [
                {"path": ["AppState", "UserConfig", "betakey"], "value": "public"},
                {"path": ["AppState", "MountedConfig", "language"], "value": "polish"},
                {"path": ["AppState", "InstalledDepots", "4465481", "manifest"], "value": "123"},
                {"path": ["AppState", "AutoUpdate"], "value": false}
            ]}"#,
        );
        assert_eq!(count, 4);
        assert_eq!(
            updated,
            MANIFEST
                .replace(
                    "\t\t\"language\"\t\t\"english\"\n\t}\n",
                    "\t\t\"language\"\t\t\"english\"\n\t\t\"betakey\"\t\t\"public\"\n\t}\n"
                )
                .replace(
                    "\t\"MountedConfig\"\n\t{\n\t}\n}\n",
                    "\t\"MountedConfig\"\n\t{\n\t\t\"language\"\t\t\"polish\"\n\t}\n\t\"InstalledDepots\"\n\t{\n\t\t\"4465481\"\n\t\t{\n\t\t\t\"manifest\"\t\t\"123\"\n\t\t}\n\t}\n\t\"AutoUpdate\"\t\t\"0\"\n}\n"
                )
        );
    }

    #[test]
    fn removes_whole_lines_and_keeps_conditions() {
        let (updated, count) = run(
            Keyvalues,
            LOCAL,
            r#"{"remove": [["UserLocalConfigStore", "apps", "4465480", "LaunchOptions"]],
                "replacements": [{"from": "C:\\Games", "to": "D:\\Games"}]}"#,
        );
        assert_eq!(count, 2);
        assert_eq!(
            updated,
            LOCAL
                .replace("\t\t\t\"LaunchOptions\"\t\t\"-windowed\"\n", "")
                .replace(r#""C:\\Games"#, r#""D:\\Games"#)
        );
    }

    #[test]
    fn refuses_values_keyvalues_cannot_hold() {
        assert_eq!(
            fails(
                Keyvalues,
                MANIFEST,
                r#"{"set": [{"path": ["AppState", "x"], "value": [1]}]}"#
            )
            .key,
            UNSUPPORTED_VALUE
        );
    }
}
