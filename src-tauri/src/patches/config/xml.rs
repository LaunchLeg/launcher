//! XML files. A path is the names of the elements from the root one on; a
//! number after a name picks one of several with that name (0 is the first,
//! which also counts without a number), and a last step of `@name` is an
//! attribute. Values are text: numbers and `true`/`false` are written as
//! such. `add` puts in an element unless one with that name holds the same
//! already, for lists that must not get an entry twice.
//!
//! roxmltree gives the positions. What an edit should leave is worked out on
//! a plain copy of the elements (`El`), which the file read again has to
//! match. Comments and the space between elements are not part of it.

use roxmltree::{Document, Node, ParsingOptions};

use super::tree::{
    apply_splices, first_on_line, indent_unit, indentation, line_start, whole_lines, Segment,
    Splice, Val,
};
use super::{
    json, Edits, PatchError, Rules, EDIT_FAILED, INVALID_REGEX, PARSE_FAILED, PATH_BLOCKED,
    UNSUPPORTED_VALUE,
};

const MAX_DEPTH: usize = 256;
/// The key of an element's own text in an object, next to its attributes
const TEXT: &str = "#text";
const DECLARATION: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";

/// An element without where it is
#[derive(Clone, Debug, Default, PartialEq)]
struct El {
    name: String,
    attrs: Vec<(String, String)>,
    /// Its pieces of text; between elements, without the space around them
    texts: Vec<String>,
    kids: Vec<El>,
}

impl El {
    fn text(&self) -> String {
        self.texts.concat()
    }

    fn attr(&self, name: &str) -> Option<&str> {
        let found = self.attrs.iter().find(|(key, _)| key == name);
        found.map(|(_, value)| value.as_str())
    }

    /// Space next to elements only lays the file out
    fn tidy(&mut self) {
        if !self.kids.is_empty() {
            for text in &mut self.texts {
                *text = text.trim().into();
            }
        }
        self.texts.retain(|text| !text.is_empty());
        self.kids.iter_mut().for_each(El::tidy);
    }

    /// Has all that `wanted` lists; it may have more
    fn holds(&self, wanted: &El) -> bool {
        (wanted.texts.is_empty() && !(wanted.attrs.is_empty() && wanted.kids.is_empty())
            || self.text() == wanted.text())
            && wanted
                .attrs
                .iter()
                .all(|(name, value)| self.attr(name) == Some(value))
            && wanted.kids.iter().all(|kid| {
                self.kids
                    .iter()
                    .any(|own| own.name == kid.name && own.holds(kid))
            })
    }

    /// The element `value` stands for
    fn from_val(name: &str, value: &Val, path: &[Segment]) -> Result<El, PatchError> {
        let mut el = El {
            name: name.into(),
            ..El::default()
        };
        if let Val::Obj(entries) = value {
            for (key, value) in entries {
                if let Some(attr) = key.strip_prefix('@') {
                    el.attrs.push((attr.into(), scalar(value, path)?));
                } else if key == TEXT {
                    el.texts.push(scalar(value, path)?);
                } else {
                    el.kids.push(El::from_val(key, value, path)?);
                }
            }
        } else {
            el.texts.push(scalar(value, path)?);
        }
        el.tidy();
        Ok(el)
    }
}

/// A single value as the text a file holds
fn scalar(value: &Val, path: &[Segment]) -> Result<String, PatchError> {
    match value {
        Val::Str(text) => Ok(text.clone()),
        Val::Num(raw) => Ok(raw.clone()),
        Val::Bool(on) => Ok(on.to_string()),
        _ => Err(PatchError::at(UNSUPPORTED_VALUE, path)),
    }
}

/// A path, read: elements by name and which of that name, then an attribute
struct Steps<'a> {
    elements: Vec<(&'a str, usize)>,
    attr: Option<&'a str>,
    /// Whether the last element was given a number
    numbered: bool,
}

