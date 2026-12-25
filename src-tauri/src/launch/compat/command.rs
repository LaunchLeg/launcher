//! Turning "start this game" into the exact program, arguments and
//! environment, for Linux: natively, through umu-launcher, or through a
//! Proton build's own `proton` script.
//!
//! Pure functions over what was already found on disk, so every case is
//! tested on any system.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use serde::Serialize;

use super::{
    discovery::{automatic, ToolInfo},
    runtimes::RuntimeLaunch,
    CompatError,
};
use crate::launch::host_env::{is_env_name, Cleaned};

pub const TOOL_MISSING: &str = "errors.proton.tool_missing";
pub const NO_TOOLS: &str = "errors.proton.no_installations_found";

/// The Proton build the user asked for, from most to least specific
#[derive(Debug, Default)]
pub struct ToolChoice<'a> {
    /// Chosen for the instance in the picker: used or fails
    pub instance: Option<&'a str>,
    /// The instance's old free-text field: used only when it matches a build
    pub legacy: Option<&'a str>,
    /// The launcher's default, chosen in the picker: used or fails
    pub default: Option<&'a str>,
}

/// Same place on disk, spelled either way
fn same_path(a: &Path, b: &Path) -> bool {
    a == b
        || match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        }
}

/// The build a path names: one that was found, else the folder itself
fn by_path(
    path: &Path,
    tools: &[ToolInfo],
    inspect: &dyn Fn(&Path) -> Option<ToolInfo>,
) -> Option<ToolInfo> {
    let tool = inspect(path)?;
    Some(
        tools
            .iter()
            .find(|found| same_path(&found.path, &tool.path))
            .cloned()
            .unwrap_or(tool),
    )
}

/// Which Proton build to use. A build chosen in the picker that is gone
/// fails the launch instead of quietly using another version: GE-Proton
/// updaters delete old folders, and another version may upgrade the prefix.
pub fn resolve_tool(
    choice: &ToolChoice,
    tools: &[ToolInfo],
    inspect: &dyn Fn(&Path) -> Option<ToolInfo>,
) -> Result<ToolInfo, CompatError> {
    let strict = |path: &str| {
        by_path(Path::new(path), tools, inspect)
            .ok_or_else(|| CompatError::with_params(TOOL_MISSING, &[("path", path)]))
    };
    if let Some(path) = choice.instance.map(str::trim).filter(|p| !p.is_empty()) {
        return strict(path);
    }
    if let Some(legacy) = choice.legacy.map(str::trim).filter(|v| !v.is_empty()) {
        let found = if legacy.contains('/') {
            by_path(Path::new(legacy), tools, inspect)
        } else {
            tools
                .iter()
                .find(|tool| tool.name.eq_ignore_ascii_case(legacy))
                .cloned()
        };
        if let Some(tool) = found {
            return Ok(tool);
        }
    }
    if let Some(path) = choice.default.map(str::trim).filter(|p| !p.is_empty()) {
        return strict(path);
    }
    automatic(tools)
        .cloned()
        .ok_or_else(|| CompatError::new(NO_TOOLS))
}

/// The prefix ("compat data") folder: the one set for the instance, with
/// `~` for the home folder, else `.proton` next to the game as before.
pub fn prefix_dir(custom: Option<&str>, exe: &Path, home: &Path) -> Option<PathBuf> {
    match custom.map(str::trim).filter(|p| !p.is_empty()) {
        Some("~") => Some(home.to_path_buf()),
        Some(path) => Some(match path.strip_prefix("~/") {
            Some(rest) => home.join(rest),
            None => PathBuf::from(path),
        }),
        None => exe.parent().map(|dir| dir.join(".proton")),
    }
}

/// How the game is started
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Runner {
    Native,
    Umu,
    Proton,
    /// A Steam Linux Runtime container Steam installed
    SteamRuntime,
    /// Scout's `run.sh`
    ScoutScript,
}

/// What runs the game: nothing, Proton for Windows files, or a Steam Linux
/// Runtime for native ones
#[derive(Debug, Clone, Copy)]
pub enum Layer<'a> {
    Native,
    Proton(&'a ProtonPlan),
    Runtime {
        launch: &'a RuntimeLaunch,
        /// The instance's folder, shared into the container whole
        install_dir: &'a Path,
    },
}

