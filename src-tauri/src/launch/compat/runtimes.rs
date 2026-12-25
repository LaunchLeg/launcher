//! The Steam Linux Runtime for native Linux games: which one a game asks
//! for, where one is installed (Steam's, umu-launcher's, the launcher's own
//! scout copy), and the command that runs a game inside it.
//!
//! Steam's container runtimes describe how they start in `toolmanifest.vdf`:
//! a `commandline` that ends with `--`, after which the game follows, and the
//! runtime it runs inside (`require_tool_appid`). Scout's container is scout
//! libraries inside soldier, so its command is soldier's with scout's after it:
//!
//! `<soldier>/_v2-entry-point --verb=waitforexitandrun -- <scout>/scout-on-soldier-entry-point-v2 -- <game>`
//!
//! Pure functions over folders given as arguments, tested on any system.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use super::{
    discovery::{library_folders, steam_roots},
    vdf::{self, Value},
    CompatError,
};

pub const RUNTIME_MISSING: &str = "errors.runtime.missing";
pub const SCOUT_MISSING: &str = "errors.runtime.scout_missing";

/// A generation of the Steam Linux Runtime
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeKind {
    /// 1.0, the runtime native games are built for unless they say otherwise
    Scout,
    /// 2.0
    Soldier,
    /// 3.0
    Sniper,
    /// 4.0
    Steamrt4,
}

impl RuntimeKind {
    pub const ALL: [RuntimeKind; 4] = [Self::Scout, Self::Soldier, Self::Sniper, Self::Steamrt4];

    /// A registry's or the user's value; "none", empty and unknown names
    /// mean no runtime
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "scout" => Some(Self::Scout),
            "soldier" => Some(Self::Soldier),
            "sniper" => Some(Self::Sniper),
            "steamrt4" => Some(Self::Steamrt4),
            _ => None,
        }
    }

    /// Its Steam app id
    pub fn app_id(self) -> u32 {
        match self {
            Self::Scout => 1070560,
            Self::Soldier => 1391110,
            Self::Sniper => 1628350,
            Self::Steamrt4 => 4183110,
        }
    }

    /// umu-launcher's `RUNTIMEPATH` for it. umu has no scout: its "scout"
    /// is soldier, without scout's libraries.
    pub fn umu_name(self) -> Option<&'static str> {
        match self {
            Self::Scout => None,
            Self::Soldier => Some("steamrt2"),
            Self::Sniper => Some("steamrt3"),
            Self::Steamrt4 => Some("steamrt4"),
        }
    }

    /// Where Steam puts it in `steamapps/common`, for a library whose app
    /// manifest is missing
    fn folder_names(self) -> &'static [&'static str] {
        match self {
            Self::Scout => &["SteamLinuxRuntime"],
            Self::Soldier => &["SteamLinuxRuntime_soldier"],
            Self::Sniper => &["SteamLinuxRuntime_sniper"],
            Self::Steamrt4 => &["SteamLinuxRuntime_4", "SteamLinuxRuntime_steamrt4"],
        }
    }

    fn from_app_id(id: u32) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.app_id() == id)
    }
}

/// What a tool's `toolmanifest.vdf` says about starting it
#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    pub commandline: String,
    /// The tool it runs inside
    pub require_tool_appid: Option<u32>,
}

pub fn read_manifest(dir: &Path) -> Option<Manifest> {
    let text = fs::read_to_string(dir.join("toolmanifest.vdf")).ok()?;
    let root = vdf::parse(&text)?;
    let manifest = root.get("manifest")?;
    let commandline = manifest.get("commandline")?.as_str()?.trim().to_string();
    if commandline.is_empty() {
        return None;
    }
    Some(Manifest {
        commandline,
        require_tool_appid: manifest
            .get("require_tool_appid")
            .and_then(Value::as_str)
            .and_then(|id| id.trim().parse().ok()),
    })
}

/// A runtime Steam installed
#[derive(Debug, Clone, PartialEq)]
pub struct SteamRuntime {
    pub kind: RuntimeKind,
    pub path: PathBuf,
    pub manifest: Manifest,
}