fn steps(path: &[Segment]) -> Result<Steps<'_>, PatchError> {
    let blocked = || PatchError::at(PATH_BLOCKED, path);
    let mut read = Steps {
        elements: Vec::new(),
        attr: None,
        numbered: false,
    };
    for segment in path {
        if read.attr.is_some() {
            return Err(blocked());
        }
        match segment {
            Segment::Key(key) => match key.strip_prefix('@') {
                Some(attr) => read.attr = Some(attr),
                None => {
                    read.elements.push((key, 0));
                    read.numbered = false;
                }
            },
            Segment::Index(index) => match read.elements.last_mut() {
                Some(last) if !read.numbered => {
                    last.1 = usize::try_from(*index).map_err(|_| blocked())?;
                    read.numbered = true;
                }
                _ => return Err(blocked()),
            },
        }
    }
    if read.elements.is_empty() {
        return Err(blocked());
    }
    Ok(read)
}

fn parse(text: &str) -> Result<Document<'_>, PatchError> {
    // For the DOCTYPE some files start with; entities have limits of their own
    let options = ParsingOptions {
        allow_dtd: true,
        ..ParsingOptions::default()
    };
    Document::parse_with_options(text, options)
        .map_err(|error| PatchError::new(PARSE_FAILED).with("line", error.pos().row))
}

/// An element's name as written, prefix included
fn name<'a>(text: &'a str, node: Node) -> &'a str {
    let tag = &text[node.range()];
    let tag = tag.strip_prefix('<').unwrap_or(tag);
    let end = tag.find(|c: char| c.is_ascii_whitespace() || c == '/' || c == '>');
    &tag[..end.unwrap_or(tag.len())]
}

fn model(text: &str, node: Node, depth: usize) -> Result<El, PatchError> {
    if depth > MAX_DEPTH {
        return Err(PatchError::at_line(PARSE_FAILED, text, node.range().start));
    }
    let mut el = El {
        name: name(text, node).into(),
        attrs: node
            .attributes()
            .map(|attr| (text[attr.range_qname()].into(), attr.value().into()))
            .collect(),
        ..El::default()
    };
    for child in node.children() {
        if child.is_element() {
            el.kids.push(model(text, child, depth + 1)?);
        } else if child.is_text() {
            el.texts.push(child.text().unwrap_or_default().into());
        }
    }
    if depth == 0 {
        el.tidy();
    }
    Ok(el)
}

/// The children of `node` with a name
fn named<'a, 'i: 'a>(
    text: &'a str,
    node: Node<'a, 'i>,
    wanted: &'a str,
) -> impl Iterator<Item = Node<'a, 'i>> + 'a {
    node.children()
        .filter(move |child| child.is_element() && name(text, *child) == wanted)
}

/// The deepest element on the way that is there, how many of `elements` lead
/// to it, and the positions among the children of each to follow in an `El`
struct Reached<'a, 'i> {
    node: Node<'a, 'i>,
    depth: usize,
    trail: Vec<usize>,
}

/// `None` when the root element is another one
fn reach<'a, 'i>(
    text: &str,
    doc: &'a Document<'i>,
    elements: &[(&str, usize)],
) -> Option<Reached<'a, 'i>> {
    let mut node = doc.root_element();
    if name(text, node) != elements[0].0 || elements[0].1 != 0 {
        return None;
    }
    let mut trail = Vec::new();
    for (depth, (wanted, index)) in elements.iter().enumerate().skip(1) {
        let found = node
            .children()
            .filter(|child| child.is_element())
            .enumerate()
            .filter(|(_, child)| name(text, *child) == *wanted)
            .nth(*index);
        match found {
            Some((at, child)) => {
                trail.push(at);
                node = child;
            }
            None => return Some(Reached { node, depth, trail }),
        }
    }
    Some(Reached {
        node,
        depth: elements.len(),
        trail,
    })
}

fn follow<'a>(root: &'a mut El, trail: &[usize]) -> &'a mut El {
    trail.iter().fold(root, |el, at| &mut el.kids[*at])
}

