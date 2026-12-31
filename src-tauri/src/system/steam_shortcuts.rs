//! Games in the Steam library: non-Steam shortcuts that start an instance
//! through its launch link, as the desktop shortcuts do (see shortcuts.rs).
//!
//! Steam keeps them per account in `userdata/<account>/config/shortcuts.vdf`,
//! in the binary form of its KeyValues, and their pictures in `grid` next to
//! it. Other programs and the player write that file too, so it is only
//! changed when what was read writes back byte for byte, and only the entry
//! holding the instance's link is touched. Steam reads the file when it
//! starts.

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::{
    error::CommandError, launch::compat::vdf, providers::steam::library::steam_roots,
    registry::assets::write_whole,
};

const FAILED: &str = "errors.shortcuts.failed";
const UNSAFE: &str = "errors.shortcuts.unsafe";
const NO_STEAM: &str = "errors.shortcuts.no_steam";
const UNREADABLE: &str = "errors.shortcuts.steam_unreadable";

/// What an account's id starts from in a 64-bit Steam id
const FIRST_ACCOUNT: u64 = 76_561_197_960_265_728;
const MAX_DEPTH: usize = 16;
const MAX_ART_BYTES: usize = 4 * 1024 * 1024;

/// One change at a time: two would each write back what the other changed
static CHANGING: Mutex<()> = Mutex::new(());

/// The game's pictures in the library, as base64-encoded JPEGs
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Art {
    /// 600x900, the game's tile
    portrait: Option<String>,
    /// 920x430, on the home screen
    wide: Option<String>,
    /// 1920x620, behind the game's page
    hero: Option<String>,
}

/// What a shortcut holds
pub struct Entry<'a> {
    pub name: &'a str,
    pub exe: &'a Path,
    pub link: &'a str,
    pub icon: Option<&'a Path>,
}

#[derive(Debug, Clone, PartialEq)]
enum Value {
    Map(Vec<(Vec<u8>, Value)>),
    Text(Vec<u8>),
    Int(u32),
    Long([u8; 8]),
    /// Four bytes of another kind (a float, a color), kept as they are
    Other(u8, [u8; 4]),
}

const END: u8 = 8;

impl Value {
    fn kind(&self) -> u8 {
        match self {
            Value::Map(_) => 0,
            Value::Text(_) => 1,
            Value::Int(_) => 2,
            Value::Long(_) => 7,
            Value::Other(kind, _) => *kind,
        }
    }

    fn get(&self, key: &str) -> Option<&Value> {
        let Value::Map(fields) = self else {
            return None;
        };
        fields
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key.as_bytes()))
            .map(|(_, value)| value)
    }

    fn set(&mut self, key: &str, value: Value) {
        let Value::Map(fields) = self else {
            return;
        };
        match fields
            .iter_mut()
            .find(|(name, _)| name.eq_ignore_ascii_case(key.as_bytes()))
        {
            Some((_, there)) => *there = value,
            None => fields.push((key.into(), value)),
        }
    }

    fn holds(&self, link: &str) -> bool {
        self.get("LaunchOptions") == Some(&text(link))
    }

    fn app_id(&self) -> Option<u32> {
        match self.get("appid") {
            Some(Value::Int(id)) => Some(*id),
            _ => None,
        }
    }
}

fn text(value: &str) -> Value {
    // A NUL would end the value early
    Value::Text(value.bytes().filter(|byte| *byte != 0).collect())
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn bytes<const N: usize>(&mut self) -> Option<[u8; N]> {
        let (head, rest) = self.0.split_first_chunk::<N>()?;
        self.0 = rest;
        Some(*head)
    }

    fn string(&mut self) -> Option<Vec<u8>> {
        let end = self.0.iter().position(|byte| *byte == 0)?;
        let value = self.0[..end].to_vec();
        self.0 = &self.0[end + 1..];
        Some(value)
    }

    fn map(&mut self, depth: usize) -> Option<Value> {
        if depth > MAX_DEPTH {
            return None;
        }
        let mut fields = Vec::new();
        loop {
            let [kind] = self.bytes()?;
            if kind == END {
                return Some(Value::Map(fields));
            }
            let name = self.string()?;
            let value = match kind {
                0 => self.map(depth + 1)?,
                1 => Value::Text(self.string()?),
                2 => Value::Int(u32::from_le_bytes(self.bytes()?)),
                7 => Value::Long(self.bytes()?),
                3 | 4 | 6 => Value::Other(kind, self.bytes()?),
                _ => return None,
            };
            fields.push((name, value));
        }
    }
}

