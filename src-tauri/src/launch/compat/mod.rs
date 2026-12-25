//! Running games on Linux: Proton builds (Steam's, GE-Proton, any folder),
//! umu-launcher, the Steam Linux Runtime for native games, and the exact
//! command a launch uses.
//!
//! Only Linux calls these commands. They compile everywhere, so the logic is
//! checked and tested on any system.

pub mod command;
pub mod discovery;
pub mod prefix;
pub mod runtimes;
pub mod scout;
pub mod umu;
pub mod vdf;

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, Manager};

use command::{build, prefix_dir, resolve_tool, LaunchCommand, Layer, ProtonPlan, ToolChoice};
use discovery::{find_tools, inspect, steam_client_dir, system_tool_dirs, ToolInfo};
use runtimes::{resolve_runtime, Available, RuntimeKind, RuntimeLaunch, RuntimeStatus};
use scout::{ScoutInfo, ScoutProgress};
use umu::UmuInfo;

use super::host_env;

/// An error key the frontend translates, with values for its placeholders
pub type CompatError = crate::error::CommandError;

const NOT_LINUX: &str = "errors.proton.only_supported_on_linux";

fn home() -> Result<PathBuf, CompatError> {
    dirs::home_dir().ok_or_else(|| CompatError::new("errors.proton.home_not_found"))
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, CompatError> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| CompatError::new(umu::INSTALL_FAILED))
}

/// The Wine prefix umu makes even for a native game, kept with the launcher
/// instead of in `~/Games/umu`
fn umu_native_prefix(data: &Path) -> PathBuf {
    data.join("tools").join("umu-prefix")
}

/// The `PATH` an AppImage did not change
fn host_path() -> Option<String> {
    let cleaned = host_env::clean_current();
    if cleaned.unset.iter().any(|name| name == "PATH") {
        None
    } else {
        cleaned
            .set
            .get("PATH")
            .cloned()
            .or_else(|| std::env::var("PATH").ok())
    }
}

/// The umu to use, looked up on the host's `PATH`
fn find_umu(app: &tauri::AppHandle, home: &Path) -> Option<UmuInfo> {
    umu::find(host_path().as_deref(), home, &data_dir(app).ok()?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatStatus {
    /// Every Proton build found
    pub tools: Vec<ToolInfo>,
    /// The folder of the build "Automatic" picks
    pub automatic: Option<PathBuf>,
    pub umu: Option<UmuInfo>,
    /// The version the launcher installs
    pub umu_version: &'static str,
    /// `major.minor` of the host's `python3`, which umu needs
    pub python: Option<String>,
    /// What a native game asking for each Steam Linux Runtime runs with
    pub runtimes: Vec<RuntimeStatus>,
    /// The launcher's own scout copy
    pub scout: Option<ScoutInfo>,
}

/// Everything that can run a native game in a runtime, found now
struct FoundRuntimes {
    steam: Vec<runtimes::SteamRuntime>,
    steam_scripts: Vec<PathBuf>,
    umu: Option<PathBuf>,
    umu_prefix: PathBuf,
    scout: Option<ScoutInfo>,
}

impl FoundRuntimes {
    fn find(home: &Path, data: &Path, umu: Option<PathBuf>) -> Self {
        Self {
            steam: runtimes::steam_runtimes(home),
            steam_scripts: runtimes::steam_scout_scripts(home),
            umu,
            umu_prefix: umu_native_prefix(data),
            scout: scout::find_managed(&scout::managed_root(data)),
        }
    }

    fn available(&self) -> Available<'_> {
        Available {
            steam: &self.steam,
            steam_scripts: &self.steam_scripts,
            umu: self.umu.as_deref(),
            umu_prefix: self.umu_prefix.clone(),
            managed_scout: self.scout.as_ref().map(|scout| scout.path.as_path()),
        }
    }
}

/// What Linux has for running Windows games
#[tauri::command]
pub async fn compat_status(app: tauri::AppHandle) -> Result<CompatStatus, CompatError> {
    if !cfg!(target_os = "linux") {
        return Err(NOT_LINUX.into());
    }
    let home = home()?;
    tauri::async_runtime::spawn_blocking(move || {
        let tools = find_tools(&home, &system_tool_dirs());
        let automatic = discovery::automatic(&tools).map(|tool| tool.path.clone());
        let umu = find_umu(&app, &home);
        let found = data_dir(&app).ok().map(|data| {
            FoundRuntimes::find(&home, &data, umu.as_ref().map(|umu| umu.path.clone()))
        });
        CompatStatus {
            umu,
            tools,
            automatic,
            umu_version: umu::UMU_VERSION,
            python: umu::python_version(),
            runtimes: found
                .as_ref()
                .map(|found| runtimes::status(&found.available()))
                .unwrap_or_default(),
            scout: found.and_then(|found| found.scout),
        }
    })
    .await
    .map_err(|_| CompatError::new("errors.proton.failed"))
}

/// Runs blocking file work (deleting a prefix, say) on a thread of its own,
/// off the async runtime's
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CompatError> + Send + 'static,
) -> Result<T, CompatError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| CompatError::new("errors.unknown"))?
}