/// The folder an app manifest (`appmanifest_<id>.acf`) says it is in
fn installed_dir(library: &Path, app_id: u32) -> Option<PathBuf> {
    let steamapps = library.join("steamapps");
    let text = fs::read_to_string(steamapps.join(format!("appmanifest_{app_id}.acf"))).ok()?;
    let root = vdf::parse(&text)?;
    let dir = root.get("AppState")?.get("installdir")?.as_str()?.trim();
    // A plain folder name, nothing that leaves `common`
    if dir.is_empty() || dir.contains(['/', '\\']) || dir == "." || dir == ".." {
        return None;
    }
    Some(steamapps.join("common").join(dir))
}

/// The runtimes Steam installed in a set of libraries, the first of each kind
pub fn steam_runtimes_in(libraries: &[PathBuf]) -> Vec<SteamRuntime> {
    let mut found = Vec::new();
    for kind in RuntimeKind::ALL {
        let candidates = libraries.iter().flat_map(|library| {
            installed_dir(library, kind.app_id()).into_iter().chain(
                kind.folder_names()
                    .iter()
                    .map(|name| library.join("steamapps").join("common").join(name)),
            )
        });
        if let Some((path, manifest)) = candidates
            .filter_map(|path| read_manifest(&path).map(|manifest| (path, manifest)))
            .next()
        {
            found.push(SteamRuntime {
                kind,
                path,
                manifest,
            });
        }
    }
    found
}

/// The runtimes Steam installed for this user, in any of its libraries
pub fn steam_runtimes(home: &Path) -> Vec<SteamRuntime> {
    let libraries: Vec<PathBuf> = steam_roots(home)
        .iter()
        .flat_map(|root| library_folders(root))
        .collect();
    steam_runtimes_in(&libraries)
}

/// Scout's `LD_LIBRARY_PATH` runtime that comes with the Steam client
pub fn steam_scout_scripts(home: &Path) -> Vec<PathBuf> {
    steam_roots(home)
        .into_iter()
        .map(|root| root.join("ubuntu12_32/steam-runtime/run.sh"))
        .filter(|script| script.is_file())
        .collect()
}

/// Words of a `commandline`: split on spaces, with double quotes around a
/// word that holds one
pub fn split_commandline(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quoted = false;
    let mut started = false;
    for c in line.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    words.push(std::mem::take(&mut word));
                    started = false;
                }
            }
            c => {
                word.push(c);
                started = true;
            }
        }
    }
    if started {
        words.push(word);
    }
    words
}

/// One tool's part of the command: its entry point (a `commandline` path
/// starting with `/` is inside the tool's folder) and Steam's verb
fn tool_words(tool: &SteamRuntime) -> Vec<String> {
    let mut words = split_commandline(&tool.manifest.commandline);
    if let Some(first) = words.first_mut() {
        if let Some(inside) = first.strip_prefix('/') {
            *first = tool.path.join(inside).to_string_lossy().into_owned();
        }
    }
    for word in &mut words {
        *word = word.replace("%verb%", "waitforexitandrun");
    }
    words
}

/// The command that runs a game inside a runtime Steam installed, outermost
/// runtime first, ready for the game and its arguments. None when the
/// runtime, or one it runs inside, is not installed.
pub fn chain(kind: RuntimeKind, installed: &[SteamRuntime]) -> Option<Vec<String>> {
    let mut layers = Vec::new();
    let mut next = Some(kind);
    while let Some(kind) = next {
        // Four generations; a longer chain loops
        if layers.len() >= RuntimeKind::ALL.len() {
            return None;
        }
        let tool = installed.iter().find(|tool| tool.kind == kind)?;
        layers.push(tool);
        next = match tool.manifest.require_tool_appid {
            Some(id) => Some(RuntimeKind::from_app_id(id)?),
            None => None,
        };
    }
    Some(
        layers
            .iter()
            .rev()
            .flat_map(|tool| tool_words(tool))
            .collect(),
    )
}

/// How a native game runs inside its runtime
#[derive(Debug, Clone, PartialEq)]
pub enum RuntimeLaunch {
    /// A runtime Steam installed: the chained entry points, then the game
    Container { command: Vec<String> },
    /// umu-launcher without Proton (`UMU_NO_PROTON=1`); umu downloads and
    /// updates the runtime itself
    Umu {
        umu: PathBuf,
        /// `RUNTIMEPATH`: steamrt2, steamrt3 or steamrt4
        runtime: &'static str,
        /// umu makes a Wine prefix even without Proton; one the launcher
        /// keeps instead of `~/Games/umu`
        prefix: PathBuf,
    },
    /// Scout's `LD_LIBRARY_PATH` runtime: `run.sh <game>`
    Script {
        run_sh: PathBuf,
        /// The launcher's own copy: its `setup.sh` checks the libraries it
        /// takes from the system first, as Steam does for its copy
        setup: bool,
    },
}