fn escape(text: &str, attr: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attr => out.push_str("&quot;"),
            '\'' if attr => out.push_str("&apos;"),
            // Read as a space or `\n` otherwise
            '\r' => out.push_str("&#13;"),
            '\n' if attr => out.push_str("&#10;"),
            '\t' if attr => out.push_str("&#9;"),
            c => out.push(c),
        }
    }
    out
}

/// How new elements are laid out: `None` puts them on one line
struct Layout<'a> {
    nl: &'a str,
    unit: &'a str,
}

fn write(el: &El, indent: &str, layout: Option<&Layout>) -> String {
    let mut out = format!("<{}", el.name);
    for (key, value) in &el.attrs {
        out.push_str(&format!(" {key}=\"{}\"", escape(value, true)));
    }
    if el.texts.is_empty() && el.kids.is_empty() {
        out.push_str("/>");
        return out;
    }
    out.push('>');
    out.push_str(&escape(&el.text(), false));
    // Text next to elements stays free of space it doesn't have
    let layout = layout.filter(|_| el.texts.is_empty());
    for kid in &el.kids {
        match layout {
            Some(lay) => {
                let inner = format!("{indent}{}", lay.unit);
                out.push_str(lay.nl);
                out.push_str(&inner);
                out.push_str(&write(kid, &inner, layout));
            }
            None => out.push_str(&write(kid, "", None)),
        }
    }
    if let Some(lay) = layout.filter(|_| !el.kids.is_empty()) {
        out.push_str(lay.nl);
        out.push_str(indent);
    }
    out.push_str(&format!("</{}>", el.name));
    out
}

/// Where the attributes end: a new one goes there
fn attrs_end(text: &str, node: Node) -> usize {
    node.attributes().next_back().map_or_else(
        || node.range().start + 1 + name(text, node).len(),
        |attr| attr.range().end,
    )
}

/// Where what is in the element starts and ends; `None` for `<a/>`
fn content(text: &str, node: Node) -> Option<(usize, usize)> {
    let range = node.range();
    let from = attrs_end(text, node);
    let open = from + text[from..range.end].find('>')?;
    if text[from..open].ends_with('/') {
        return None;
    }
    let close = range.start + text[range.clone()].rfind("</")?;
    (open < close).then_some((open + 1, close))
}

/// Puts `inner` in place of all the element holds
fn fill(text: &str, node: Node, inner: &str) -> Splice {
    match content(text, node) {
        Some((from, to)) => Splice::new(from, to, inner),
        None => Splice::new(
            attrs_end(text, node),
            node.range().end,
            format!(">{inner}</{}>", name(text, node)),
        ),
    }
}

/// Adds `el` to `parent`, after the last one with its name or at the end
fn insert(text: &str, parent: Node, el: &El) -> Splice {
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let unit = indent_unit(text, "  ");
    let layout = Layout { nl, unit: &unit };
    let last = named(text, parent, &el.name)
        .last()
        .or_else(|| parent.children().rfind(Node::is_element));
    if let Some(last) = last {
        let range = last.range();
        return if first_on_line(text, range.start) {
            let indent = indentation(text, range.start);
            let new = write(el, indent, Some(&layout));
            Splice::new(range.end, range.end, format!("{nl}{indent}{new}"))
        } else {
            Splice::new(range.end, range.end, write(el, "", None))
        };
    }
    let start = parent.range().start;
    let own_line = first_on_line(text, start);
    let indent = indentation(text, start);
    let inner = format!("{indent}{unit}");
    match content(text, parent) {
        Some((from, to)) if !text[from..to].trim().is_empty() => {
            if own_line && first_on_line(text, to) {
                let at = line_start(text, to);
                let new = write(el, &inner, Some(&layout));
                Splice::new(at, at, format!("{inner}{new}{nl}"))
            } else {
                Splice::new(to, to, write(el, "", None))
            }
        }
        _ if own_line => {
            let new = write(el, &inner, Some(&layout));
            fill(text, parent, &format!("{nl}{inner}{new}{nl}{indent}"))
        }
        _ => fill(text, parent, &write(el, "", None)),
    }
}

