//! Finding Proton builds: Steam's own, custom ones such as GE-Proton in
//! `compatibilitytools.d` (native, Flatpak and Snap Steam, system-wide, other
//! launchers' folders) and any folder the user picks.
//!
//! Everything here takes the home folder and system folders as arguments, so
//! the tests can build fake layouts in a temporary folder on any system.

use std::{
    cmp::Ordering,
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;

use super::vdf::{self, Value};

/// Where a Proton build was found
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolSource {
    /// A Steam library's `steamapps/common`: Valve's own builds
    Steam,
    /// A Steam installation's `compatibilitytools.d`
    Compatibilitytools,
    /// `/usr/share/steam/compatibilitytools.d` and the like
    System,
    Heroic,
    Lutris,
    /// A folder the user picked
    Custom,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    pub name: String,
    /// The folder holding the `proton` script
    pub path: PathBuf,
    pub source: ToolSource,
    /// Whether it has a `toolmanifest.vdf`, which umu needs
    pub has_manifest: bool,
}

/// Steam installations under a home folder, in the order Steam's own
/// `~/.steam` links are tried first.
pub fn steam_root_candidates(home: &Path) -> Vec<PathBuf> {
    [
        ".steam/steam",
        ".steam/root",
        ".local/share/Steam",
        ".var/app/com.valvesoftware.Steam/data/Steam",
        ".var/app/com.valvesoftware.Steam/.local/share/Steam",
        "snap/steam/common/.local/share/Steam",
        "snap/steam/common/.steam/steam",
    ]
    .iter()
    .map(|relative| home.join(relative))
    .collect()
}

/// The canonical path, or the path itself when it cannot be resolved
fn canonical(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Existing paths, each once (by where they really lead), in order
fn existing_unique(paths: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|path| path.is_dir())
        .filter(|path| seen.insert(canonical(path)))
        .collect()
}

/// Steam installations that exist under a home folder
pub fn steam_roots(home: &Path) -> Vec<PathBuf> {
    existing_unique(steam_root_candidates(home))
}

/// The Steam client folder Proton is told about. `~/.steam/steam` comes
/// first, as before, since Proton records the value in each prefix. Empty
/// when there is no Steam: Proton runs without it.
pub fn steam_client_dir(home: &Path) -> String {
    steam_root_candidates(home)
        .into_iter()
        .find(|path| path.is_dir())
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Every Steam library of an installation: the installation itself and the
/// folders listed in `steamapps/libraryfolders.vdf`.
pub fn library_folders(steam_root: &Path) -> Vec<PathBuf> {
    let mut folders = vec![steam_root.to_path_buf()];
    let file = steam_root.join("steamapps").join("libraryfolders.vdf");
    if let Some(root) = fs::read_to_string(file)
        .ok()
        .and_then(|text| vdf::parse(&text))
    {
        let list = root
            .get("libraryfolders")
            .or_else(|| root.get("LibraryFolders"));
        for (_, entry) in list.map(Value::entries).unwrap_or_default() {
            // Current format: a block with "path"; the old one: the path itself
            let path = entry.get("path").and_then(Value::as_str).or(entry.as_str());
            if let Some(path) = path.filter(|path| Path::new(path).is_absolute()) {
                folders.push(PathBuf::from(path));
            }
        }
    }
    existing_unique(folders)
}

/// Whether a folder holds a Proton build
pub fn is_tool(dir: &Path) -> bool {
    is_regular_file(&dir.join("proton"))
}

fn is_regular_file(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.is_file())
}

/// The name `compatibilitytool.vdf` gives the build, if any
fn display_name(dir: &Path) -> Option<String> {
    let text = fs::read_to_string(dir.join("compatibilitytool.vdf")).ok()?;
    let root = vdf::parse(&text)?;
    let tools = root.at(&["compatibilitytools", "compat_tools"])?;
    tools.entries().iter().find_map(|(internal, tool)| {
        let name = tool
            .get("display_name")
            .and_then(Value::as_str)
            .unwrap_or(internal)
            .trim();
        (!name.is_empty()).then(|| name.to_string())
    })
}

fn tool_info(dir: &Path, source: ToolSource) -> Option<ToolInfo> {
    if !is_tool(dir) {
        return None;
    }
    let folder_name = dir.file_name()?.to_string_lossy().into_owned();
    Some(ToolInfo {
        name: display_name(dir).unwrap_or(folder_name),
        path: dir.to_path_buf(),
        source,
        has_manifest: is_regular_file(&dir.join("toolmanifest.vdf")),
    })
}

/// The Proton builds directly inside a folder
fn tools_in(dir: &Path, source: ToolSource) -> Vec<ToolInfo> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| tool_info(&entry.path(), source))
        .collect()
}