/// What is installed, to pick from
#[derive(Debug, Default)]
pub struct Available<'a> {
    pub steam: &'a [SteamRuntime],
    pub steam_scripts: &'a [PathBuf],
    pub umu: Option<&'a Path>,
    pub umu_prefix: PathBuf,
    /// The launcher's own scout `run.sh`
    pub managed_scout: Option<&'a Path>,
}

/// How a game asking for a runtime runs. A runtime Steam installed comes
/// first: it is there already, while umu would download its own copy.
pub fn resolve_runtime(
    kind: RuntimeKind,
    available: &Available,
) -> Result<RuntimeLaunch, CompatError> {
    if let Some(command) = chain(kind, available.steam) {
        return Ok(RuntimeLaunch::Container { command });
    }
    match kind {
        RuntimeKind::Scout => {
            if let Some(script) = available.steam_scripts.first() {
                return Ok(RuntimeLaunch::Script {
                    run_sh: script.clone(),
                    setup: false,
                });
            }
            if let Some(script) = available.managed_scout {
                return Ok(RuntimeLaunch::Script {
                    run_sh: script.to_path_buf(),
                    setup: true,
                });
            }
            Err(CompatError::new(SCOUT_MISSING))
        }
        _ => match (available.umu, kind.umu_name()) {
            (Some(umu), Some(runtime)) => Ok(RuntimeLaunch::Umu {
                umu: umu.to_path_buf(),
                runtime,
                prefix: available.umu_prefix.clone(),
            }),
            _ => Err(CompatError::with_params(
                RUNTIME_MISSING,
                &[("runtime", &format!("{kind:?}").to_ascii_lowercase())],
            )),
        },
    }
}

/// Where a runtime would come from, for the settings
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeProvider {
    /// Steam's container runtime
    Steam,
    /// Scout's runtime that comes with the Steam client
    SteamScript,
    /// umu-launcher, which downloads it on first use
    Umu,
    /// The launcher's own scout copy
    Launcher,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub kind: RuntimeKind,
    /// None when a game asking for it would not start
    pub provider: Option<RuntimeProvider>,
    /// The runtime's folder, or scout's `run.sh`; none for umu
    pub path: Option<PathBuf>,
}