/// `el` inside new elements for the names on the way; only the first of a
/// name can be new
fn wrap(elements: &[(&str, usize)], el: El) -> Option<El> {
    elements.iter().rev().try_fold(el, |inner, (name, index)| {
        (*index == 0).then(|| El {
            name: (*name).into(),
            kids: vec![inner],
            ..El::default()
        })
    })
}

/// The text with the splices made, read again to hold `expected`
fn apply(
    text: &str,
    splices: Vec<Splice>,
    mut expected: El,
    path: &[Segment],
) -> Result<String, PatchError> {
    let failed = || PatchError::at(EDIT_FAILED, path);
    expected.tidy();
    let updated = apply_splices(text, splices).ok_or_else(failed)?;
    let doc = parse(&updated).map_err(|_| failed())?;
    let found = model(&updated, doc.root_element(), 0).map_err(|_| failed())?;
    drop(doc);
    if found == expected {
        Ok(updated)
    } else {
        Err(failed())
    }
}

/// Adds `el` where the path stops being there: `elements` lead to it
fn grow(
    text: &str,
    elements: &[(&str, usize)],
    el: El,
    path: &[Segment],
) -> Result<String, PatchError> {
    let blocked = || PatchError::at(PATH_BLOCKED, path);
    if text.trim().is_empty() {
        let root = wrap(elements, el).ok_or_else(blocked)?;
        let layout = Layout {
            nl: "\n",
            unit: "  ",
        };
        let new = format!("{DECLARATION}{}\n", write(&root, "", Some(&layout)));
        return apply(&new, Vec::new(), root, path);
    }
    let doc = parse(text)?;
    if elements.is_empty() {
        return Err(blocked());
    }
    let reached = reach(text, &doc, elements).ok_or_else(blocked)?;
    let new = wrap(&elements[reached.depth..], el).ok_or_else(blocked)?;
    let mut expected = model(text, doc.root_element(), 0)?;
    let parent = follow(&mut expected, &reached.trail);
    let after = parent.kids.iter().rposition(|kid| kid.name == new.name);
    let at = after.map_or(parent.kids.len(), |at| at + 1);
    parent.kids.insert(at, new.clone());
    apply(text, vec![insert(text, reached.node, &new)], expected, path)
}

/// `None` when it is so already
fn set(text: &str, path: &[Segment], value: &Val) -> Result<Option<String>, PatchError> {
    let value = scalar(value, path)?;
    let Steps { elements, attr, .. } = steps(path)?;
    let blocked = || PatchError::at(PATH_BLOCKED, path);
    if !text.trim().is_empty() {
        let doc = parse(text)?;
        let reached = reach(text, &doc, &elements).ok_or_else(blocked)?;
        if reached.depth == elements.len() {
            let node = reached.node;
            let mut expected = model(text, doc.root_element(), 0)?;
            let el = follow(&mut expected, &reached.trail);
            let splice = if let Some(attr) = attr {
                match node
                    .attributes()
                    .position(|own| &text[own.range_qname()] == attr)
                {
                    Some(at) if el.attrs[at].1 == value => return Ok(None),
                    Some(at) => {
                        el.attrs[at].1.clone_from(&value);
                        let range = node.attributes().nth(at).ok_or_else(blocked)?.range_value();
                        Splice::new(range.start, range.end, escape(&value, true))
                    }
                    None => {
                        el.attrs.push((attr.into(), value.clone()));
                        let at = attrs_end(text, node);
                        Splice::new(at, at, format!(" {attr}=\"{}\"", escape(&value, true)))
                    }
                }
            } else if !el.kids.is_empty() {
                // Text in its place would drop the elements in it
                return Err(blocked());
            } else if el.text() == value {
                return Ok(None);
            } else {
                el.texts = vec![value.clone()];
                fill(text, node, &escape(&value, false))
            };
            return apply(text, vec![splice], expected, path).map(Some);
        }
        // The one right after the last of its name can be added
        let (wanted, index) = elements[reached.depth];
        let count = named(text, reached.node, wanted).count();
        if index != count {
            return Err(blocked());
        }
    }
    let ((name, _), before) = elements.split_last().ok_or_else(blocked)?;
    let mut el = El {
        name: (*name).into(),
        ..El::default()
    };
    match attr {
        Some(attr) => el.attrs.push((attr.into(), value)),
        None => el.texts.push(value),
    }
    el.tidy();
    // `before` is there, or new from some element on
    grow(text, before, el, path).map(Some)
}