/// A folder the user picked, or the `proton` script inside one
pub fn inspect(path: &Path) -> Option<ToolInfo> {
    let dir = if path.file_name().is_some_and(|name| name == "proton") && is_regular_file(path) {
        path.parent()?
    } else {
        path
    };
    tool_info(dir, ToolSource::Custom)
}

/// System folders other packages install Proton builds into
pub fn system_tool_dirs() -> Vec<PathBuf> {
    vec![
        PathBuf::from("/usr/share/steam/compatibilitytools.d"),
        PathBuf::from("/usr/local/share/steam/compatibilitytools.d"),
    ]
}

/// Every Proton build found, each once, in listing order
pub fn find_tools(home: &Path, system_dirs: &[PathBuf]) -> Vec<ToolInfo> {
    let roots = steam_roots(home);
    let mut found = Vec::new();
    for root in &roots {
        found.extend(tools_in(
            &root.join("compatibilitytools.d"),
            ToolSource::Compatibilitytools,
        ));
    }
    let libraries = existing_unique(roots.iter().flat_map(|root| library_folders(root)));
    for library in &libraries {
        found.extend(tools_in(
            &library.join("steamapps").join("common"),
            ToolSource::Steam,
        ));
    }
    for dir in system_dirs {
        found.extend(tools_in(dir, ToolSource::System));
    }
    found.extend(tools_in(
        &home.join(".config/heroic/tools/proton"),
        ToolSource::Heroic,
    ));
    found.extend(tools_in(
        &home.join(".local/share/lutris/runners/proton"),
        ToolSource::Lutris,
    ));

    let mut seen = HashSet::new();
    found.retain(|tool| seen.insert(canonical(&tool.path)));
    found.sort_by(|a, b| {
        a.source
            .cmp(&b.source)
            .then_with(|| natural_cmp(&a.name, &b.name))
            .then_with(|| a.path.cmp(&b.path))
    });
    found
}

/* Ordering */

/// Compares names with their numbers as numbers: "GE-Proton10-4" comes
/// before "GE-Proton10-25". Text is compared without regard to case.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (a.peek().copied(), b.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let take = |chars: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut digits = String::new();
                    while let Some(c) = chars.peek().copied().filter(char::is_ascii_digit) {
                        digits.push(c);
                        chars.next();
                    }
                    digits
                };
                let (x, y) = (take(&mut a), take(&mut b));
                let (x, y) = (x.trim_start_matches('0'), y.trim_start_matches('0'));
                let order = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(x), Some(y)) => {
                let order = x.to_ascii_lowercase().cmp(&y.to_ascii_lowercase());
                if order != Ordering::Equal {
                    return order;
                }
                a.next();
                b.next();
            }
        }
    }
}

#[derive(Debug, PartialEq)]
enum Kind {
    /// "Proton 9.0", with its version
    Stable(Vec<u64>),
    /// "Proton Experimental", "Proton - Experimental", "Proton Hotfix"
    Experimental,
    /// "GE-Proton10-25", with its version
    Ge(Vec<u64>),
    Other,
}

fn numbers(text: &str) -> Option<Vec<u64>> {
    text.split(['.', '-'])
        .map(|part| part.parse().ok())
        .collect::<Option<Vec<u64>>>()
        .filter(|parts| !parts.is_empty())
}

fn kind(name: &str) -> Kind {
    let lower = name.trim().to_ascii_lowercase();
    // "Proton 9.0", also with a suffix such as " (Beta)"
    if let Some(version) = lower
        .strip_prefix("proton ")
        .and_then(|rest| numbers(rest.split_whitespace().next().unwrap_or_default()))
    {
        return Kind::Stable(version);
    }
    if lower.starts_with("proton") && (lower.contains("experimental") || lower.contains("hotfix")) {
        return Kind::Experimental;
    }
    // "GE-Proton10-25", also with a suffix such as " (custom)"
    if let Some(version) = lower
        .strip_prefix("ge-proton")
        .and_then(|rest| numbers(rest.split_whitespace().next().unwrap_or_default()))
    {
        return Kind::Ge(version);
    }
    Kind::Other
}

