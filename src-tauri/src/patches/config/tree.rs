//! What the structured formats share: a value, a parsed file with where each
//! value sits in the text, and finding a value by its path.

use serde::Deserialize;

/// A value as a registry gives it, or as a file holds it. Objects keep their
/// keys in order, so new entries are written the way the registry lists them.
#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    Null,
    Bool(bool),
    /// As written: `7777`, `0.5`, `1e3`
    Num(String),
    Str(String),
    Arr(Vec<Val>),
    Obj(Vec<(String, Val)>),
}

impl Val {
    /// Equal as values: numbers by what they are worth (`1.0` is `1`), and
    /// objects by their keys and values, whatever the order
    pub fn same(&self, other: &Val) -> bool {
        match (self, other) {
            (Val::Num(a), Val::Num(b)) => {
                a == b || matches!((a.parse::<f64>(), b.parse::<f64>()), (Ok(x), Ok(y)) if x == y)
            }
            (Val::Arr(a), Val::Arr(b)) => {
                a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.same(y))
            }
            (Val::Obj(a), Val::Obj(b)) => {
                a.len() == b.len()
                    && a.iter()
                        .all(|(key, x)| b.iter().any(|(other, y)| key == other && x.same(y)))
            }
            _ => self == other,
        }
    }

    /// As JSON on one line, with a space after `:` and `,`, as YAML's flow
    /// style reads it too
    pub fn inline(&self) -> String {
        match self {
            Val::Null => "null".into(),
            Val::Bool(value) => value.to_string(),
            Val::Num(raw) => raw.clone(),
            Val::Str(text) => json_string(text),
            Val::Arr(items) => format!(
                "[{}]",
                items.iter().map(Val::inline).collect::<Vec<_>>().join(", ")
            ),
            Val::Obj(entries) => format!(
                "{{{}}}",
                entries
                    .iter()
                    .map(|(key, value)| format!("{}: {}", json_string(key), value.inline()))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        }
    }

    /// As JSON, for the frontend: a number that JSON can't hold stays text
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::Value;
        match self {
            Val::Null => Value::Null,
            Val::Bool(value) => Value::Bool(*value),
            Val::Num(raw) => serde_json::from_str::<serde_json::Number>(raw)
                .map_or_else(|_| Value::String(raw.clone()), Value::Number),
            Val::Str(text) => Value::String(text.clone()),
            Val::Arr(items) => Value::Array(items.iter().map(Val::to_json).collect()),
            Val::Obj(entries) => Value::Object(
                entries
                    .iter()
                    .map(|(key, value)| (key.clone(), value.to_json()))
                    .collect(),
            ),
        }
    }

    /// An object with entries, which block styles write over several lines
    pub fn is_block(&self) -> bool {
        matches!(self, Val::Obj(entries) if !entries.is_empty())
    }
}

/// A string as JSON writes it, quotes included. YAML's double-quoted style
/// reads it the same way.
pub fn json_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into())
}

/// One step of a path: a key, or a position in a list
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Segment {
    Index(u64),
    Key(String),
}

impl Segment {
    /// The step as a key: a number names the key written as that number
    pub fn key(&self) -> String {
        match self {
            Segment::Index(index) => index.to_string(),
            Segment::Key(key) => key.clone(),
        }
    }
}

/// A path as messages show it: `server.ports[0]`
pub fn show_path(path: &[Segment]) -> String {
    let mut shown = String::new();
    for segment in path {
        match segment {
            Segment::Index(index) => shown.push_str(&format!("[{index}]")),
            Segment::Key(key) => {
                if !shown.is_empty() {
                    shown.push('.');
                }
                shown.push_str(key);
            }
        }
    }
    shown
}

/// A value in a parsed file, with where it is: `start..end` are byte
/// offsets of the value itself, without what follows it (a comma, a
/// comment).
#[derive(Debug)]
pub struct Node {
    pub start: usize,
    pub end: usize,
    pub kind: Kind,
}

#[derive(Debug)]
pub enum Kind {
    Scalar(Val),
    /// `flow`: written inline (`{a: 1}` in YAML)
    Map {
        entries: Vec<Entry>,
        flow: bool,
    },
    Seq {
        items: Vec<Node>,
        flow: bool,
    },
}

#[derive(Debug)]
pub struct Entry {
    pub key: String,
    /// Where the key is written, quotes included
    pub key_start: usize,
    pub key_end: usize,
    pub value: Node,
}

impl Node {
    pub fn to_val(&self) -> Val {
        match &self.kind {
            Kind::Scalar(value) => value.clone(),
            Kind::Map { entries, .. } => Val::Obj(
                entries
                    .iter()
                    .map(|entry| (entry.key.clone(), entry.value.to_val()))
                    .collect(),
            ),
            Kind::Seq { items, .. } => Val::Arr(items.iter().map(Node::to_val).collect()),
        }
    }