fn add(text: &str, path: &[Segment], value: &Val) -> Result<Option<String>, PatchError> {
    let blocked = || PatchError::at(PATH_BLOCKED, path);
    let Steps {
        elements,
        attr,
        numbered,
    } = steps(path)?;
    let ((name, _), before) = elements.split_last().ok_or_else(blocked)?;
    if attr.is_some() || numbered || before.is_empty() {
        return Err(blocked());
    }
    let el = El::from_val(name, value, path)?;
    if !text.trim().is_empty() {
        let doc = parse(text)?;
        let reached = reach(text, &doc, before).ok_or_else(blocked)?;
        if reached.depth == before.len() {
            let mut root = model(text, doc.root_element(), 0)?;
            let parent = follow(&mut root, &reached.trail);
            if parent
                .kids
                .iter()
                .any(|kid| kid.name == el.name && kid.holds(&el))
            {
                return Ok(None);
            }
        }
    }
    grow(text, before, el, path).map(Some)
}

fn remove(text: &str, path: &[Segment]) -> Result<Option<String>, PatchError> {
    let Steps { elements, attr, .. } = steps(path)?;
    if elements.len() == 1 && attr.is_none() {
        // A file has to have its root
        return Err(PatchError::at(PATH_BLOCKED, path));
    }
    if text.trim().is_empty() {
        return Ok(None);
    }
    let doc = parse(text)?;
    let Some(reached) =
        reach(text, &doc, &elements).filter(|reached| reached.depth == elements.len())
    else {
        return Ok(None);
    };
    let node = reached.node;
    let mut expected = model(text, doc.root_element(), 0)?;
    let splice = if let Some(attr) = attr {
        let Some(own) = node
            .attributes()
            .find(|own| &text[own.range_qname()] == attr)
        else {
            return Ok(None);
        };
        follow(&mut expected, &reached.trail)
            .attrs
            .retain(|(name, _)| name != attr);
        let range = own.range();
        // With the space before it
        let from = text[..range.start].trim_end().len();
        Splice::new(from, range.end, "")
    } else {
        let (at, trail) = reached
            .trail
            .split_last()
            .ok_or_else(|| PatchError::at(PATH_BLOCKED, path))?;
        follow(&mut expected, trail).kids.remove(*at);
        let range = node.range();
        let line_ends = text[range.end..]
            .lines()
            .next()
            .is_none_or(|rest| rest.trim().is_empty());
        if first_on_line(text, range.start) && line_ends {
            let (from, to) = whole_lines(text, range.start, range.end);
            Splice::new(from, to, "")
        } else {
            Splice::new(range.start, range.end, "")
        }
    };
    apply(text, vec![splice], expected, path).map(Some)
}