/// A folder the user picked, when it holds a Proton build
#[tauri::command(async)]
pub fn compat_inspect(path: String) -> Result<ToolInfo, CompatError> {
    inspect(Path::new(&path))
        .ok_or_else(|| CompatError::with_params("errors.proton.invalid_tool", &[("path", &path)]))
}

/// What `launch_command` starts (see `super::start`)
pub struct LaunchRequest {
    pub exe: PathBuf,
    pub args: Vec<String>,
    /// Windows files, which run through Proton
    pub windows: bool,
    /// The registry's and the user's variables
    pub env: BTreeMap<String, String>,
    pub wrapper: Vec<String>,
    pub proton: ProtonRequest,
    /// The Steam Linux Runtime a native game runs in: scout, soldier,
    /// sniper or steamrt4; none without
    pub runtime: Option<String>,
    /// The instance's folder
    pub install_dir: PathBuf,
}

/// The Proton build and prefix a Windows game uses
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProtonRequest {
    /// Chosen for the instance in the picker
    pub tool: Option<String>,
    /// The instance's old free-text Proton field
    pub legacy_tool: Option<String>,
    /// The launcher's default
    pub default_tool: Option<String>,
    /// The instance's own prefix folder
    pub prefix: Option<String>,
    #[serde(default)]
    pub proton_log: bool,
}

/// How a Windows game runs through Proton: which build, which prefix
/// (created when missing), and with umu or not
fn proton_plan(
    app: &tauri::AppHandle,
    exe: &Path,
    request: &ProtonRequest,
) -> Result<ProtonPlan, CompatError> {
    if !exe.is_file() {
        return Err(CompatError::new("errors.proton.executable_not_found"));
    }
    let home = home()?;
    let tools = find_tools(&home, &system_tool_dirs());
    let choice = ToolChoice {
        instance: request.tool.as_deref(),
        legacy: request.legacy_tool.as_deref(),
        default: request.default_tool.as_deref(),
    };
    let tool = resolve_tool(&choice, &tools, &inspect)?;
    let prefix = prefix_dir(request.prefix.as_deref(), exe, &home)
        .ok_or_else(|| CompatError::new("errors.proton.parent_dir_not_found"))?;
    Ok(ProtonPlan {
        tool,
        prefix: ready_prefix(&prefix)?,
        umu: find_umu(app, &home).map(|umu| umu.path),
        steam_client: steam_client_dir(&home),
        log_dir: request
            .proton_log
            .then(|| super::start::logs_dir(app))
            .flatten(),
    })
}

/// The prefix folder, created when missing, as its real path
fn ready_prefix(path: &Path) -> Result<PathBuf, CompatError> {
    if !path.exists() {
        std::fs::create_dir_all(path)
            .map_err(|_| CompatError::new("errors.proton.create_prefix_failed"))?;
    }
    if !path.is_dir() {
        return Err(CompatError::new("errors.proton.prefix_not_directory"));
    }
    path.canonicalize()
        .map_err(|_| CompatError::new("errors.proton.canonicalize_prefix_failed"))
}

/// The command that starts a game on Linux
pub fn launch_command(
    app: &tauri::AppHandle,
    request: LaunchRequest,
) -> Result<LaunchCommand, CompatError> {
    if !cfg!(target_os = "linux") {
        return Err(NOT_LINUX.into());
    }
    let exe = request.exe;
    let cleaned = host_env::clean_current();
    let wrapper: Vec<String> = request
        .wrapper
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect();
    let runtime = request
        .runtime
        .as_deref()
        .and_then(RuntimeKind::parse)
        .filter(|_| !request.windows);
    let plan = if request.windows {
        Some(proton_plan(app, &exe, &request.proton)?)
    } else {
        None
    };
    let runtime_launch = match runtime {
        Some(kind) => {
            let home = home()?;
            let data = data_dir(app)?;
            let found = FoundRuntimes::find(&home, &data, find_umu(app, &home).map(|umu| umu.path));
            let launch = resolve_runtime(kind, &found.available())?;
            match &launch {
                // The launcher's copy: its libraries checked against the system's
                RuntimeLaunch::Script {
                    run_sh,
                    setup: true,
                } => scout::setup(run_sh),
                RuntimeLaunch::Umu { prefix, .. } => {
                    std::fs::create_dir_all(prefix)
                        .map_err(|_| CompatError::new("errors.proton.create_prefix_failed"))?;
                }
                _ => {}
            }
            Some(launch)
        }
        None => None,
    };
    let layer = match (&plan, &runtime_launch) {
        (Some(plan), _) => Layer::Proton(plan),
        (None, Some(launch)) => Layer::Runtime {
            launch,
            install_dir: &request.install_dir,
        },
        (None, None) => Layer::Native,
    };
    Ok(build(
        &exe,
        &request.args,
        &request.env,
        &wrapper,
        layer,
        &cleaned,
    ))
}