    pub fn is_flow(&self) -> bool {
        matches!(
            self.kind,
            Kind::Map { flow: true, .. } | Kind::Seq { flow: true, .. }
        )
    }

    /// Every string value in the file, keys left out
    pub fn strings(&self) -> Vec<&Node> {
        let mut found = Vec::new();
        self.collect_strings(&mut found);
        found
    }

    fn collect_strings<'a>(&'a self, found: &mut Vec<&'a Node>) {
        match &self.kind {
            Kind::Scalar(Val::Str(_)) => found.push(self),
            Kind::Scalar(_) => {}
            Kind::Map { entries, .. } => {
                for entry in entries {
                    entry.value.collect_strings(found);
                }
            }
            Kind::Seq { items, .. } => {
                for item in items {
                    item.collect_strings(found);
                }
            }
        }
    }
}

/// A node and where it sits in its parent
#[derive(Clone, Copy)]
pub struct Parent<'a> {
    pub node: &'a Node,
    /// Into the parent's entries or items
    pub index: usize,
}

/// What a path leads to
pub enum Walk<'a> {
    Found {
        node: &'a Node,
        parent: Option<Parent<'a>>,
    },
    /// `path[depth]` is not in `parent`: a key it lacks, or the position just
    /// after a list's last item
    Missing { parent: &'a Node, depth: usize },
    /// `path[depth]` can't be followed from `node`: it is a single value, or
    /// a list and the step is not a position in it
    Blocked {
        node: &'a Node,
        parent: Option<Parent<'a>>,
        depth: usize,
    },
}

/// Follows `path` from `root`. A key is matched with `same_key`; with keys
/// written twice, the first counts.
pub fn walk<'a>(root: &'a Node, path: &[Segment], same_key: fn(&str, &str) -> bool) -> Walk<'a> {
    let mut node = root;
    let mut parent = None;
    for (depth, segment) in path.iter().enumerate() {
        match &node.kind {
            Kind::Map { entries, .. } => {
                let key = segment.key();
                match entries.iter().position(|entry| same_key(&entry.key, &key)) {
                    Some(index) => {
                        parent = Some(Parent { node, index });
                        node = &entries[index].value;
                    }
                    None => {
                        return Walk::Missing {
                            parent: node,
                            depth,
                        }
                    }
                }
            }
            Kind::Seq { items, .. } => match segment {
                Segment::Index(index) if (*index as usize) < items.len() => {
                    let index = *index as usize;
                    parent = Some(Parent { node, index });
                    node = &items[index];
                }
                Segment::Index(index) if *index as usize == items.len() => {
                    return Walk::Missing {
                        parent: node,
                        depth,
                    }
                }
                _ => {
                    return Walk::Blocked {
                        node,
                        parent,
                        depth,
                    }
                }
            },
            Kind::Scalar(_) => {
                return Walk::Blocked {
                    node,
                    parent,
                    depth,
                }
            }
        }
    }
    Walk::Found { node, parent }
}

/* Positions in the text */

/// Where the line holding `pos` starts
pub fn line_start(text: &str, pos: usize) -> usize {
    text[..pos].rfind('\n').map_or(0, |at| at + 1)
}

/// Where the line holding `pos` ends, before its `\r\n` or `\n`
pub fn line_end(text: &str, pos: usize) -> usize {
    match text[pos..].find('\n') {
        Some(at) => {
            let at = pos + at;
            if at > 0 && text.as_bytes()[at - 1] == b'\r' {
                at - 1
            } else {
                at
            }
        }
        None => text.len(),
    }
}

/// Past the line break at `pos`, when there is one
pub fn past_newline(text: &str, pos: usize) -> usize {
    if text[pos..].starts_with("\r\n") {
        pos + 2
    } else if text[pos..].starts_with('\n') {
        pos + 1
    } else {
        pos
    }
}

/// The whitespace a line starts with
pub fn indentation(text: &str, pos: usize) -> &str {
    let start = line_start(text, pos);
    let line = &text[start..line_end(text, start)];
    &line[..line.len() - line.trim_start_matches([' ', '\t']).len()]
}

/// Whether only whitespace comes before `pos` on its line
pub fn first_on_line(text: &str, pos: usize) -> bool {
    text[line_start(text, pos)..pos]
        .chars()
        .all(|c| c == ' ' || c == '\t')
}

/// The whole lines from the one holding `start` to the one holding `end`,
/// and their line break: what removing an entry that has those lines to
/// itself takes out. At the end of a file without a final line break, the
/// break before it goes instead, so the file still ends the same way.
pub fn whole_lines(text: &str, start: usize, end: usize) -> (usize, usize) {
    let from = line_start(text, start);
    let to = line_end(text, end);
    let past = past_newline(text, to);
    if past == to && from > 0 {
        let before = if from >= 2 && &text[from - 2..from] == "\r\n" {
            from - 2
        } else {
            from - 1
        };
        (before, to)
    } else {
        (from, past)
    }
}