fn write_map(fields: &[(Vec<u8>, Value)], out: &mut Vec<u8>) {
    for (name, value) in fields {
        out.push(value.kind());
        out.extend_from_slice(name);
        out.push(0);
        match value {
            Value::Map(fields) => write_map(fields, out),
            Value::Text(text) => {
                out.extend_from_slice(text);
                out.push(0);
            }
            Value::Int(number) => out.extend_from_slice(&number.to_le_bytes()),
            Value::Long(bytes) => out.extend_from_slice(bytes),
            Value::Other(_, bytes) => out.extend_from_slice(bytes),
        }
    }
    out.push(END);
}

/// The shortcuts of a file, in order
#[derive(Debug, PartialEq)]
struct Shortcuts(Vec<Value>);

impl Shortcuts {
    fn to_bytes(&self) -> Vec<u8> {
        let list = self
            .0
            .iter()
            .enumerate()
            .map(|(index, entry)| (index.to_string().into_bytes(), entry.clone()))
            .collect();
        let mut out = Vec::new();
        write_map(&[(b"shortcuts".to_vec(), Value::Map(list))], &mut out);
        out
    }

    /// Nothing for a file that would not be written back as it is
    fn parse(bytes: &[u8]) -> Option<Self> {
        let Value::Map(root) = Reader(bytes).map(0)? else {
            return None;
        };
        let mut written = Vec::new();
        write_map(&root, &mut written);
        // The entries' numbers may have gaps: they are counted anew
        match root.as_slice() {
            [(name, Value::Map(entries))]
                if name.eq_ignore_ascii_case(b"shortcuts") && written == bytes =>
            {
                Some(Self(
                    entries.iter().map(|(_, entry)| entry.clone()).collect(),
                ))
            }
            _ => None,
        }
    }

    fn read(config: &Path) -> Result<Self, CommandError> {
        let path = config.join("shortcuts.vdf");
        let unreadable =
            || CommandError::new(UNREADABLE).with("path", dunce::simplified(&path).display());
        match fs::read(&path) {
            Ok(bytes) if bytes.is_empty() => Ok(Self(Vec::new())),
            Ok(bytes) => Self::parse(&bytes).ok_or_else(unreadable),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self(Vec::new())),
            Err(_) => Err(unreadable()),
        }
    }

    fn write(&self, config: &Path) -> Result<(), CommandError> {
        write_whole(&config.join("shortcuts.vdf"), &self.to_bytes())
            .map_err(|_| CommandError::new(FAILED))
    }
}

fn quoted(path: &Path) -> String {
    format!("\"{}\"", path.display())
}

/// The id Steam knows the shortcut by: any will do, with the top bit set as
/// in those Steam makes
fn new_app_id(entry: &Entry) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(quoted(entry.exe).as_bytes());
    crc.update(entry.link.as_bytes());
    crc.sum() | 0x8000_0000
}

/// `there` with what the launcher sets in it; what the player changed in
/// Steam, such as the categories, stays
fn filled(there: Option<&Value>, entry: &Entry) -> Value {
    let mut value = there.cloned().unwrap_or_else(|| {
        let mut new = Value::Map(Vec::new());
        new.set("appid", Value::Int(new_app_id(entry)));
        for (key, value) in [
            ("AppName", text("")),
            ("Exe", text("")),
            ("StartDir", text("")),
            ("icon", text("")),
            ("ShortcutPath", text("")),
            ("LaunchOptions", text(entry.link)),
            ("IsHidden", Value::Int(0)),
            ("AllowDesktopConfig", Value::Int(1)),
            ("AllowOverlay", Value::Int(1)),
            ("OpenVR", Value::Int(0)),
            ("Devkit", Value::Int(0)),
            ("DevkitGameID", text("")),
            ("DevkitOverrideAppID", Value::Int(0)),
            ("LastPlayTime", Value::Int(0)),
            ("FlatpakAppID", text("")),
            ("tags", Value::Map(Vec::new())),
        ] {
            new.set(key, value);
        }
        new
    });
    value.set("AppName", text(entry.name));
    value.set("Exe", text(&quoted(entry.exe)));
    value.set(
        "StartDir",
        text(&entry.exe.parent().map(quoted).unwrap_or_default()),
    );
    let icon = entry
        .icon
        .map(|icon| icon.display().to_string())
        .unwrap_or_default();
    value.set("icon", text(&icon));
    value
}