/// The build used when nobody chose one. Valve's stable builds come first,
/// so an existing prefix doesn't move to GE-Proton once GE is installed:
/// the newest stable, then Experimental, then the newest GE, then the first
/// other build by name.
pub fn automatic(tools: &[ToolInfo]) -> Option<&ToolInfo> {
    let kinds: Vec<(Kind, &ToolInfo)> = tools.iter().map(|tool| (kind(&tool.name), tool)).collect();
    let newest = |want: fn(&Kind) -> Option<&Vec<u64>>| {
        kinds
            .iter()
            .filter_map(|(kind, tool)| want(kind).map(|version| (version, *tool)))
            .max_by(|(a, _), (b, _)| a.cmp(b))
            .map(|(_, tool)| tool)
    };
    newest(|kind| match kind {
        Kind::Stable(version) => Some(version),
        _ => None,
    })
    .or_else(|| {
        kinds
            .iter()
            .find(|(kind, _)| *kind == Kind::Experimental)
            .map(|(_, tool)| *tool)
    })
    .or_else(|| {
        newest(|kind| match kind {
            Kind::Ge(version) => Some(version),
            _ => None,
        })
    })
    .or_else(|| tools.iter().min_by(|a, b| natural_cmp(&a.name, &b.name)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering as AtomicOrdering};

    /// A fresh, empty folder for one test
    fn temp_dir() -> PathBuf {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "launcher-compat-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, AtomicOrdering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_tool(dir: &Path, manifest: bool, display: Option<&str>) {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("proton"), "#!/usr/bin/env python3\n").unwrap();
        if manifest {
            fs::write(
                dir.join("toolmanifest.vdf"),
                "\"manifest\" { \"commandline\" \"/proton %verb%\" }",
            )
            .unwrap();
        }
        if let Some(name) = display {
            fs::write(
                dir.join("compatibilitytool.vdf"),
                format!(
                    "\"compatibilitytools\" {{ \"compat_tools\" {{ \"internal\" {{ \"install_path\" \".\" \"display_name\" \"{name}\" }} }} }}"
                ),
            )
            .unwrap();
        }
    }

    fn tool(name: &str) -> ToolInfo {
        ToolInfo {
            name: name.into(),
            path: PathBuf::from(format!("/tools/{name}")),
            source: ToolSource::Steam,
            has_manifest: true,
        }
    }

    fn names(tools: &[ToolInfo]) -> Vec<&str> {
        tools.iter().map(|tool| tool.name.as_str()).collect()
    }

    #[test]
    fn finds_steam_ge_flatpak_library_and_launcher_tools() {
        let home = temp_dir();
        let native = home.join(".local/share/Steam");
        make_tool(&native.join("steamapps/common/Proton 9.0"), true, None);
        // A game in steamapps/common is not a tool
        fs::create_dir_all(native.join("steamapps/common/Some Game")).unwrap();
        make_tool(
            &native.join("compatibilitytools.d/GE-Proton10-25"),
            true,
            Some("GE-Proton10-25 (custom)"),
        );
        // A second library listed in libraryfolders.vdf
        let library = home.join("mnt/SteamLibrary");
        make_tool(
            &library.join("steamapps/common/Proton - Experimental"),
            true,
            None,
        );
        fs::write(
            native.join("steamapps/libraryfolders.vdf"),
            format!(
                "\"libraryfolders\" {{ \"0\" {{ \"path\" \"{}\" }} \"1\" {{ \"path\" \"{}\" }} }}",
                native.to_string_lossy().replace('\\', "\\\\"),
                library.to_string_lossy().replace('\\', "\\\\"),
            ),
        )
        .unwrap();
        // Flatpak Steam
        make_tool(
            &home.join(
                ".var/app/com.valvesoftware.Steam/data/Steam/compatibilitytools.d/GE-Proton9-27",
            ),
            false,
            None,
        );
        // Heroic and Lutris
        make_tool(
            &home.join(".config/heroic/tools/proton/GE-Proton8-32"),
            true,
            None,
        );
        make_tool(
            &home.join(".local/share/lutris/runners/proton/wine-ge-proton"),
            false,
            None,
        );
        let system = home.join("usr-share-steam-compat");
        make_tool(&system.join("proton-cachyos"), true, None);

        let tools = find_tools(&home, &[system]);
        assert_eq!(
            names(&tools),
            [
                "Proton - Experimental",
                "Proton 9.0",
                "GE-Proton9-27",
                "GE-Proton10-25 (custom)",
                "proton-cachyos",
                "GE-Proton8-32",
                "wine-ge-proton",
            ]
        );
        let flatpak = tools
            .iter()
            .find(|tool| tool.name == "GE-Proton9-27")
            .unwrap();
        assert_eq!(flatpak.source, ToolSource::Compatibilitytools);
        assert!(!flatpak.has_manifest);
        assert_eq!(tools[0].source, ToolSource::Steam);
        assert!(tools.iter().all(|tool| tool.path.join("proton").is_file()));
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn nothing_without_steam_or_tools() {
        let home = temp_dir();
        assert!(find_tools(&home, &[home.join("missing")]).is_empty());
        assert_eq!(steam_client_dir(&home), "");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn steam_client_dir_prefers_dot_steam() {
        let home = temp_dir();
        fs::create_dir_all(home.join(".local/share/Steam")).unwrap();
        assert!(steam_client_dir(&home).ends_with("Steam"));
        fs::create_dir_all(home.join(".steam/steam")).unwrap();
        assert_eq!(
            PathBuf::from(steam_client_dir(&home)),
            home.join(".steam/steam")
        );
        let _ = fs::remove_dir_all(home);
    }

    #[cfg(unix)]
    #[test]
    fn linked_steam_roots_are_listed_once() {
        let home = temp_dir();
        let real = home.join(".local/share/Steam");
        make_tool(
            &real.join("compatibilitytools.d/GE-Proton10-25"),
            true,
            None,
        );
        fs::create_dir_all(home.join(".steam")).unwrap();
        std::os::unix::fs::symlink(&real, home.join(".steam/steam")).unwrap();
        std::os::unix::fs::symlink(&real, home.join(".steam/root")).unwrap();
        assert_eq!(steam_roots(&home).len(), 1);
        assert_eq!(names(&find_tools(&home, &[])), ["GE-Proton10-25"]);
        let _ = fs::remove_dir_all(home);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_named_proton_is_not_a_tool() {
        let home = temp_dir();
        fs::create_dir_all(home.join("fake/proton")).unwrap();
        assert!(!is_tool(&home.join("fake")));
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn inspects_a_folder_or_its_proton_script() {
        let home = temp_dir();
        let dir = home.join("Proton/GE-Proton10-x");
        make_tool(&dir, true, None);
        let by_folder = inspect(&dir).unwrap();
        assert_eq!(by_folder.source, ToolSource::Custom);
        assert_eq!(by_folder.name, "GE-Proton10-x");
        assert_eq!(inspect(&dir.join("proton")).unwrap().path, dir);
        assert!(inspect(&home).is_none());
        assert!(inspect(&home.join("missing")).is_none());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn natural_order() {
        let mut list = vec![
            "GE-Proton10-25",
            "GE-Proton9-27",
            "GE-Proton10-4",
            "ge-proton10-10",
        ];
        list.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            list,
            [
                "GE-Proton9-27",
                "GE-Proton10-4",
                "ge-proton10-10",
                "GE-Proton10-25"
            ]
        );
        assert_eq!(natural_cmp("Proton 9.0", "Proton 10.0"), Ordering::Less);
        assert_eq!(natural_cmp("a01", "a1"), Ordering::Equal);
    }

    #[test]
    fn automatic_prefers_valve_stable_then_experimental_then_ge() {
        let pick = |list: &[&str]| {
            let tools: Vec<ToolInfo> = list.iter().map(|name| tool(name)).collect();
            automatic(&tools).map(|tool| tool.name.clone())
        };
        assert_eq!(
            pick(&[
                "Proton 9.0",
                "Proton 10.0",
                "Proton Experimental",
                "GE-Proton10-25"
            ])
            .as_deref(),
            Some("Proton 10.0")
        );
        assert_eq!(
            pick(&["GE-Proton10-25", "Proton Experimental"]).as_deref(),
            Some("Proton Experimental")
        );
        assert_eq!(
            pick(&["GE-Proton10-25", "Proton - Experimental"]).as_deref(),
            Some("Proton - Experimental")
        );
        assert_eq!(
            pick(&["Proton Hotfix", "GE-Proton10-25"]).as_deref(),
            Some("Proton Hotfix")
        );
        assert_eq!(
            pick(&["GE-Proton9-27", "GE-Proton10-4"]).as_deref(),
            Some("GE-Proton10-4")
        );
        assert_eq!(
            pick(&["Proton 8.0", "Proton 9.0"]).as_deref(),
            Some("Proton 9.0")
        );
        assert_eq!(
            pick(&["Proton 8.0", "Proton 9.0 (Beta)", "GE-Proton10-25"]).as_deref(),
            Some("Proton 9.0 (Beta)")
        );
        assert_eq!(
            pick(&["wine-ge", "proton-cachyos"]).as_deref(),
            Some("proton-cachyos")
        );
        assert_eq!(pick(&[]), None);
    }
}