/// The rules over every text and attribute value
fn replace(text: &str, rules: &Rules) -> Result<Option<(String, usize)>, PatchError> {
    if text.trim().is_empty() {
        return Ok(None);
    }
    fn change(el: &mut El, rules: &Rules) {
        for (_, value) in &mut el.attrs {
            *value = rules.apply(value);
        }
        if el.kids.is_empty() {
            el.texts = vec![rules.apply(&el.text())];
        } else {
            for text in &mut el.texts {
                *text = rules.apply(text);
            }
        }
        el.kids.iter_mut().for_each(|kid| change(kid, rules));
    }
    let doc = parse(text)?;
    let mut expected = model(text, doc.root_element(), 0)?;
    change(&mut expected, rules);
    let mut splices = Vec::new();
    for node in doc.descendants().filter(Node::is_element) {
        for attr in node.attributes() {
            let new = rules.apply(attr.value());
            if new != attr.value() {
                let range = attr.range_value();
                splices.push(Splice::new(range.start, range.end, escape(&new, true)));
            }
        }
        let texts = node.children().filter(Node::is_text);
        if node.children().any(|child| child.is_element()) {
            for part in texts {
                let old = part.text().unwrap_or_default();
                let new = rules.apply(old.trim());
                if new != old.trim() {
                    let range = part.range();
                    let raw = &text[range.clone()];
                    let from = range.start + (raw.len() - raw.trim_start().len());
                    let to = from + raw.trim().len();
                    splices.push(Splice::new(from, to, escape(&new, false)));
                }
            }
        } else {
            let old: String = texts.filter_map(|part| part.text()).collect();
            let new = rules.apply(&old);
            if new != old {
                splices.push(fill(text, node, &escape(&new, false)));
            }
        }
    }
    if splices.is_empty() {
        return Ok(None);
    }
    let count = splices.len();
    // Pieces a comment or CDATA split are one now
    let updated = apply_joined(text, splices, expected)?;
    Ok(Some((updated, count)))
}

/// As `apply`, but the pieces of an element's text may be split otherwise
fn apply_joined(text: &str, splices: Vec<Splice>, mut expected: El) -> Result<String, PatchError> {
    fn join(el: &mut El) {
        if el.kids.is_empty() {
            el.texts = vec![el.text()];
        }
        el.kids.iter_mut().for_each(join);
    }
    let failed = || PatchError::at(EDIT_FAILED, &[]);
    let updated = apply_splices(text, splices).ok_or_else(failed)?;
    let mut found = {
        let doc = parse(&updated).map_err(|_| failed())?;
        model(&updated, doc.root_element(), 0).map_err(|_| failed())?
    };
    join(&mut found);
    join(&mut expected);
    found.tidy();
    expected.tidy();
    if found == expected {
        Ok(updated)
    } else {
        Err(failed())
    }
}

pub fn edit(text: &str, edits: &Edits) -> Result<(String, usize), PatchError> {
    let mut current = text.to_string();
    let mut count = 0;
    if !edits.replacements.is_empty() {
        let rules =
            Rules::compile(&edits.replacements).map_err(|_| PatchError::new(INVALID_REGEX))?;
        if let Some((updated, changes)) = replace(&current, &rules)? {
            current = updated;
            count += changes;
        }
    }
    type Change = fn(&str, &[Segment], &Val) -> Result<Option<String>, PatchError>;
    let changes = (edits.set.iter().map(|edit| (edit, set as Change)))
        .chain(edits.add.iter().map(|edit| (edit, add as Change)));
    for (edit, change) in changes {
        let value = json::parse_value(&edit.value)
            .map_err(|_| PatchError::at(UNSUPPORTED_VALUE, &edit.path))?;
        if let Some(updated) = change(&current, &edit.path, &value)? {
            current = updated;
            count += 1;
        }
    }
    for path in &edits.remove {
        if let Some(updated) = remove(&current, path)? {
            current = updated;
            count += 1;
        }
    }
    Ok((current, count))
}