/// The `config` folders of the accounts that used Steam here
fn accounts(root: &Path) -> Vec<(u64, PathBuf)> {
    let Ok(entries) = fs::read_dir(root.join("userdata")) else {
        return Vec::new();
    };
    let mut found: Vec<(u64, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            // 0 is what Steam uses while nobody is signed in
            let id = entry.file_name().to_str()?.parse().ok()?;
            let config = entry.path().join("config");
            (id != 0 && config.is_dir()).then_some((id, config))
        })
        .collect();
    found.sort();
    found
}

/// The account Steam signs in to by itself
fn recent_account(root: &Path) -> Option<u64> {
    let file = fs::read_to_string(root.join("config").join("loginusers.vdf")).ok()?;
    let file = vdf::parse(&file)?;
    file.get("users")?
        .entries()
        .iter()
        .find(|(_, user)| user.get("MostRecent").and_then(|v| v.as_str()) == Some("1"))
        .and_then(|(id, _)| id.parse::<u64>().ok()?.checked_sub(FIRST_ACCOUNT))
}

/// A Steam account, as a backup of its saves says whose they are
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SteamAccount {
    /// The name of its folder in `userdata`
    pub id: String,
    /// What the player goes by in Steam, or the id when it doesn't say
    pub name: String,
}

fn account_name(root: &Path, id: u64) -> Option<String> {
    let file = fs::read_to_string(root.join("config").join("loginusers.vdf")).ok()?;
    let id = id.checked_add(FIRST_ACCOUNT)?.to_string();
    let file = vdf::parse(&file)?;
    let name = file.at(&["users", &id, "PersonaName"])?.as_str()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

/// The account in use, with the folder Steam keeps what games save for it
/// in: the one it signs in to by itself, or the only one there is. None when
/// it can't tell, so nothing goes to another account.
fn account_of(root: &Path) -> Option<(SteamAccount, PathBuf)> {
    let id = recent_account(root).or_else(|| match accounts(root)[..] {
        [(id, _)] => Some(id),
        _ => None,
    })?;
    let name = account_name(root, id).unwrap_or_else(|| id.to_string());
    let id = id.to_string();
    let dir = root.join("userdata").join(&id);
    Some((SteamAccount { id, name }, dir))
}

/// `account_of` the first Steam installation that has one
pub(crate) fn account_in_use() -> Option<(SteamAccount, PathBuf)> {
    installations().iter().find_map(|root| account_of(root))
}

/// Each Steam installation once: on Linux several paths lead to one
fn installations() -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    steam_roots()
        .iter()
        .filter_map(|root| fs::canonicalize(root).ok())
        .filter(|root| seen.insert(root.clone()))
        .collect()
}

fn all_configs() -> Vec<PathBuf> {
    installations()
        .iter()
        .flat_map(|root| accounts(root))
        .map(|(_, config)| config)
        .collect()
}

/// Where a new shortcut goes: the account in use, or every one when Steam
/// doesn't say which that is
fn configs_in_use(root: &Path) -> Vec<PathBuf> {
    let accounts = accounts(root);
    let recent = recent_account(root)
        .and_then(|recent| accounts.iter().find(|(id, _)| *id == recent))
        .map(|(_, config)| vec![config.clone()]);
    recent.unwrap_or_else(|| accounts.into_iter().map(|(_, config)| config).collect())
}

fn decode_art(art: &Art) -> Result<Vec<(&'static str, Vec<u8>)>, CommandError> {
    [("p", &art.portrait), ("", &art.wide), ("_hero", &art.hero)]
        .into_iter()
        .filter_map(|(suffix, picture)| Some((suffix, picture.as_ref()?)))
        .map(|(suffix, picture)| {
            base64::engine::general_purpose::STANDARD
                .decode(picture)
                .ok()
                .filter(|bytes| bytes.len() <= MAX_ART_BYTES && bytes.starts_with(b"\xff\xd8\xff"))
                .map(|bytes| (suffix, bytes))
                .ok_or_else(|| CommandError::new(UNSAFE))
        })
        .collect()
}

