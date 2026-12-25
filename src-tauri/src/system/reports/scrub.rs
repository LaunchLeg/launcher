//! Takes what could say who the user is out of an error report before it is
//! sent, and out of the logs and reports the user hands on: the home folder and user name in paths, Steam accounts, the
//! computer's name, emails, tokens and passwords, and what follows a `?` in
//! an address. Every text in the event goes through it, whichever field it is
//! in, so a field added later is covered too.

use std::path::Path;
use std::sync::{LazyLock, RwLock};

use regex::{Captures, NoExpand, Regex};
use sentry::protocol::{Breadcrumb, Event};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

const REMOVED: &str = "[removed]";
/// A path separator: one or more slashes, as escaped text doubles them, or
/// one encoded in an address
const SEPARATOR: &str = r"(?:[\\/]+|%5C|%2F)";

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a fixed pattern")
}

/// Patterns that need nothing known about this computer, with what replaces
/// them, in the order they apply
static RULES: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
    let s = SEPARATOR;
    [
        // Headers whole, as their value may hold spaces
        (
            r#"(?i)\b((?:proxy-)?authorization|(?:set-)?cookie)(\\?["']?\s*[:=]\s*\\?["']?)[^\r\n"']+"#.to_string(),
            "$1$2[removed]",
        ),
        (r"(?i)\b(bearer)\s+[\w.~+/=-]{8,}".into(), "$1 [removed]"),
        // JSON Web Tokens, which Steam's sessions are
        (r"eyJ[\w-]{8,}(?:\.[\w-]+){1,2}".into(), REMOVED),
        (r"\b(?:gh[a-z]_|github_pat_|glpat-)[\w-]{16,}".into(), REMOVED),
        // Addresses: the sign-in in them, and what follows ? or #
        (r"(://)[^\s/@]+@".into(), "$1"),
        (r#"(?i)\bmagnet:\?[^\s"'<>]*"#.into(), "magnet:"),
        (
            r#"(?i)\b([a-z][a-z0-9+.-]*://[^\s?#"'<>`]*)[?#][^\s"'<>`)]*"#.into(),
            "$1",
        ),
        // Any other user's home folder. A name with spaces is known only by
        // the separator after it
        (
            format!(
                r#"(?i)\b[a-z](?::|%3A){s}(?:Users|Documents and Settings){s}(?:[^\\/:*?"<>|\r\n]{{1,64}}?({s})|[^\s\\/:*?"<>|]+)"#
            ),
            "~$1",
        ),
        (
            r#"(?i)(?:/var)?(?:/|%2F)(?:home|Users)(?:/|%2F)(?:[^\\/:*?"<>|\r\n]{1,64}?(/|%2F)|[^\s\\/:*?"<>|]+)"#.into(),
            "~$1",
        ),
        // Steam's number of an account
        (r"\b7656119\d{10}\b".into(), "[steam id]"),
        (
            r"(?i)[\w.+-]+(?:@|%40)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b".into(),
            "[email]",
        ),
        (
            r#"(?i)\b([\w-]*(?:token|password|passwd|secret|api[_-]?key|credential)[\w-]*)(\\?["']?\s*[:=]\s*\\?["']?)[^\s"',;&}\\]+"#.into(),
            "$1$2[removed]",
        ),
        // The same as an argument with its value after it, in a command line
        // or a list of them
        (
            r#"(?i)((?:^|[\s"',\[])--?[\w-]*(?:token|password|passwd|secret|api[_-]?key|credential)["']?(?:\s*,\s*|\s+)["']?)[^\s"',\]-][^\s"',\]]*"#.into(),
            "$1[removed]",
        ),
    ]
    .into_iter()
    .map(|(pattern, with)| (regex(&pattern), with))
    .collect()
});

/// Names of values left out whole
static PRIVATE_KEY: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"(?i)token|password|passwd|secret|api[_-]?key|credential|authorization|cookie|query|^(?:account(?:[_-]?name)?|user(?:[_-]?name)?|persona[_-]?name|steam[_-]?id|e-?mail|ip(?:[_-]?address)?|host(?:[_-]?name)?|server[_-]?name)$",
    )
});