/// The text at each path: an attribute, or an element without others in it
pub fn read(
    text: &str,
    paths: &[Vec<Segment>],
) -> Result<Vec<Option<serde_json::Value>>, PatchError> {
    if text.trim().is_empty() {
        return Ok(vec![None; paths.len()]);
    }
    let doc = parse(text)?;
    let mut root = model(text, doc.root_element(), 0)?;
    let mut value = |path: &Vec<Segment>| {
        let Steps { elements, attr, .. } = steps(path).ok()?;
        let reached = reach(text, &doc, &elements)?;
        if reached.depth != elements.len() {
            return None;
        }
        let el = follow(&mut root, &reached.trail);
        match attr {
            Some(attr) => el.attr(attr).map(str::to_string),
            None => el.kids.is_empty().then(|| el.text()),
        }
    };
    Ok(paths
        .iter()
        .map(|path| value(path).map(serde_json::Value::String))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fails, run};
    use super::super::{read_values, ConfigFormat::Xml};
    use super::*;

    const CEMU: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<content>
    <!-- Kept -->
    <fullscreen>false</fullscreen>
    <GamePaths>
        <Entry>C:/Mine</Entry>
    </GamePaths>
    <Graphic api="1">
        <VSync>0</VSync>
    </Graphic>
    <Recent/>
</content>
"#;

    #[test]
    fn sets_texts_and_attributes_in_place() {
        let (updated, count) = run(
            Xml,
            CEMU,
            r#"{"set": [
                {"path": ["content", "fullscreen"], "value": true},
                {"path": ["content", "Graphic", "@api"], "value": 0},
                {"path": ["content", "Graphic", "@name"], "value": "a \"b\" & c"},
                {"path": ["content", "Graphic", "VSync"], "value": 0},
                {"path": ["content", "Recent"], "value": "<none>"}
            ]}"#,
        );
        assert_eq!(count, 4);
        assert_eq!(
            updated,
            CEMU.replace(">false<", ">true<")
                .replace(r#"api="1""#, r#"api="0" name="a &quot;b&quot; &amp; c""#)
                .replace("<Recent/>", "<Recent>&lt;none&gt;</Recent>")
        );
    }

    #[test]
    fn adds_an_entry_once() {
        let add = r#"{"add": [{"path": ["content", "GamePaths", "Entry"], "value": "D:/Games"}]}"#;
        let (updated, count) = run(Xml, CEMU, add);
        assert_eq!(count, 1);
        assert_eq!(
            updated,
            CEMU.replace(
                "C:/Mine</Entry>\n",
                "C:/Mine</Entry>\n        <Entry>D:/Games</Entry>\n"
            )
        );
        // One the program wrote more into still counts
        let known = CEMU.replace("<Entry>C:/Mine", "<Entry seen=\"1\">D:/Games");
        assert_eq!(run(Xml, &known, add), (known.clone(), 0));
        let object = r##"{"add": [{"path": ["content", "Recent", "Game"],
            "value": {"@id": 5, "path": "a.wux", "size": {"@unit": "B", "#text": 9}}}]}"##;
        let (updated, _) = run(Xml, CEMU, object);
        assert_eq!(
            updated,
            CEMU.replace(
                "    <Recent/>\n",
                "    <Recent>\n        <Game id=\"5\">\n            <path>a.wux</path>\n            <size unit=\"B\">9</size>\n        </Game>\n    </Recent>\n"
            )
        );
    }

    #[test]
    fn makes_a_new_file_and_the_elements_on_the_way() {
        let (updated, _) = run(
            Xml,
            "",
            r#"{"add": [{"path": ["content", "GamePaths", "Entry"], "value": "D:/Games"}],
                "set": [{"path": ["content", "check_update"], "value": false}]}"#,
        );
        assert_eq!(
            updated,
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<content>\n  <check_update>false</check_update>\n  <GamePaths>\n    <Entry>D:/Games</Entry>\n  </GamePaths>\n</content>\n"
        );
        // One line stays one line, and Windows line ends stay
        let set = r#"{"set": [{"path": ["a", "b", "c", "@d"], "value": 1}]}"#;
        assert_eq!(
            run(Xml, "<a><x/></a>", set).0,
            "<a><x/><b><c d=\"1\"/></b></a>"
        );
        assert_eq!(
            run(Xml, "<a>\r\n\t<x/>\r\n</a>", set).0,
            "<a>\r\n\t<x/>\r\n\t<b>\r\n\t\t<c d=\"1\"/>\r\n\t</b>\r\n</a>"
        );
        assert_eq!(
            run(Xml, "<a>\n  <!-- b -->\n</a>", set).0,
            "<a>\n  <!-- b -->\n  <b>\n    <c d=\"1\"/>\n  </b>\n</a>"
        );
    }

    #[test]
    fn picks_among_elements_of_one_name() {
        let list = "<l>\n  <i>a</i>\n  <i>b</i>\n  <z/>\n</l>\n";
        let (updated, count) = run(
            Xml,
            list,
            r#"{"set": [
                {"path": ["l", "i", 1], "value": "c"},
                {"path": ["l", "i", 2], "value": "d"}
            ]}"#,
        );
        assert_eq!(count, 2);
        assert_eq!(
            updated,
            "<l>\n  <i>a</i>\n  <i>c</i>\n  <i>d</i>\n  <z/>\n</l>\n"
        );
        let (updated, _) = edit(
            list,
            &super::super::tests::edits(
                r#"{"remove": [["l", "i", 0], ["l", "z", "@x"], ["l", "y"]]}"#,
            ),
        )
        .unwrap();
        assert_eq!(updated, "<l>\n  <i>b</i>\n  <z/>\n</l>\n");
        let (updated, _) = run(
            Xml,
            "<l a=\"1\" b='2'><z/></l>",
            r#"{"remove": [["l", "@b"], ["l", "z"]]}"#,
        );
        assert_eq!(updated, "<l a=\"1\"></l>");
    }

    #[test]
    fn replaces_in_texts_and_attributes() {
        let (updated, count) = run(
            Xml,
            "<!DOCTYPE a>\n<a u='http://old'>x <b>http://old/<!-- old --><![CDATA[?a&b]]></b> old y<old/></a>",
            r#"{"replacements": [{"from": "old", "to": "new"}]}"#,
        );
        assert_eq!(count, 3);
        assert_eq!(
            updated,
            "<!DOCTYPE a>\n<a u='http://new'>x <b>http://new/?a&amp;b</b> new y<old/></a>"
        );
    }

    #[test]
    fn refuses_what_would_lose_or_break_something() {
        let blocked = [
            r#"{"set": [{"path": ["content", "GamePaths"], "value": "x"}]}"#,
            r#"{"set": [{"path": ["other", "a"], "value": "x"}]}"#,
            r#"{"set": [{"path": ["content", "GamePaths", "Entry", 5], "value": "x"}]}"#,
            r#"{"set": [{"path": ["content", "@a", "b"], "value": "x"}]}"#,
            r#"{"set": [{"path": [0], "value": "x"}]}"#,
            r#"{"add": [{"path": ["content"], "value": "x"}]}"#,
            r#"{"remove": [["content"]]}"#,
        ];
        for edits in blocked {
            assert_eq!(fails(Xml, CEMU, edits).key, PATH_BLOCKED, "{edits}");
        }
        let list = r#"{"add": [{"path": ["content", "a"], "value": [1]}]}"#;
        assert_eq!(fails(Xml, CEMU, list).key, UNSUPPORTED_VALUE);
        // A name that isn't one would write something else
        let name = r#"{"set": [{"path": ["content", "a b=\"c\""], "value": 1}]}"#;
        assert_eq!(fails(Xml, CEMU, name).key, EDIT_FAILED);
        let broken = fails(Xml, "<a>\n<b>\n</a>", r#"{"remove": [["a", "b"]]}"#);
        assert_eq!(broken.key, PARSE_FAILED);
        assert_eq!(broken.params["line"], "3");
        let deep = "<a>".repeat(5000) + &"</a>".repeat(5000);
        let set = r#"{"set": [{"path": ["a", "b"], "value": 1}]}"#;
        assert_eq!(fails(Xml, &deep, set).key, PARSE_FAILED);
    }

    #[test]
    fn reads_values() {
        let paths: Vec<Vec<Segment>> = serde_json::from_str(
            r#"[["content", "fullscreen"], ["content", "Graphic", "@api"], ["content", "Graphic"], ["content", "none"]]"#,
        )
        .unwrap();
        assert_eq!(
            read_values(Xml, CEMU, &paths).unwrap(),
            [Some("false".into()), Some("1".into()), None, None]
        );
    }
}