/// Puts the pictures in place, but not over ones the player picked in Steam,
/// which it keeps as PNGs. The shortcut works without them, so one that can't
/// be written is left out.
fn write_art(config: &Path, app_id: u32, art: &[(&str, Vec<u8>)]) {
    let grid = config.join("grid");
    if art.is_empty() || fs::create_dir_all(&grid).is_err() {
        return;
    }
    for (suffix, bytes) in art {
        if grid.join(format!("{app_id}{suffix}.png")).exists() {
            continue;
        }
        if let Err(error) = write_whole(&grid.join(format!("{app_id}{suffix}.jpg")), bytes) {
            eprintln!("A picture for Steam could not be written: {error}");
        }
    }
}

fn add_to(config: &Path, entry: &Entry, art: &[(&str, Vec<u8>)]) -> Result<(), CommandError> {
    let mut shortcuts = Shortcuts::read(config)?;
    let at = shortcuts.0.iter().position(|there| there.holds(entry.link));
    let new = filled(at.map(|at| &shortcuts.0[at]), entry);
    let app_id = new.app_id();
    match at {
        Some(at) => shortcuts.0[at] = new,
        None => shortcuts.0.push(new),
    }
    shortcuts.write(config)?;
    if let Some(app_id) = app_id {
        write_art(config, app_id, art);
    }
    Ok(())
}

fn remove_from(config: &Path, link: &str) -> Result<(), CommandError> {
    // Most accounts have none of ours: a file that can't be read is only in
    // the way when it holds the link
    let path = config.join("shortcuts.vdf");
    let there = fs::read(&path).unwrap_or_default();
    if !there
        .windows(link.len())
        .any(|window| window == link.as_bytes())
    {
        return Ok(());
    }
    let mut shortcuts = Shortcuts::read(config)?;
    let (gone, kept): (Vec<_>, Vec<_>) =
        shortcuts.0.into_iter().partition(|entry| entry.holds(link));
    if gone.is_empty() {
        return Ok(());
    }
    shortcuts = Shortcuts(kept);
    shortcuts.write(config)?;
    for app_id in gone.iter().filter_map(Value::app_id) {
        for suffix in ["p", "", "_hero"] {
            let _ = fs::remove_file(config.join("grid").join(format!("{app_id}{suffix}.jpg")));
        }
    }
    Ok(())
}

/// Adds the shortcut, or sets the one there is to the current name and
/// picture
pub fn add(entry: &Entry, art: &Art) -> Result<(), CommandError> {
    let art = decode_art(art)?;
    let configs: Vec<PathBuf> = installations()
        .iter()
        .flat_map(|root| configs_in_use(root))
        .collect();
    if configs.is_empty() {
        return Err(NO_STEAM.into());
    }
    let _changing = CHANGING.lock().unwrap_or_else(|err| err.into_inner());
    configs
        .iter()
        .try_for_each(|config| add_to(config, entry, &art))
}

pub fn has(link: &str) -> bool {
    all_configs().iter().any(|config| {
        Shortcuts::read(config).is_ok_and(|list| list.0.iter().any(|entry| entry.holds(link)))
    })
}

/// Removes the shortcut from every account
pub fn remove(link: &str) -> Result<(), CommandError> {
    let _changing = CHANGING.lock().unwrap_or_else(|err| err.into_inner());
    all_configs()
        .iter()
        .try_for_each(|config| remove_from(config, link))
}