/// The usual indentation step of a file: a tab when indented lines start
/// with one, otherwise the smallest number of spaces a line is indented by
pub fn indent_unit(text: &str, default: &str) -> String {
    let mut smallest = usize::MAX;
    for line in text.lines() {
        if line.trim().is_empty() {
            continue;
        }
        if line.starts_with('\t') {
            return "\t".into();
        }
        let spaces = line.len() - line.trim_start_matches(' ').len();
        if spaces > 0 {
            smallest = smallest.min(spaces);
        }
    }
    if smallest == usize::MAX || smallest > 8 {
        default.into()
    } else {
        " ".repeat(smallest)
    }
}

/// `start..end` of the text becomes `text`
#[derive(Debug)]
pub struct Splice {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

impl Splice {
    pub fn new(start: usize, end: usize, text: impl Into<String>) -> Self {
        Splice {
            start,
            end,
            text: text.into(),
        }
    }
}

/// Applies splices that don't overlap, in any order. `None` when one is out
/// of place: backwards, past the end, overlapping another or splitting a
/// character.
pub fn apply_splices(text: &str, mut splices: Vec<Splice>) -> Option<String> {
    splices.sort_by_key(|splice| std::cmp::Reverse((splice.start, splice.end)));
    let mut out = text.to_string();
    // The next splice ends at or before where the last one started
    let mut limit = text.len();
    for splice in splices {
        if splice.start > splice.end
            || splice.end > limit
            || !text.is_char_boundary(splice.start)
            || !text.is_char_boundary(splice.end)
        {
            return None;
        }
        out.replace_range(splice.start..splice.end, &splice.text);
        limit = splice.start;
    }
    Some(out)
}

/// `value` under `path`, the objects and lists on the way made new: what a
/// path that doesn't exist yet stands for. Only position 0 starts a list.
pub fn nest(path: &[Segment], value: Val) -> Option<Val> {
    path.iter()
        .rev()
        .try_fold(value, |inner, segment| match segment {
            Segment::Key(key) => Some(Val::Obj(vec![(key.clone(), inner)])),
            Segment::Index(0) => Some(Val::Arr(vec![inner])),
            Segment::Index(_) => None,
        })
}

impl Val {
    /// Sets `path` to `value` as an edit to the file would: missing keys are
    /// added at the end, a missing list item only right after the last one,
    /// and an empty value (`null`) counts as an empty object
    pub fn set_at(&mut self, path: &[Segment], value: Val, same_key: fn(&str, &str) -> bool) {
        let Some((first, rest)) = path.split_first() else {
            *self = value;
            return;
        };
        match self {
            Val::Obj(entries) => {
                let key = first.key();
                match entries.iter_mut().find(|(name, _)| same_key(name, &key)) {
                    Some((_, inner)) => inner.set_at(rest, value, same_key),
                    None => {
                        if let Some(nested) = nest(rest, value) {
                            entries.push((key, nested));
                        }
                    }
                }
            }
            Val::Arr(items) => {
                if let Segment::Index(index) = first {
                    let index = *index as usize;
                    if index < items.len() {
                        items[index].set_at(rest, value, same_key);
                    } else if let Some(nested) = nest(rest, value) {
                        items.push(nested);
                    }
                }
            }
            Val::Null => {
                if let Some(nested) = nest(path, value) {
                    *self = nested;
                }
            }
            _ => {}
        }
    }

    /// Removes what `path` leads to, when it is there
    pub fn remove_at(&mut self, path: &[Segment], same_key: fn(&str, &str) -> bool) {
        let Some((first, rest)) = path.split_first() else {
            return;
        };
        match self {
            Val::Obj(entries) => {
                let key = first.key();
                if let Some(index) = entries.iter().position(|(name, _)| same_key(name, &key)) {
                    if rest.is_empty() {
                        entries.remove(index);
                    } else {
                        entries[index].1.remove_at(rest, same_key);
                    }
                }
            }
            Val::Arr(items) => {
                if let Segment::Index(index) = first {
                    let index = *index as usize;
                    if index < items.len() {
                        if rest.is_empty() {
                            items.remove(index);
                        } else {
                            items[index].remove_at(rest, same_key);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    /// Every string value passed through `change`, keys left as they are
    pub fn map_strings(&mut self, change: &dyn Fn(&str) -> String) {
        match self {
            Val::Str(text) => *text = change(text),
            Val::Arr(items) => items.iter_mut().for_each(|item| item.map_strings(change)),
            Val::Obj(entries) => entries
                .iter_mut()
                .for_each(|(_, value)| value.map_strings(change)),
            _ => {}
        }
    }
}