/// Running a Windows game through Proton
#[derive(Debug, Clone)]
pub struct ProtonPlan {
    pub tool: ToolInfo,
    /// The compat data folder; Wine's prefix is its `pfx`
    pub prefix: PathBuf,
    /// umu-launcher's `umu-run`, when there is one
    pub umu: Option<PathBuf>,
    /// Told to Proton as the Steam client; may be empty
    pub steam_client: String,
    /// Where Proton writes its debug log; no log without it
    pub log_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LaunchCommand {
    pub program: String,
    pub args: Vec<String>,
    /// Set on top of the launcher's own environment
    pub env: BTreeMap<String, String>,
    /// Removed from the launcher's own environment; safe to put in a script
    pub unset: Vec<String>,
    pub runner: Runner,
}

pub fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The Steam app id a game runs as, from `SteamAppId` or `SteamGameId`:
/// a game that has one talks to the running Steam client
pub fn steam_app_id(vars: &BTreeMap<String, String>) -> Option<String> {
    ["SteamAppId", "SteamGameId"]
        .iter()
        .filter_map(|name| vars.get(*name))
        .map(|id| id.trim())
        .find(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) && *id != "0")
        .map(str::to_string)
}

/// The umu-launcher that runs this plan, if any. umu empties
/// STEAM_COMPAT_CLIENT_INSTALL_PATH and sets the app id from GAMEID, so
/// Proton would not give the game Steam's steamclient.dll: a game that
/// talks to Steam runs Proton directly, as before umu, while Steam is
/// installed. umu also refuses a build without toolmanifest.vdf.
pub fn umu_for<'a>(plan: &'a ProtonPlan, steam_app: Option<&str>) -> Option<&'a Path> {
    let needs_steam = steam_app.is_some() && !plan.steam_client.is_empty();
    plan.umu
        .as_deref()
        .filter(|_| plan.tool.has_manifest && !needs_steam)
}

/// What umu is told the game is; it takes the Steam app id from it
pub fn umu_game_id(steam_app: Option<&str>) -> String {
    match steam_app {
        Some(id) => format!("umu-{id}"),
        None => "umu-default".into(),
    }
}

/// The variables umu needs to run `plan`'s build in its prefix
pub fn umu_env(vars: &mut BTreeMap<String, String>, plan: &ProtonPlan, steam_app: Option<&str>) {
    if plan.log_dir.is_some() {
        vars.insert("UMU_LOG".into(), "1".into());
    }
    vars.insert("PROTONPATH".into(), text(&plan.tool.path));
    // umu uses it as Proton's compat data folder, whose `pfx` (an existing
    // folder, or a link umu makes to `.`) is the Wine prefix: the same one
    // a direct launch uses
    vars.insert("WINEPREFIX".into(), text(&plan.prefix));
    // A registry may name a real umu game id (for its fixes)
    vars.entry("GAMEID".into())
        .or_insert_with(|| umu_game_id(steam_app));
    vars.entry("PROTON_VERB".into())
        .or_insert_with(|| "waitforexitandrun".into());
}

/// The variables Proton's own script needs
pub fn proton_env(vars: &mut BTreeMap<String, String>, plan: &ProtonPlan) {
    vars.insert("STEAM_COMPAT_DATA_PATH".into(), text(&plan.prefix));
    vars.insert(
        "STEAM_COMPAT_CLIENT_INSTALL_PATH".into(),
        plan.steam_client.clone(),
    );
}

/// The names to remove from the launcher's environment: what was cleaned
/// away and nobody sets again, and only valid names
pub fn unset_for(cleaned: &Cleaned, vars: &BTreeMap<String, String>) -> Vec<String> {
    cleaned
        .unset
        .iter()
        .filter(|name| is_env_name(name) && !vars.contains_key(*name))
        .cloned()
        .collect()
}