/// What `prefix_command` runs (see `super::start`)
pub struct PrefixRequest {
    /// The game's file: the prefix is next to it by default
    pub exe: PathBuf,
    /// The registry's and the user's variables, as for a launch
    pub env: BTreeMap<String, String>,
    pub proton: ProtonRequest,
    /// winecfg or winetricks
    pub action: String,
    /// winetricks' verbs
    pub verbs: Vec<String>,
}

/// The command that runs winecfg or winetricks in a game's prefix
pub fn prefix_command(
    app: &tauri::AppHandle,
    request: PrefixRequest,
) -> Result<LaunchCommand, CompatError> {
    if !cfg!(target_os = "linux") {
        return Err(NOT_LINUX.into());
    }
    let action = match request.action.as_str() {
        "winecfg" => prefix::PrefixAction::Winecfg,
        "winetricks" => prefix::PrefixAction::Winetricks(
            request
                .verbs
                .into_iter()
                .filter(|verb| !verb.is_empty())
                .collect(),
        ),
        _ => return Err(CompatError::new("errors.proton.failed")),
    };
    let plan = proton_plan(app, &request.exe, &request.proton)?;
    let winetricks = umu::find_program("winetricks", host_path().as_deref(), &home()?);
    prefix::prefix_command(
        &plan,
        &action,
        &request.env,
        &host_env::clean_current(),
        winetricks.as_deref(),
    )
}

/// Folders a prefix may be neither of nor hold: resetting it would delete
/// them with it
fn protected_dirs(app: &tauri::AppHandle, install_dir: &str) -> Result<Vec<PathBuf>, CompatError> {
    // Without a home folder nothing could be refused for holding it
    home()?;
    let mut dirs = super::paths::shared_dirs(app);
    dirs.push(PathBuf::from(install_dir));
    Ok(dirs)
}

/// Checks a prefix folder the user typed before it is saved. Returns where
/// it really is.
#[tauri::command(async)]
pub fn compat_check_prefix(
    app: tauri::AppHandle,
    path: String,
    install_dir: String,
) -> Result<String, CompatError> {
    let home = home()?;
    let prefix = prefix_dir(Some(&path), Path::new(""), &home)
        .ok_or_else(|| CompatError::with_params(prefix::PROTECTED, &[("path", &path)]))?;
    let real = prefix::check_new_location(&prefix, &protected_dirs(&app, &install_dir)?)?;
    Ok(real.to_string_lossy().into_owned())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetRequest {
    pub exe: String,
    /// The instance's own prefix folder
    pub prefix: Option<String>,
    pub install_dir: String,
}

/// Empties a game's prefix, so its next launch makes a new one. Refuses a
/// folder that is not a prefix. Resolves false when there was none.
#[tauri::command]
pub async fn compat_reset_prefix(
    app: tauri::AppHandle,
    request: ResetRequest,
) -> Result<bool, CompatError> {
    if !cfg!(target_os = "linux") {
        return Err(NOT_LINUX.into());
    }
    let home = home()?;
    let prefix = prefix_dir(request.prefix.as_deref(), Path::new(&request.exe), &home)
        .ok_or_else(|| CompatError::new("errors.proton.parent_dir_not_found"))?;
    let protected = protected_dirs(&app, &request.install_dir)?;
    blocking(move || prefix::reset(&prefix, &protected)).await
}

/// Installs the launcher's own copy of umu-launcher
#[tauri::command]
pub async fn umu_install(app: tauri::AppHandle) -> Result<UmuInfo, CompatError> {
    if !cfg!(target_os = "linux") {
        return Err(NOT_LINUX.into());
    }
    let root = umu::managed_root(&data_dir(&app)?);
    Ok(umu::install(&root).await?)
}

/// Removes the launcher's own copy of umu-launcher
#[tauri::command]
pub async fn umu_remove(app: tauri::AppHandle) -> Result<(), CompatError> {
    let root = umu::managed_root(&data_dir(&app)?);
    blocking(move || Ok(umu::remove(&root)?)).await
}

/// Downloads Valve's scout runtime for native games that need it
#[tauri::command]
pub async fn scout_install(
    app: tauri::AppHandle,
    channel: Channel<ScoutProgress>,
) -> Result<ScoutInfo, CompatError> {
    if !cfg!(target_os = "linux") {
        return Err(NOT_LINUX.into());
    }
    let root = scout::managed_root(&data_dir(&app)?);
    Ok(scout::install(&root, move |progress| {
        let _ = channel.send(progress);
    })
    .await?)
}

/// Removes the launcher's scout runtime
#[tauri::command]
pub async fn scout_remove(app: tauri::AppHandle) -> Result<(), CompatError> {
    let root = scout::managed_root(&data_dir(&app)?);
    blocking(move || Ok(scout::remove(&root)?)).await
}