/// What every runtime would run with now
pub fn status(available: &Available) -> Vec<RuntimeStatus> {
    RuntimeKind::ALL
        .into_iter()
        .map(|kind| {
            let (provider, path) = match resolve_runtime(kind, available) {
                Ok(RuntimeLaunch::Container { .. }) => (
                    Some(RuntimeProvider::Steam),
                    available
                        .steam
                        .iter()
                        .find(|tool| tool.kind == kind)
                        .map(|tool| tool.path.clone()),
                ),
                Ok(RuntimeLaunch::Umu { .. }) => (Some(RuntimeProvider::Umu), None),
                Ok(RuntimeLaunch::Script { run_sh, setup }) => (
                    Some(if setup {
                        RuntimeProvider::Launcher
                    } else {
                        RuntimeProvider::SteamScript
                    }),
                    Some(run_sh),
                ),
                Err(_) => (None, None),
            };
            RuntimeStatus {
                kind,
                provider,
                path,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn temp_dir() -> PathBuf {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "launcher-runtimes-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    // The manifests as Valve ships them (December 2026)
    const SOLDIER: &str = "// Generated file, do not edit\n\"manifest\"\n{\n\t\"commandline\" \"/_v2-entry-point --verb=%verb% --\"\n\t\"filter_exclusive_priority\" \"2\"\n\t\"version\" \"2\"\n\t\"use_tool_subprocess_reaper\" \"1\"\n\t\"compatmanager_layer_name\" \"container-runtime\"\n}\n";
    const SNIPER: &str = "// Generated file, do not edit\n\"manifest\"\n{\n\t\"commandline\" \"/_v2-entry-point --verb=%verb% --\"\n\t\"filter_exclusive_priority\" \"3\"\n\t\"version\" \"2\"\n\t\"use_tool_subprocess_reaper\" \"1\"\n\t\"compatmanager_layer_name\" \"container-runtime\"\n}\n";
    const SCOUT: &str = "\"manifest\"\n{\n  \"version\" \"2\"\n  \"commandline\" \"/scout-on-soldier-entry-point-v2 --\"\n  \"compatmanager_layer_name\" \"scout-in-container\"\n  \"filter_exclusive_priority\" \"10\"\n  \"require_tool_appid\" \"1391110\"\n}\n";

    fn install(library: &Path, folder: &str, app_id: Option<u32>, manifest: &str) -> PathBuf {
        let dir = library.join("steamapps").join("common").join(folder);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("toolmanifest.vdf"), manifest).unwrap();
        if let Some(id) = app_id {
            fs::write(
                library.join(format!("steamapps/appmanifest_{id}.acf")),
                format!("\"AppState\"\n{{\n\t\"appid\"\t\t\"{id}\"\n\t\"installdir\"\t\t\"{folder}\"\n}}\n"),
            )
            .unwrap();
        }
        dir
    }

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn reads_valves_manifests() {
        let dir = temp_dir();
        let scout = install(&dir, "SteamLinuxRuntime", None, SCOUT);
        assert_eq!(
            read_manifest(&scout),
            Some(Manifest {
                commandline: "/scout-on-soldier-entry-point-v2 --".into(),
                require_tool_appid: Some(1391110),
            })
        );
        let soldier = install(&dir, "SteamLinuxRuntime_soldier", None, SOLDIER);
        assert_eq!(read_manifest(&soldier).unwrap().require_tool_appid, None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn splits_commandlines() {
        assert_eq!(
            split_commandline("/_v2-entry-point --verb=%verb% --"),
            ["/_v2-entry-point", "--verb=%verb%", "--"]
        );
        assert_eq!(
            split_commandline("  \"/a b/run\"  -x \"\" "),
            ["/a b/run", "-x", ""]
        );
    }

    #[test]
    fn finds_runtimes_through_app_manifests_and_folder_names() {
        let (main, second) = (temp_dir(), temp_dir());
        // Installed under another folder name: only its app manifest says so
        let sniper = install(&second, "Sniper Elsewhere", Some(1628350), SNIPER);
        let soldier = install(&main, "SteamLinuxRuntime_soldier", None, SOLDIER);
        // A folder without a manifest is not a runtime
        fs::create_dir_all(main.join("steamapps/common/SteamLinuxRuntime")).unwrap();
        let found = steam_runtimes_in(&[main.clone(), second.clone()]);
        let kinds: Vec<_> = found
            .iter()
            .map(|tool| (tool.kind, tool.path.clone()))
            .collect();
        assert_eq!(
            kinds,
            [
                (RuntimeKind::Soldier, soldier),
                (RuntimeKind::Sniper, sniper)
            ]
        );
        fs::remove_dir_all(main).unwrap();
        fs::remove_dir_all(second).unwrap();
    }

    #[test]
    fn app_manifest_cannot_leave_common() {
        let dir = temp_dir();
        fs::create_dir_all(dir.join("steamapps")).unwrap();
        fs::write(
            dir.join("steamapps/appmanifest_1391110.acf"),
            "\"AppState\" { \"installdir\" \"../../elsewhere\" }",
        )
        .unwrap();
        assert_eq!(installed_dir(&dir, 1391110), None);
        fs::remove_dir_all(dir).unwrap();
    }

    fn steam_layout() -> (PathBuf, Vec<SteamRuntime>, PathBuf, PathBuf) {
        let dir = temp_dir();
        let scout = install(&dir, "SteamLinuxRuntime", Some(1070560), SCOUT);
        let soldier = install(&dir, "SteamLinuxRuntime_soldier", Some(1391110), SOLDIER);
        install(&dir, "SteamLinuxRuntime_sniper", Some(1628350), SNIPER);
        let found = steam_runtimes_in(std::slice::from_ref(&dir));
        (dir, found, scout, soldier)
    }

    #[test]
    fn scout_runs_inside_soldier() {
        let (dir, found, scout, soldier) = steam_layout();
        assert_eq!(
            chain(RuntimeKind::Scout, &found).unwrap(),
            [
                text(&soldier.join("_v2-entry-point")),
                "--verb=waitforexitandrun".into(),
                "--".into(),
                text(&scout.join("scout-on-soldier-entry-point-v2")),
                "--".into(),
            ]
        );
        let sniper = chain(RuntimeKind::Sniper, &found).unwrap();
        assert_eq!(&sniper[1..], ["--verb=waitforexitandrun", "--"]);
        // Scout without soldier cannot start
        let without_soldier: Vec<_> = found
            .iter()
            .filter(|tool| tool.kind != RuntimeKind::Soldier)
            .cloned()
            .collect();
        assert_eq!(chain(RuntimeKind::Scout, &without_soldier), None);
        assert_eq!(chain(RuntimeKind::Steamrt4, &found), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_chain_that_loops_is_refused() {
        let tool = |kind: RuntimeKind, requires: u32| SteamRuntime {
            kind,
            path: PathBuf::from("/rt"),
            manifest: Manifest {
                commandline: "/run --".into(),
                require_tool_appid: Some(requires),
            },
        };
        let looping = [
            tool(RuntimeKind::Scout, 1391110),
            tool(RuntimeKind::Soldier, 1070560),
        ];
        assert_eq!(chain(RuntimeKind::Scout, &looping), None);
    }

    #[test]
    fn umu_runtime_names() {
        // umu-launcher 1.4.4 knows exactly these (umu_run.py resolve_runtime)
        assert_eq!(RuntimeKind::Soldier.umu_name(), Some("steamrt2"));
        assert_eq!(RuntimeKind::Sniper.umu_name(), Some("steamrt3"));
        assert_eq!(RuntimeKind::Steamrt4.umu_name(), Some("steamrt4"));
        assert_eq!(RuntimeKind::Scout.umu_name(), None);
        assert_eq!(RuntimeKind::parse(" Sniper "), Some(RuntimeKind::Sniper));
        assert_eq!(RuntimeKind::parse("none"), None);
        assert_eq!(RuntimeKind::parse("steamrt5"), None);
    }

    #[test]
    fn picks_steam_then_umu_then_scripts() {
        let (dir, found, _, _) = steam_layout();
        let umu = PathBuf::from("/usr/bin/umu-run");
        let steam_script = PathBuf::from("/home/u/.steam/steam/ubuntu12_32/steam-runtime/run.sh");
        let ours = PathBuf::from("/data/tools/runtimes/scout/1.0/steam-runtime/run.sh");

        let everything = Available {
            steam: &found,
            steam_scripts: std::slice::from_ref(&steam_script),
            umu: Some(&umu),
            umu_prefix: PathBuf::from("/data/tools/umu-prefix"),
            managed_scout: Some(&ours),
        };
        assert!(matches!(
            resolve_runtime(RuntimeKind::Sniper, &everything),
            Ok(RuntimeLaunch::Container { .. })
        ));
        // Not in Steam: umu downloads it
        assert_eq!(
            resolve_runtime(RuntimeKind::Steamrt4, &everything),
            Ok(RuntimeLaunch::Umu {
                umu: umu.clone(),
                runtime: "steamrt4",
                prefix: PathBuf::from("/data/tools/umu-prefix"),
            })
        );

        let no_containers = Available {
            steam: &[],
            ..everything
        };
        assert_eq!(
            resolve_runtime(RuntimeKind::Scout, &no_containers),
            Ok(RuntimeLaunch::Script {
                run_sh: steam_script.clone(),
                setup: false,
            })
        );
        let only_ours = Available {
            steam_scripts: &[],
            umu: None,
            ..no_containers
        };
        assert_eq!(
            resolve_runtime(RuntimeKind::Scout, &only_ours),
            Ok(RuntimeLaunch::Script {
                run_sh: ours.clone(),
                setup: true,
            })
        );
        let error = resolve_runtime(RuntimeKind::Soldier, &only_ours).unwrap_err();
        assert_eq!(error.key, RUNTIME_MISSING);
        assert_eq!(error.params["runtime"], "soldier");
        let nothing = Available::default();
        assert_eq!(
            resolve_runtime(RuntimeKind::Scout, &nothing)
                .unwrap_err()
                .key,
            SCOUT_MISSING
        );

        let providers: Vec<_> = status(&Available {
            steam: &found,
            ..only_ours
        })
        .into_iter()
        .map(|status| status.provider)
        .collect();
        assert_eq!(
            providers,
            [
                Some(RuntimeProvider::Steam),
                Some(RuntimeProvider::Steam),
                Some(RuntimeProvider::Steam),
                None
            ]
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