/// The full command. The environment is layered, later ones winning:
/// the launcher's own environment cleaned of AppImage paths, then the
/// registry's and the user's variables (`env`), then what Proton or umu
/// needs. A wrapper (`gamemoderun`, `mangohud`...) goes in front of all of it.
pub fn build(
    exe: &Path,
    args: &[String],
    env: &BTreeMap<String, String>,
    wrapper: &[String],
    layer: Layer,
    cleaned: &Cleaned,
) -> LaunchCommand {
    let mut vars = cleaned.set.clone();
    vars.extend(env.iter().map(|(k, v)| (k.clone(), v.clone())));
    // Steam sets both. Proton's helper sets the game up to find the Steam
    // client only when SteamGameId is there.
    let steam_app = steam_app_id(&vars);
    if let Some(id) = &steam_app {
        vars.entry("SteamAppId".into())
            .or_insert_with(|| id.clone());
        vars.entry("SteamGameId".into())
            .or_insert_with(|| id.clone());
    }

    let with_game = |mut words: Vec<String>| {
        words.push(text(exe));
        words.extend_from_slice(args);
        words
    };
    let (runner, program, mut arguments) = match layer {
        Layer::Native => (Runner::Native, text(exe), args.to_vec()),
        Layer::Runtime {
            launch,
            install_dir,
        } => match launch {
            RuntimeLaunch::Container { command } => {
                // pressure-vessel shares this folder into the container,
                // so a game in a subfolder still sees all its files
                vars.insert("STEAM_COMPAT_INSTALL_PATH".into(), text(install_dir));
                let (program, rest) = command
                    .split_first()
                    .map(|(first, rest)| (first.clone(), rest.to_vec()))
                    .unwrap_or_else(|| (text(exe), Vec::new()));
                (Runner::SteamRuntime, program, with_game(rest))
            }
            RuntimeLaunch::Umu {
                umu,
                runtime,
                prefix,
            } => {
                vars.insert("UMU_NO_PROTON".into(), "1".into());
                vars.insert("RUNTIMEPATH".into(), (*runtime).into());
                vars.insert("WINEPREFIX".into(), text(prefix));
                vars.insert("STEAM_COMPAT_INSTALL_PATH".into(), text(install_dir));
                // Proton is not used: umu would look for this build's runtime
                vars.remove("PROTONPATH");
                // umu sets the Steam app id from it
                vars.entry("GAMEID".into())
                    .or_insert_with(|| umu_game_id(steam_app.as_deref()));
                (Runner::Umu, text(umu), with_game(Vec::new()))
            }
            RuntimeLaunch::Script { run_sh, .. } => {
                (Runner::ScoutScript, text(run_sh), with_game(Vec::new()))
            }
        },
        Layer::Proton(plan) => {
            if let Some(dir) = &plan.log_dir {
                vars.insert("PROTON_LOG".into(), "1".into());
                vars.insert("PROTON_LOG_DIR".into(), text(dir));
            }
            match umu_for(plan, steam_app.as_deref()) {
                Some(umu) => {
                    umu_env(&mut vars, plan, steam_app.as_deref());
                    (Runner::Umu, text(umu), with_game(Vec::new()))
                }
                None => {
                    proton_env(&mut vars, plan);
                    let mut arguments = vec!["waitforexitandrun".to_string(), text(exe)];
                    arguments.extend_from_slice(args);
                    (
                        Runner::Proton,
                        text(&plan.tool.path.join("proton")),
                        arguments,
                    )
                }
            }
        }
    };

    let program = match wrapper.split_first() {
        Some((first, rest)) if !first.trim().is_empty() => {
            let mut wrapped = rest.to_vec();
            wrapped.push(program);
            wrapped.append(&mut arguments);
            arguments = wrapped;
            first.clone()
        }
        _ => program,
    };

    let unset = unset_for(cleaned, &vars);
    LaunchCommand {
        program,
        args: arguments,
        env: vars,
        unset,
        runner,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::compat::discovery::ToolSource;

    fn tool(name: &str, manifest: bool) -> ToolInfo {
        ToolInfo {
            name: name.into(),
            path: PathBuf::from(format!("/tools/{name}")),
            source: ToolSource::Compatibilitytools,
            has_manifest: manifest,
        }
    }

    fn found() -> Vec<ToolInfo> {
        vec![tool("Proton 9.0", true), tool("GE-Proton10-25", true)]
    }

    /// Stands in for the disk: only the listed builds and one custom folder exist
    fn inspect(path: &Path) -> Option<ToolInfo> {
        let path = if path.file_name().is_some_and(|name| name == "proton") {
            path.parent().unwrap()
        } else {
            path
        };
        found()
            .into_iter()
            .find(|tool| tool.path == path)
            .or_else(|| {
                (path == Path::new("/home/u/MyProton")).then(|| ToolInfo {
                    source: ToolSource::Custom,
                    ..tool("MyProton", false)
                })
            })
    }

    fn resolve(choice: ToolChoice) -> Result<String, CompatError> {
        resolve_tool(&choice, &found(), &inspect).map(|tool| tool.name)
    }

    fn strings(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn vars(list: &[(&str, &str)]) -> BTreeMap<String, String> {
        list.iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn plan(tool: ToolInfo, umu: bool) -> ProtonPlan {
        ProtonPlan {
            tool,
            prefix: PathBuf::from("/games/app/.proton"),
            umu: umu.then(|| PathBuf::from("/usr/bin/umu-run")),
            steam_client: "/home/u/.steam/steam".into(),
            log_dir: None,
        }
    }

    #[test]
    fn instance_choice_wins_and_must_exist() {
        let choice = ToolChoice {
            instance: Some("/tools/GE-Proton10-25"),
            default: Some("/tools/Proton 9.0"),
            ..Default::default()
        };
        assert_eq!(resolve(choice).unwrap(), "GE-Proton10-25");
        let gone = ToolChoice {
            instance: Some("/tools/GE-Proton9-1"),
            default: Some("/tools/Proton 9.0"),
            ..Default::default()
        };
        let error = resolve(gone).unwrap_err();
        assert_eq!(error.key, TOOL_MISSING);
        assert_eq!(
            error.params.get("path").map(String::as_str),
            Some("/tools/GE-Proton9-1")
        );
    }

    #[test]
    fn custom_folder_and_proton_script_paths() {
        let choice = ToolChoice {
            instance: Some("/home/u/MyProton"),
            ..Default::default()
        };
        assert_eq!(resolve(choice).unwrap(), "MyProton");
        let script = ToolChoice {
            default: Some("/tools/GE-Proton10-25/proton"),
            ..Default::default()
        };
        assert_eq!(resolve(script).unwrap(), "GE-Proton10-25");
    }

    #[test]
    fn legacy_value_is_used_only_when_it_matches() {
        let by_name = ToolChoice {
            legacy: Some("ge-proton10-25"),
            ..Default::default()
        };
        assert_eq!(resolve(by_name).unwrap(), "GE-Proton10-25");
        let by_path = ToolChoice {
            legacy: Some("/tools/GE-Proton10-25/proton"),
            ..Default::default()
        };
        assert_eq!(resolve(by_path).unwrap(), "GE-Proton10-25");
        // Anything else falls through to the default, then Automatic
        let typo = ToolChoice {
            legacy: Some("/path/to/Proton"),
            ..Default::default()
        };
        assert_eq!(resolve(typo).unwrap(), "Proton 9.0");
        let typo_with_default = ToolChoice {
            legacy: Some("Proton 7"),
            default: Some("/tools/GE-Proton10-25"),
            ..Default::default()
        };
        assert_eq!(resolve(typo_with_default).unwrap(), "GE-Proton10-25");
    }

    #[test]
    fn automatic_and_nothing_installed() {
        assert_eq!(resolve(ToolChoice::default()).unwrap(), "Proton 9.0");
        let error = resolve_tool(&ToolChoice::default(), &[], &|_| None).unwrap_err();
        assert_eq!(error.key, NO_TOOLS);
    }

    #[test]
    fn prefix_folder() {
        let exe = Path::new("/games/app/game.exe");
        let home = Path::new("/home/u");
        assert_eq!(
            prefix_dir(None, exe, home),
            Some(PathBuf::from("/games/app/.proton"))
        );
        assert_eq!(
            prefix_dir(Some("  "), exe, home),
            Some(PathBuf::from("/games/app/.proton"))
        );
        assert_eq!(
            prefix_dir(Some("~/Prefixes/app"), exe, home),
            Some(home.join("Prefixes/app"))
        );
        assert_eq!(
            prefix_dir(Some("/data/pfx"), exe, home),
            Some(PathBuf::from("/data/pfx"))
        );
    }

    #[test]
    fn direct_proton_command() {
        let command = build(
            Path::new("/games/app/game.exe"),
            &strings(&["-steam", "a b"]),
            &vars(&[
                ("WINEDLLOVERRIDES", "winhttp=n,b"),
                ("STEAM_COMPAT_DATA_PATH", "/user/value"),
            ]),
            &[],
            Layer::Proton(&plan(tool("GE-Proton10-25", true), false)),
            &Cleaned::default(),
        );
        assert_eq!(command.runner, Runner::Proton);
        assert_eq!(
            PathBuf::from(&command.program),
            Path::new("/tools/GE-Proton10-25").join("proton")
        );
        assert_eq!(
            command.args,
            strings(&["waitforexitandrun", "/games/app/game.exe", "-steam", "a b"])
        );
        // Proton's own settings win over the user's
        assert_eq!(command.env["STEAM_COMPAT_DATA_PATH"], "/games/app/.proton");
        assert_eq!(
            command.env["STEAM_COMPAT_CLIENT_INSTALL_PATH"],
            "/home/u/.steam/steam"
        );
        assert_eq!(command.env["WINEDLLOVERRIDES"], "winhttp=n,b");
        assert!(!command.env.contains_key("PROTON_LOG"));
    }

    #[test]
    fn no_steam_gives_an_empty_client_path() {
        let mut no_steam = plan(tool("GE-Proton10-25", true), false);
        no_steam.steam_client = String::new();
        let command = build(
            Path::new("/g/game.exe"),
            &[],
            &BTreeMap::new(),
            &[],
            Layer::Proton(&no_steam),
            &Cleaned::default(),
        );
        assert_eq!(command.env["STEAM_COMPAT_CLIENT_INSTALL_PATH"], "");
    }

    #[test]
    fn umu_command_and_fallback_without_manifest() {
        let command = build(
            Path::new("/games/app/game.exe"),
            &strings(&["-steam"]),
            &BTreeMap::new(),
            &[],
            Layer::Proton(&plan(tool("GE-Proton10-25", true), true)),
            &Cleaned::default(),
        );
        assert_eq!(command.runner, Runner::Umu);
        assert_eq!(command.program, "/usr/bin/umu-run");
        assert_eq!(command.args, strings(&["/games/app/game.exe", "-steam"]));
        assert_eq!(command.env["WINEPREFIX"], "/games/app/.proton");
        assert_eq!(
            command.env["PROTONPATH"],
            text(Path::new("/tools/GE-Proton10-25"))
        );
        assert_eq!(command.env["PROTON_VERB"], "waitforexitandrun");
        assert_eq!(command.env["GAMEID"], "umu-default");
        assert!(!command.env.contains_key("STEAM_COMPAT_DATA_PATH"));

        // A registry's game id is kept; the prefix and build are not theirs to set
        let registry = build(
            Path::new("/games/app/game.exe"),
            &[],
            &vars(&[("GAMEID", "umu-12345"), ("WINEPREFIX", "/elsewhere")]),
            &[],
            Layer::Proton(&plan(tool("GE-Proton10-25", true), true)),
            &Cleaned::default(),
        );
        assert_eq!(registry.env["GAMEID"], "umu-12345");
        assert_eq!(registry.env["WINEPREFIX"], "/games/app/.proton");

        // umu refuses a build without toolmanifest.vdf: run it directly
        let custom = build(
            Path::new("/games/app/game.exe"),
            &[],
            &BTreeMap::new(),
            &[],
            Layer::Proton(&plan(tool("MyProton", false), true)),
            &Cleaned::default(),
        );
        assert_eq!(custom.runner, Runner::Proton);
    }

    #[test]
    fn proton_log() {
        let mut logged = plan(tool("GE-Proton10-25", true), true);
        logged.log_dir = Some(PathBuf::from("/cfg/logs"));
        let command = build(
            Path::new("/g/game.exe"),
            &[],
            &BTreeMap::new(),
            &[],
            Layer::Proton(&logged),
            &Cleaned::default(),
        );
        assert_eq!(command.env["PROTON_LOG"], "1");
        assert_eq!(command.env["PROTON_LOG_DIR"], "/cfg/logs");
        assert_eq!(command.env["UMU_LOG"], "1");
    }

    #[test]
    fn wrapper_goes_in_front() {
        let command = build(
            Path::new("/games/app/game.exe"),
            &strings(&["-x"]),
            &BTreeMap::new(),
            &strings(&["gamemoderun", "mangohud"]),
            Layer::Proton(&plan(tool("GE-Proton10-25", true), false)),
            &Cleaned::default(),
        );
        assert_eq!(command.program, "gamemoderun");
        assert_eq!(command.args[0], "mangohud");
        assert_eq!(
            PathBuf::from(&command.args[1]),
            Path::new("/tools/GE-Proton10-25").join("proton")
        );
        assert_eq!(
            &command.args[2..],
            strings(&["waitforexitandrun", "/games/app/game.exe", "-x"])
        );

        let native = build(
            Path::new("/games/app/game.x86_64"),
            &strings(&["-x"]),
            &BTreeMap::new(),
            &strings(&["gamemoderun"]),
            Layer::Native,
            &Cleaned::default(),
        );
        assert_eq!(native.runner, Runner::Native);
        assert_eq!(native.program, "gamemoderun");
        assert_eq!(native.args, strings(&["/games/app/game.x86_64", "-x"]));
    }

    #[test]
    fn environment_layers() {
        let cleaned = Cleaned {
            set: vars(&[("PATH", "/usr/bin"), ("XDG_DATA_DIRS", "/usr/share")]),
            unset: strings(&["LD_LIBRARY_PATH", "APPDIR", "PYTHONPATH", "bad name"]),
        };
        let command = build(
            Path::new("/games/app/game.x86_64"),
            &[],
            // The registry's or user's values beat the cleaned ones
            &vars(&[
                ("LD_LIBRARY_PATH", "/games/app/lib"),
                ("PATH", "/games/app/bin:/usr/bin"),
            ]),
            &[],
            Layer::Native,
            &cleaned,
        );
        assert_eq!(command.env["PATH"], "/games/app/bin:/usr/bin");
        assert_eq!(command.env["LD_LIBRARY_PATH"], "/games/app/lib");
        assert_eq!(command.env["XDG_DATA_DIRS"], "/usr/share");
        // Only what nobody sets again is removed, and only valid names
        assert_eq!(command.unset, strings(&["APPDIR", "PYTHONPATH"]));
    }

    #[test]
    fn native_game_in_a_steam_runtime() {
        let launch = RuntimeLaunch::Container {
            command: strings(&[
                "/steam/SteamLinuxRuntime_soldier/_v2-entry-point",
                "--verb=waitforexitandrun",
                "--",
                "/steam/SteamLinuxRuntime/scout-on-soldier-entry-point-v2",
                "--",
            ]),
        };
        let command = build(
            Path::new("/games/csgo/csgo_linux64"),
            &strings(&["-game", "csgo"]),
            &BTreeMap::new(),
            &strings(&["gamemoderun"]),
            Layer::Runtime {
                launch: &launch,
                install_dir: Path::new("/games/csgo"),
            },
            &Cleaned::default(),
        );
        assert_eq!(command.runner, Runner::SteamRuntime);
        // The wrapper stays outermost, as with Steam's %command%
        assert_eq!(command.program, "gamemoderun");
        assert_eq!(
            command.args,
            strings(&[
                "/steam/SteamLinuxRuntime_soldier/_v2-entry-point",
                "--verb=waitforexitandrun",
                "--",
                "/steam/SteamLinuxRuntime/scout-on-soldier-entry-point-v2",
                "--",
                "/games/csgo/csgo_linux64",
                "-game",
                "csgo",
            ])
        );
        assert_eq!(command.env["STEAM_COMPAT_INSTALL_PATH"], "/games/csgo");
    }

    #[test]
    fn native_game_through_umu_and_scout_script() {
        let umu = RuntimeLaunch::Umu {
            umu: PathBuf::from("/usr/bin/umu-run"),
            runtime: "steamrt3",
            prefix: PathBuf::from("/data/tools/umu-prefix"),
        };
        let command = build(
            Path::new("/games/app/bin/game"),
            &strings(&["-x"]),
            &vars(&[("PROTONPATH", "GE-Proton"), ("GAMEID", "umu-730")]),
            &[],
            Layer::Runtime {
                launch: &umu,
                install_dir: Path::new("/games/app"),
            },
            &Cleaned::default(),
        );
        assert_eq!(command.runner, Runner::Umu);
        assert_eq!(command.program, "/usr/bin/umu-run");
        assert_eq!(command.args, strings(&["/games/app/bin/game", "-x"]));
        assert_eq!(command.env["UMU_NO_PROTON"], "1");
        assert_eq!(command.env["RUNTIMEPATH"], "steamrt3");
        assert_eq!(command.env["WINEPREFIX"], "/data/tools/umu-prefix");
        assert_eq!(command.env["STEAM_COMPAT_INSTALL_PATH"], "/games/app");
        assert_eq!(command.env["GAMEID"], "umu-730");
        assert!(!command.env.contains_key("PROTONPATH"));

        let script = RuntimeLaunch::Script {
            run_sh: PathBuf::from("/steam/ubuntu12_32/steam-runtime/run.sh"),
            setup: false,
        };
        let command = build(
            Path::new("/games/app/game"),
            &[],
            &BTreeMap::new(),
            &[],
            Layer::Runtime {
                launch: &script,
                install_dir: Path::new("/games/app"),
            },
            &Cleaned::default(),
        );
        assert_eq!(command.runner, Runner::ScoutScript);
        assert_eq!(command.program, "/steam/ubuntu12_32/steam-runtime/run.sh");
        assert_eq!(command.args, strings(&["/games/app/game"]));
        assert!(command.env.is_empty());
    }

    #[test]
    fn runner_names() {
        assert_eq!(
            serde_json::to_string(&Runner::SteamRuntime).unwrap(),
            "\"steam-runtime\""
        );
        assert_eq!(serde_json::to_string(&Runner::Umu).unwrap(), "\"umu\"");
    }

    #[test]
    fn steam_app_id_needs_digits() {
        assert_eq!(
            steam_app_id(&vars(&[("SteamAppId", " 730 ")])).as_deref(),
            Some("730")
        );
        assert_eq!(
            steam_app_id(&vars(&[("SteamGameId", "4465480")])).as_deref(),
            Some("4465480")
        );
        assert_eq!(steam_app_id(&vars(&[("SteamAppId", "0")])), None);
        assert_eq!(steam_app_id(&vars(&[("SteamAppId", "default")])), None);
        assert_eq!(steam_app_id(&BTreeMap::new()), None);
    }

    #[test]
    fn steam_games_run_proton_directly_while_steam_is_installed() {
        let command = build(
            Path::new("/games/csgo/csgo.exe"),
            &[],
            &vars(&[("SteamAppId", "730")]),
            &[],
            Layer::Proton(&plan(tool("GE-Proton10-25", true), true)),
            &Cleaned::default(),
        );
        assert_eq!(command.runner, Runner::Proton);
        assert_eq!(command.env["SteamAppId"], "730");
        assert_eq!(command.env["SteamGameId"], "730");
        assert_eq!(
            command.env["STEAM_COMPAT_CLIENT_INSTALL_PATH"],
            "/home/u/.steam/steam"
        );

        // No Steam: nothing to talk to, so umu still runs it, as the same app
        let mut no_steam = plan(tool("GE-Proton10-25", true), true);
        no_steam.steam_client = String::new();
        let command = build(
            Path::new("/games/csgo/csgo.exe"),
            &[],
            &vars(&[("SteamAppId", "730")]),
            &[],
            Layer::Proton(&no_steam),
            &Cleaned::default(),
        );
        assert_eq!(command.runner, Runner::Umu);
        assert_eq!(command.env["GAMEID"], "umu-730");
    }
}