pub struct Scrubber {
    home: Option<Regex>,
    /// The user name as a folder outside the home folder
    user: Option<Regex>,
    names: RwLock<Vec<(String, Regex, &'static str)>>,
}

/// Percent-encoded as in an address, for text that isn't
fn encoded(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                char::from(byte).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

/// Matches the home folder however a path is written: with either slash,
/// doubled ones, or encoded in an address. Case doesn't count. The character
/// after it is the group, so /home/gabe is not found in /home/gabelogan.
fn home_pattern(home: &str) -> Option<Regex> {
    let parts: Vec<String> = home
        .split(['/', '\\'])
        // The \\?\ before a long Windows path
        .filter(|part| !part.is_empty() && *part != "?")
        .map(|part| {
            let (plain, encoded) = (regex::escape(part), regex::escape(&encoded(part)));
            format!("(?:{plain}|{encoded})")
        })
        .collect();
    // A drive or / alone would match every path
    let drive = home.contains(':');
    if parts.len() < if drive { 2 } else { 1 } {
        return None;
    }
    let start = if drive { r"\b" } else { r"(?:[\\/]|%2F)" };
    Regex::new(&format!(r"(?i){start}{}($|[^\w.-])", parts.join(SEPARATOR))).ok()
}

impl Scrubber {
    pub fn new(home: Option<&Path>, user: Option<&str>, host: Option<&str>) -> Self {
        let user = user.filter(|user| !user.is_empty()).and_then(|user| {
            let (plain, encoded) = (regex::escape(user), regex::escape(&encoded(user)));
            Regex::new(&format!(
                r#"(?i)({SEPARATOR})(?:{plain}|{encoded})($|[\\/\s"']|%5C|%2F)"#
            ))
            .ok()
        });
        let scrubber = Self {
            home: home.and_then(|home| home_pattern(&home.to_string_lossy())),
            user,
            names: RwLock::default(),
        };
        if let Some(host) = host {
            scrubber.hide(host, "[computer]");
        }
        scrubber
    }

    pub fn for_this_computer() -> Self {
        let home = dirs::home_dir();
        let user = std::env::var("USERNAME")
            .or_else(|_| std::env::var("USER"))
            .ok();
        Self::new(
            home.as_deref(),
            user.as_deref(),
            sysinfo::System::host_name().ok().as_deref(),
        )
    }

    /// Replaces a name wherever it stands as a word of its own. Ones under 3
    /// characters are left: Steam has none, and they'd match everywhere.
    pub fn hide(&self, name: &str, with: &'static str) {
        if name.chars().count() < 3 {
            return;
        }
        let mut names = self.names.write().unwrap_or_else(|err| err.into_inner());
        if names.iter().any(|(known, ..)| known == name) {
            return;
        }
        if let Ok(pattern) = Regex::new(&format!(r"(?i)\b{}\b", regex::escape(name))) {
            names.push((name.to_string(), pattern, with));
        }
    }

    pub fn text(&self, text: &str) -> String {
        let mut text = text.to_string();
        if let Some(home) = &self.home {
            text = home
                .replace_all(&text, |found: &Captures| format!("~{}", &found[1]))
                .into_owned();
        }
        for (pattern, with) in RULES.iter() {
            text = pattern.replace_all(&text, *with).into_owned();
        }
        if let Some(user) = &self.user {
            text = user.replace_all(&text, "$1[user]$2").into_owned();
        }
        for (_, pattern, with) in self
            .names
            .read()
            .unwrap_or_else(|err| err.into_inner())
            .iter()
        {
            text = pattern.replace_all(&text, NoExpand(with)).into_owned();
        }
        text
    }

    /// Every text in a value, and private values by their name
    fn value(&self, value: &mut Value) {
        match value {
            Value::String(text) => *text = self.text(text),
            Value::Array(items) => items.iter_mut().for_each(|item| self.value(item)),
            Value::Object(fields) => {
                for (key, value) in fields.iter_mut() {
                    if PRIVATE_KEY.is_match(key) && !value.is_null() {
                        *value = Value::String(REMOVED.into());
                    } else {
                        self.value(value);
                    }
                }
            }
            _ => {}
        }
    }

    /// A value for the player's own report (`bundle`), cleaned the same way
    pub fn json(&self, mut value: Value) -> Value {
        self.value(&mut value);
        value
    }

    /// `value` with its texts cleaned; None when it can't be, so it isn't sent
    fn cleaned<T: Serialize + DeserializeOwned>(&self, value: &T) -> Option<T> {
        let mut json = serde_json::to_value(value).ok()?;
        self.value(&mut json);
        serde_json::from_value(json)
            .inspect_err(|err| eprintln!("An error report could not be cleaned: {err}"))
            .ok()
    }

    pub fn event(&self, mut event: Event<'static>) -> Option<Event<'static>> {
        event.server_name = None;
        event.user = None;
        // Of the page's request only its address, and that has to stay one
        event.request = event
            .request
            .take()
            .map(|request| sentry::protocol::Request {
                url: request
                    .url
                    .and_then(|url| self.text(url.as_str()).parse().ok()),
                ..Default::default()
            });
        self.cleaned(&event)
    }

    pub fn breadcrumb(&self, breadcrumb: Breadcrumb) -> Option<Breadcrumb> {
        self.cleaned(&breadcrumb)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sentry::protocol::{Context, Exception, Frame, Request, Stacktrace, User};
    use serde_json::json;

    fn windows() -> Scrubber {
        Scrubber::new(
            Some(Path::new(r"C:\Users\Gabe N")),
            Some("Gabe N"),
            Some("DESKTOP-GABE"),
        )
    }

    fn linux() -> Scrubber {
        Scrubber::new(Some(Path::new("/home/gabe")), Some("gabe"), Some("deck"))
    }

    fn check(scrubber: &Scrubber, cases: &[(&str, &str)]) {
        for (text, expected) in cases {
            assert_eq!(&scrubber.text(text), expected, "{text}");
        }
    }

    #[test]
    fn hides_the_home_folder_and_user_name() {
        check(
            &windows(),
            &[
                (r"C:\Users\Gabe N\Games\x.exe", r"~\Games\x.exe"),
                (r"\\?\C:\Users\Gabe N\Games", r"\\?\~\Games"),
                (
                    r#"{"dir":"c:\\users\\gabe n\\Games"}"#,
                    r#"{"dir":"~\\Games"}"#,
                ),
                ("file:///C:/Users/Gabe%20N/x.js:1:2", "file:///~/x.js:1:2"),
                (
                    "http://asset.localhost/C%3A%5CUsers%5CGabe%20N%5Cicon.png",
                    "http://asset.localhost/~%5Cicon.png",
                ),
                ("no access to C:\\Users\\Gabe N", "no access to ~"),
                // Another user's, one that starts alike, and a short name
                (r"C:\Users\Gabe Newell\x", r"~\x"),
                (r"D:\Users\ann\x and C:\Users\GABEN~1\y", r"~\x and ~\y"),
                (r"D:\Gabe N\Games\x.exe", r"D:\[user]\Games\x.exe"),
                (r"D:\Games\Half-Life\hl.exe", r"D:\Games\Half-Life\hl.exe"),
            ],
        );
        check(
            &linux(),
            &[
                (
                    "open /home/gabe/.config/x: denied",
                    "open ~/.config/x: denied",
                ),
                ("/home/gabelogan/x", "~/x"),
                ("/var/home/ann/x", "~/x"),
                ("cwd is /home/gabe", "cwd is ~"),
                ("/run/media/gabe/SD/x", "/run/media/[user]/SD/x"),
                ("/usr/lib/libc.so.6", "/usr/lib/libc.so.6"),
            ],
        );
    }

    #[test]
    fn hides_accounts_and_the_computer() {
        let scrubber = windows();
        scrubber.hide("gordon_f", "[account]");
        scrubber.hide("gordon_f", "[account]");
        scrubber.hide("ab", "[account]");
        check(
            &scrubber,
            &[
                (
                    "Gordon_F (76561197960287930) is not signed in",
                    "[account] ([steam id]) is not signed in",
                ),
                ("gordon_freeman about", "gordon_freeman about"),
                ("no route to desktop-gabe", "no route to [computer]"),
                ("mail gordon.f+x@mail.example.com now", "mail [email] now"),
            ],
        );
    }

    #[test]
    fn hides_tokens_and_what_addresses_ask_for() {
        let token = "eyJ0eXAiOiJKV1QiLCJhbGciOiJFZERTQSJ9.eyJpc3MiOiJzdGVhbSJ9.c2ln-_bmF0";
        let scrubber = linux();
        check(
            &scrubber,
            &[
                (
                    &format!("logon with {token} failed"),
                    "logon with [removed] failed",
                ),
                (
                    &format!("76561197960287930%7C%7C{token}"),
                    "[steam id]%7C%7C[removed]",
                ),
                (
                    "Authorization: Bearer abc.def ghi",
                    "Authorization: [removed]",
                ),
                ("sent bearer abcdefgh1234", "sent bearer [removed]"),
                (
                    r#"{"refresh_token":"abc","n":1}"#,
                    r#"{"refresh_token":"[removed]","n":1}"#,
                ),
                (r#"{\"password\":\"a\"}"#, r#"{\"password\":\"[removed]\"}"#),
                ("api_key=12, x=3", "api_key=[removed], x=3"),
                (
                    r#"["g.exe","-password","a b","--accessToken","x1","-w"]"#,
                    r#"["g.exe","-password","[removed] b","--accessToken","[removed]","-w"]"#,
                ),
                ("g.exe -token abc -w 3", "g.exe -token [removed] -w 3"),
                ("g.exe --no-password -w 3", "g.exe --no-password -w 3"),
                (
                    "GET https://u:p@cdn.example.com/a/b.zip?sig=1&e=2#f failed",
                    "GET https://cdn.example.com/a/b.zip failed",
                ),
                (
                    "launchleg://registries/add?url=https://x.example.com/r.json",
                    "launchleg://registries/add",
                ),
                ("magnet:?xt=urn:btih:abc&dn=x", "magnet:"),
                // Nothing private in these
                (
                    "errors.token_store.load_failed",
                    "errors.token_store.load_failed",
                ),
                (
                    "Unexpected token '<' in JSON",
                    "Unexpected token '<' in JSON",
                ),
                ("react@19.0.0", "react@19.0.0"),
                (
                    "x@http://tauri.localhost/assets/index-a1.js:1:200",
                    "x@http://tauri.localhost/assets/index-a1.js:1:200",
                ),
            ],
        );
    }

    #[test]
    fn cleans_every_field_of_an_event_and_keeps_the_rest() {
        let mut event = Event {
            message: Some("in /home/gabe/x".into()),
            server_name: Some("deck".into()),
            user: Some(User {
                username: Some("gabe".into()),
                ..Default::default()
            }),
            request: Some(Request {
                url: Some("http://tauri.localhost/apps/x?token=1".parse().unwrap()),
                headers: [("Referer".to_string(), "/home/gabe".to_string())].into(),
                query_string: Some("token=1".into()),
                ..Default::default()
            }),
            exception: vec![Exception {
                ty: "Error".into(),
                value: Some("gabe@example.com".into()),
                stacktrace: Some(Stacktrace {
                    frames: vec![Frame {
                        abs_path: Some("/home/gabe/src/main.rs".into()),
                        function: Some("run".into()),
                        lineno: Some(7),
                        instruction_addr: Some(0x7f00_1234_5678u64.into()),
                        ..Default::default()
                    }],
                    ..Default::default()
                }),
                ..Default::default()
            }]
            .into(),
            ..Default::default()
        };
        event.extra.insert(
            "arguments".into(),
            json!([{ "account": "gordon", "path": "/home/gabe/y", "size": 3 }]),
        );
        event.contexts.insert(
            "os".into(),
            Context::Os(Box::new(sentry::protocol::OsContext {
                name: Some("Linux".into()),
                ..Default::default()
            })),
        );
        event.breadcrumbs = vec![Breadcrumb {
            message: Some("open /home/gabe".into()),
            data: [("http.query".to_string(), json!("?a=1"))].into(),
            ..Default::default()
        }]
        .into();
        let (id, time) = (event.event_id, event.timestamp);

        let sent = linux().event(event).unwrap();
        assert_eq!(sent.message.as_deref(), Some("in ~/x"));
        assert!(sent.server_name.is_none() && sent.user.is_none());
        let request = sent.request.as_ref().unwrap();
        assert_eq!(
            request.url.as_ref().unwrap().as_str(),
            "http://tauri.localhost/apps/x"
        );
        assert!(request.headers.is_empty() && request.query_string.is_none());
        let exception = &sent.exception.values[0];
        assert_eq!(exception.value.as_deref(), Some("[email]"));
        let frame = &exception.stacktrace.as_ref().unwrap().frames[0];
        assert_eq!(frame.abs_path.as_deref(), Some("~/src/main.rs"));
        assert_eq!(frame.function.as_deref(), Some("run"));
        assert_eq!(frame.lineno, Some(7));
        assert_eq!(frame.instruction_addr, Some(0x7f00_1234_5678u64.into()));
        assert_eq!(
            sent.extra["arguments"],
            json!([{ "account": "[removed]", "path": "~/y", "size": 3 }])
        );
        assert!(
            matches!(&sent.contexts["os"], Context::Os(os) if os.name.as_deref() == Some("Linux"))
        );
        let breadcrumb = &sent.breadcrumbs.values[0];
        assert_eq!(breadcrumb.message.as_deref(), Some("open ~"));
        assert_eq!(breadcrumb.data["http.query"], json!("[removed]"));
        assert_eq!(sent.event_id, id);
        let apart = sent
            .timestamp
            .duration_since(time)
            .unwrap_or_else(|err| err.duration());
        assert!(apart.as_millis() < 10);
    }
}