/// Whether there is a Steam library to add games to
#[tauri::command]
pub fn steam_shortcuts_ready() -> bool {
    !all_configs().is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    const LINK: &str = "launchleg://apps/a/instances/b/launch";

    fn entry(name: &str) -> Entry<'_> {
        Entry {
            name,
            exe: Path::new("/opt/Launch Leg/launchleg"),
            link: LINK,
            icon: None,
        }
    }

    /// Another program's shortcut, with a field of a kind of its own
    fn theirs() -> Value {
        Value::Map(vec![
            (b"appid".to_vec(), Value::Int(7)),
            (b"appname".to_vec(), text("Theirs")),
            (b"LaunchOptions".to_vec(), text("--x")),
            (b"Scale".to_vec(), Value::Other(3, [0, 0, 128, 63])),
            (
                b"tags".to_vec(),
                Value::Map(vec![(b"0".to_vec(), text("Mine"))]),
            ),
        ])
    }

    #[test]
    fn a_file_reads_and_writes_the_same() {
        let bytes = b"\0shortcuts\0\0\x30\0\x02appid\0\x01\0\0\x80\x01AppName\0G\xc5\x82\0\0tags\0\x08\x08\x08\x08";
        let read = Shortcuts::parse(bytes).unwrap();
        assert_eq!(read.0[0].app_id(), Some(0x8000_0001));
        assert_eq!(read.to_bytes(), bytes);
        // Cut short, something after the end, a kind not known
        assert!(Shortcuts::parse(&bytes[..bytes.len() - 2]).is_none());
        assert!(Shortcuts::parse(&[bytes.as_slice(), b"x"].concat()).is_none());
        assert!(Shortcuts::parse(b"\0shortcuts\0\x05a\0b\0\x08\x08").is_none());
        assert_eq!(
            Shortcuts(Vec::new()).to_bytes(),
            b"\0shortcuts\0\x08\x08".to_vec()
        );
    }

    #[test]
    fn adds_updates_and_removes_only_its_own() {
        let config = scratch("steam-shortcuts");
        Shortcuts(vec![theirs()]).write(&config).unwrap();
        let art = [("p", b"\xff\xd8\xff".to_vec())];
        add_to(&config, &entry("Game"), &art).unwrap();
        let mut list = Shortcuts::read(&config).unwrap();
        assert_eq!(list.0.len(), 2);
        assert_eq!(list.0[0], theirs());
        assert_eq!(
            list.0[1].get("exe"),
            Some(&text("\"/opt/Launch Leg/launchleg\""))
        );
        let id = list.0[1].app_id().unwrap();
        let picture = config.join("grid").join(format!("{id}p.jpg"));
        assert!(picture.is_file());

        // What the player set in Steam stays
        list.0[1].set("IsHidden", Value::Int(1));
        list.write(&config).unwrap();
        add_to(&config, &entry("Renamed"), &[]).unwrap();
        let list = Shortcuts::read(&config).unwrap();
        assert_eq!(list.0.len(), 2);
        assert_eq!(list.0[1].get("AppName"), Some(&text("Renamed")));
        assert_eq!(list.0[1].get("IsHidden"), Some(&Value::Int(1)));
        assert_eq!(list.0[1].app_id(), Some(id));

        remove_from(&config, LINK).unwrap();
        assert_eq!(Shortcuts::read(&config).unwrap().0, [theirs()]);
        assert!(!picture.exists());
        fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn a_file_it_cannot_read_is_left_alone() {
        let config = scratch("steam-shortcuts-broken");
        let path = config.join("shortcuts.vdf");
        fs::write(&path, "not binary").unwrap();
        assert_eq!(
            add_to(&config, &entry("Game"), &[]).unwrap_err().key,
            UNREADABLE
        );
        assert!(remove_from(&config, LINK).is_ok());
        assert_eq!(fs::read_to_string(&path).unwrap(), "not binary");
        fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn goes_to_the_account_in_use() {
        let root = scratch("steam-accounts");
        for id in ["0", "11", "22", "ac"] {
            fs::create_dir_all(root.join("userdata").join(id).join("config")).unwrap();
        }
        let config = |id: &str| root.join("userdata").join(id).join("config");
        assert_eq!(configs_in_use(&root), [config("11"), config("22")]);
        assert_eq!(account_of(&root), None);
        fs::create_dir_all(root.join("config")).unwrap();
        fs::write(
            root.join("config/loginusers.vdf"),
            format!(
                "\"users\" {{ \"{}\" {{ \"MostRecent\" \"0\" }} \"{}\" {{ \"PersonaName\" \"Player\" \"MostRecent\" \"1\" }} }}",
                FIRST_ACCOUNT + 11,
                FIRST_ACCOUNT + 22
            ),
        )
        .unwrap();
        assert_eq!(configs_in_use(&root), [config("22")]);
        let account = |id: &str, name: &str| {
            let (id, name) = (id.to_string(), name.to_string());
            let dir = root.join("userdata").join(&id);
            Some((SteamAccount { id, name }, dir))
        };
        assert_eq!(account_of(&root), account("22", "Player"));
        fs::remove_file(root.join("config/loginusers.vdf")).unwrap();
        fs::remove_dir_all(root.join("userdata/22")).unwrap();
        assert_eq!(account_of(&root), account("11", "11"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn takes_only_jpegs() {
        let encode = |bytes: &[u8]| Some(base64::engine::general_purpose::STANDARD.encode(bytes));
        let art = |bytes: &[u8]| Art {
            hero: encode(bytes),
            ..Art::default()
        };
        assert_eq!(decode_art(&art(b"\xff\xd8\xff\xe0")).unwrap()[0].0, "_hero");
        assert!(decode_art(&art(b"MZ")).is_err());
        assert!(decode_art(&Art::default()).unwrap().is_empty());
    }
}
