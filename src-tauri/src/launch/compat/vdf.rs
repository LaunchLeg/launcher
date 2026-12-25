//! A small reader for Valve's KeyValues text format (`.vdf`, `.acf`).
//!
//! Only what Steam's own files need: quoted or bare tokens, `{ }` blocks,
//! `//` comments and backslash escapes. `[$WIN32]`-style conditions after a
//! value are skipped. Keys are compared without regard to case, as Steam does.

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Str(String),
    Obj(Vec<(String, Value)>),
}

impl Value {
    /// The value of the first `key` in this block, case-insensitively
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Obj(pairs) => pairs
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(key))
                .map(|(_, value)| value),
            Value::Str(_) => None,
        }
    }

    /// Follows a path of keys
    pub fn at(&self, path: &[&str]) -> Option<&Value> {
        path.iter().try_fold(self, |value, key| value.get(key))
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(text) => Some(text),
            Value::Obj(_) => None,
        }
    }

    pub fn entries(&self) -> &[(String, Value)] {
        match self {
            Value::Obj(pairs) => pairs,
            Value::Str(_) => &[],
        }
    }
}

#[derive(Debug, PartialEq)]
enum Token {
    Text(String),
    Open,
    Close,
}

fn tokenize(text: &str) -> Option<Vec<Token>> {
    let mut tokens = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(&c) = chars.peek() {
        match c {
            c if c.is_whitespace() => {
                chars.next();
            }
            '{' => {
                chars.next();
                tokens.push(Token::Open);
            }
            '}' => {
                chars.next();
                tokens.push(Token::Close);
            }
            '/' => {
                chars.next();
                if chars.peek() == Some(&'/') {
                    for c in chars.by_ref() {
                        if c == '\n' {
                            break;
                        }
                    }
                } else {
                    // A lone slash starts a bare token
                    let mut token = String::from('/');
                    while let Some(&c) = chars.peek() {
                        if c.is_whitespace() || matches!(c, '{' | '}' | '"') {
                            break;
                        }
                        token.push(c);
                        chars.next();
                    }
                    tokens.push(Token::Text(token));
                }
            }
            '[' => {
                // A platform condition such as [$WIN32]: not a value
                for c in chars.by_ref() {
                    if c == ']' {
                        break;
                    }
                }
            }
            '"' => {
                chars.next();
                let mut token = String::new();
                let mut closed = false;
                while let Some(c) = chars.next() {
                    match c {
                        '"' => {
                            closed = true;
                            break;
                        }
                        '\\' => match chars.next() {
                            Some('n') => token.push('\n'),
                            Some('t') => token.push('\t'),
                            Some(other) => token.push(other),
                            None => return None,
                        },
                        other => token.push(other),
                    }
                }
                if !closed {
                    return None;
                }
                tokens.push(Token::Text(token));
            }
            _ => {
                let mut token = String::new();
                while let Some(&c) = chars.peek() {
                    if c.is_whitespace() || matches!(c, '{' | '}' | '"') {
                        break;
                    }
                    token.push(c);
                    chars.next();
                }
                tokens.push(Token::Text(token));
            }
        }
    }
    Some(tokens)
}

fn parse_pairs(
    tokens: &mut std::iter::Peekable<std::vec::IntoIter<Token>>,
    nested: bool,
) -> Option<Vec<(String, Value)>> {
    let mut pairs = Vec::new();
    loop {
        match tokens.next() {
            None => return (!nested).then_some(pairs),
            Some(Token::Close) => return nested.then_some(pairs),
            Some(Token::Open) => return None,
            Some(Token::Text(key)) => {
                let value = match tokens.next()? {
                    Token::Text(text) => Value::Str(text),
                    Token::Open => Value::Obj(parse_pairs(tokens, true)?),
                    Token::Close => return None,
                };
                pairs.push((key, value));
            }
        }
    }
}

/// The whole file as one block, `None` when it is not valid KeyValues
pub fn parse(text: &str) -> Option<Value> {
    let mut tokens = tokenize(text)?.into_iter().peekable();
    parse_pairs(&mut tokens, false).map(Value::Obj)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_library_folders() {
        let text = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"/home/user/.local/share/Steam"
		"label"		""
		"apps"
		{
			"228980"		"510893442"
		}
	}
	"1"
	{
		"path"		"/mnt/games/SteamLibrary"
	}
}"#;
        let root = parse(text).unwrap();
        let folders = root.get("LibraryFolders").unwrap();
        let paths: Vec<&str> = folders
            .entries()
            .iter()
            .filter_map(|(_, folder)| folder.get("path")?.as_str())
            .collect();
        assert_eq!(
            paths,
            ["/home/user/.local/share/Steam", "/mnt/games/SteamLibrary"]
        );
    }

    #[test]
    fn reads_compatibility_tool_with_comments() {
        let text = r#"
"compatibilitytools"
{
  "compat_tools"
  {
    "GE-Proton10-25" // Internal name of this tool
    {
      // Can register this tool with Steam in two ways
      "install_path" "."
      "display_name" "GE-Proton10-25"
      "from_oslist"  "windows"
      "to_oslist"    "linux"
    }
  }
}"#;
        let root = parse(text).unwrap();
        let tools = root.at(&["compatibilitytools", "compat_tools"]).unwrap();
        let (name, tool) = &tools.entries()[0];
        assert_eq!(name, "GE-Proton10-25");
        assert_eq!(
            tool.get("display_name").and_then(Value::as_str),
            Some("GE-Proton10-25")
        );
    }

    #[test]
    fn reads_tool_manifest_and_bare_tokens() {
        let text = "\"manifest\"\n{\n  \"version\" \"2\"\n  \"commandline\" \"/proton %verb%\"\n  require_tool_appid 1628350\n}";
        let root = parse(text).unwrap();
        let manifest = root.get("manifest").unwrap();
        assert_eq!(
            manifest.get("commandline").and_then(Value::as_str),
            Some("/proton %verb%")
        );
        assert_eq!(
            manifest.get("require_tool_appid").and_then(Value::as_str),
            Some("1628350")
        );
    }

    #[test]
    fn handles_escapes_and_conditions() {
        let root = parse(r#""a" { "b" "say \"hi\"\\" [$WIN32] "c" "d" }"#).unwrap();
        let block = root.get("a").unwrap();
        assert_eq!(block.get("b").and_then(Value::as_str), Some(r#"say "hi"\"#));
        assert_eq!(block.get("c").and_then(Value::as_str), Some("d"));
    }

    #[test]
    fn rejects_broken_files() {
        assert!(parse(r#""a" { "b" "c""#).is_none());
        assert!(parse(r#""a" "unterminated"#).is_none());
        assert!(parse(r#""a" }"#).is_none());
        assert!(parse(r#""a""#).is_none());
    }
}
