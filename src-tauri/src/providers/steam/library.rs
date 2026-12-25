//! Games Steam itself installed: found through its library folders, and
//! copied from there into the launcher's own folder. Steam's copy is only
//! ever read: updating, patching or uninstalling it would break it for Steam.

use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

use crate::{
    download::{wait_cancelled, DownloadCancels, DownloadState},
    error::CommandError,
    files::{
        confine::{existing_file, is_plain_name, relative_segments},
        filter::{file_list, selected_files},
        keep::INVALID_PATTERN,
        relocate::{copy_folder, free_target, measure, Wanted, FAILED as MOVE_FAILED},
        rules::Rules,
    },
    launch::compat::{
        discovery::library_folders,
        vdf::{self, Value},
    },
    providers::steam::manifest::load_depot,
};

const FAILED: &str = "errors.steam_copy.failed";
const GONE: &str = "errors.steam_copy.gone";
const INSIDE_STEAM: &str = "errors.steam_copy.inside_steam";

/// Every file of the app is there (Steam's StateFlags)
const FULLY_INSTALLED: u64 = 4;

/// A game in one of Steam's libraries
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamGame {
    app_id: u32,
    name: String,
    dir: PathBuf,
    size: u64,
    /// Of the files asked about, those in it
    present: Vec<String>,
    /// The manifest each of its depots is at, by depot id: its version
    manifests: BTreeMap<String, String>,
}

/// A depot at the version the registry wants
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WantedDepot {
    app_id: u32,
    depot_id: u32,
    branch: Option<String>,
    manifest_id: String,
    files: Option<Vec<String>>,
    path: Option<String>,
    #[serde(default)]
    anonymous: bool,
}

#[cfg(windows)]
fn registry_text(
    root: windows::Win32::System::Registry::HKEY,
    key: &str,
    name: &str,
) -> Option<String> {
    use windows::{
        core::HSTRING,
        Win32::System::Registry::{RegGetValueW, RRF_RT_REG_SZ},
    };
    let mut buffer = [0u16; 1024];
    let mut bytes = std::mem::size_of_val(&buffer) as u32;
    // SAFETY: the buffer is as long as `bytes` says, and outlives the call
    unsafe {
        RegGetValueW(
            root,
            &HSTRING::from(key),
            &HSTRING::from(name),
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
        .ok()
        .ok()?;
    }
    let length = buffer.iter().position(|unit| *unit == 0)?;
    String::from_utf16(&buffer[..length]).ok()
}

/// Where Steam may be installed on this machine
pub(crate) fn steam_roots() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        [
            registry_text(HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
            registry_text(
                HKEY_LOCAL_MACHINE,
                r"SOFTWARE\WOW6432Node\Valve\Steam",
                "InstallPath",
            ),
        ]
        .into_iter()
        .flatten()
        .map(PathBuf::from)
        .chain(
            ["ProgramFiles(x86)", "ProgramFiles"]
                .into_iter()
                .filter_map(std::env::var_os)
                .map(|dir| PathBuf::from(dir).join("Steam")),
        )
        .collect()
    }
    #[cfg(not(windows))]
    {
        let roots = dirs::home_dir()
            .map(|home| crate::launch::compat::discovery::steam_roots(&home))
            .unwrap_or_default();
        #[cfg(target_os = "macos")]
        let roots = roots
            .into_iter()
            .chain(dirs::data_dir().map(|dir| dir.join("Steam")))
            .collect();
        roots
    }
}

/// The libraries of those installations, each once
fn libraries(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    roots
        .iter()
        .filter(|root| root.is_dir())
        .flat_map(|root| library_folders(root))
        .filter(|dir| seen.insert(fs::canonicalize(dir).unwrap_or_else(|_| dir.clone())))
        .collect()
}

/// The app in a library, when all of it is there
fn game_in(library: &Path, app_id: u32, files: &[String]) -> Option<SteamGame> {
    let steamapps = library.join("steamapps");
    let text = fs::read_to_string(steamapps.join(format!("appmanifest_{app_id}.acf"))).ok()?;
    let manifest = vdf::parse(&text)?;
    let state = manifest.get("AppState")?;
    let field = |name: &str| state.get(name).and_then(Value::as_str);
    let number = |name: &str| field(name).and_then(|text| text.parse::<u64>().ok());
    if number("StateFlags")? & FULLY_INSTALLED == 0 {
        return None;
    }
    let folder = field("installdir").filter(|name| is_plain_name(name))?;
    let dir = steamapps.join("common").join(folder);
    let root = fs::canonicalize(&dir).ok().filter(|dir| dir.is_dir())?;
    Some(SteamGame {
        app_id,
        name: field("name").unwrap_or(folder).to_string(),
        size: number("SizeOnDisk")
            .filter(|size| *size > 0)
            .or_else(|| measure(&root).ok().map(|size| size.bytes))
            .unwrap_or_default(),
        present: files
            .iter()
            .filter(|file| matches!(existing_file(&root, file), Ok(Some(_))))
            .cloned()
            .collect(),
        manifests: state
            .get("InstalledDepots")
            .map(Value::entries)
            .unwrap_or_default()
            .iter()
            .filter_map(|(depot, value)| {
                let manifest = value.get("manifest")?.as_str()?;
                Some((depot.clone(), manifest.to_string()))
            })
            .collect(),
        dir: dunce::simplified(&dir).to_path_buf(),
    })
}

fn find(roots: &[PathBuf], app_ids: &[u32], files: &[String]) -> Vec<SteamGame> {
    let libraries = libraries(roots);
    app_ids
        .iter()
        .filter_map(|id| {
            libraries
                .iter()
                .find_map(|library| game_in(library, *id, files))
        })
        .collect()
}

/// A path as the files of two versions are compared: any case, "/" slashes
fn compared(path: &str) -> String {
    path.replace('\\', "/").to_lowercase()
}

/// The files the depots have, as `compared` paths from the instance folder
async fn depot_files(
    account: Option<&str>,
    depots: Vec<WantedDepot>,
) -> Result<HashSet<String>, CommandError> {
    let mut names = HashSet::new();
    for depot in depots {
        let opened = load_depot(
            account.filter(|_| !depot.anonymous),
            depot.app_id,
            depot.depot_id,
            depot.branch.as_deref(),
            &depot.manifest_id,
        )
        .await?;
        let list = file_list(depot.files);
        let selected = selected_files(&opened.manifest.files, list.as_deref())?;
        let folder = match depot.path.as_deref().map(str::trim) {
            None | Some("") => String::new(),
            Some(path) => format!("{}/", relative_segments(path)?.join("/")),
        };
        names.extend(
            opened
                .manifest
                .files
                .iter()
                .filter(|file| {
                    selected
                        .as_ref()
                        .is_none_or(|names| names.contains(&file.filename))
                })
                .map(|file| compared(&format!("{folder}{}", file.filename))),
        );
    }
    Ok(names)
}

/// Copies the app's folder, or the files of it that are `wanted`, to
/// `target`, which is missing or empty
fn copy(
    roots: &[PathBuf],
    app_id: u32,
    target: &Path,
    wanted: Wanted,
    cancel: &tokio::sync::watch::Receiver<bool>,
    send: &dyn Fn(DownloadState),
) -> Result<(), CommandError> {
    let game = find(roots, &[app_id], &[])
        .pop()
        .ok_or_else(|| CommandError::new(GONE))?;
    let source = fs::canonicalize(&game.dir).map_err(|_| CommandError::new(GONE))?;
    let target = free_target(target)?;
    let in_steam = libraries(roots)
        .iter()
        .filter_map(|dir| fs::canonicalize(dir.join("steamapps")).ok())
        .any(|dir| target.starts_with(dir));
    if in_steam || target.starts_with(&source) || source.starts_with(&target) {
        return Err(INSIDE_STEAM.into());
    }
    copy_folder(&source, &target, wanted, cancel, send).map_err(|mut error| {
        // The words for a move don't fit: nothing leaves Steam's folder
        if error.key == MOVE_FAILED {
            error.key = FAILED.into();
        }
        error
    })
}

/// The apps Steam has installed, of those asked about, and which of `files`
/// (paths in the game's folder) each has
#[tauri::command]
pub async fn find_steam_games(app_ids: Vec<u32>, files: Vec<String>) -> Vec<SteamGame> {
    tauri::async_runtime::spawn_blocking(move || find(&steam_roots(), &app_ids, &files))
        .await
        .unwrap_or_default()
}

/// Copies a game out of Steam's library. With `only`, just the files those
/// depots have and the ones `keep` lists: what another version left out
/// would stay in the folder otherwise, as a download removes nothing.
/// `cancel_download` with `download_id` stops it; what was copied goes again
/// then, or when it fails.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn copy_steam_game(
    app: tauri::AppHandle,
    cancels: tauri::State<'_, DownloadCancels>,
    app_id: u32,
    target: String,
    account_name: Option<String>,
    only: Option<Vec<WantedDepot>>,
    keep: Vec<String>,
    download_id: String,
    channel: Channel<DownloadState>,
) -> Result<(), CommandError> {
    let rules = Rules::parse(&keep).map_err(|_| CommandError::new(INVALID_PATTERN))?;
    crate::providers::torrent::seed::stop_in(&app, &target).await;
    let (run, mut cancel) = cancels.register(&download_id);
    // Read before anything is copied: a failure costs nothing then
    let names = match only {
        None => None,
        Some(depots) => {
            let read = tokio::select! {
                read = depot_files(account_name.as_deref(), depots) => read,
                _ = wait_cancelled(&mut cancel) => Err("errors.download.cancelled".into()),
            };
            match read {
                Ok(names) => Some(names),
                Err(error) => {
                    cancels.release(&download_id, run);
                    return Err(error);
                }
            }
        }
    };
    let copied = tauri::async_runtime::spawn_blocking(move || {
        let listed = names.map(|names| {
            move |path: &str| names.contains(&compared(path)) || rules.matches_file(path)
        });
        copy(
            &steam_roots(),
            app_id,
            Path::new(&target),
            listed.as_ref().map(|listed| listed as _),
            &cancel,
            &|state| {
                let _ = channel.send(state);
            },
        )
    })
    .await
    .unwrap_or_else(|_| {
        Err(CommandError::new(FAILED)
            .with("path", "")
            .with("reason", ""))
    });
    cancels.release(&download_id, run);
    copied
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use tokio::sync::watch;

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// A Steam installation with a second library, made up in a folder
    fn steam(dir: &Path) -> Vec<PathBuf> {
        let (root, second) = (dir.join("Steam"), dir.join("Second"));
        let listed = second.to_string_lossy().replace('\\', "\\\\");
        write(
            &root.join("steamapps/libraryfolders.vdf"),
            &format!(r#""libraryfolders" {{ "1" {{ "path" "{listed}" }} }}"#),
        );
        let app = |library: &Path, id: u32, flags: u32, folder: &str| {
            write(
                &library.join(format!("steamapps/appmanifest_{id}.acf")),
                &format!(
                    r#""AppState" {{ "appid" "{id}" "name" "Game {id}" "StateFlags" "{flags}" "installdir" "{folder}" "SizeOnDisk" "9" "InstalledDepots" {{ "{id}1" {{ "manifest" "77" "size" "9" }} }} }}"#
                ),
            );
        };
        app(&second, 10, 4, "Ten");
        write(&second.join("steamapps/common/Ten/game.exe"), "game");
        write(&second.join("steamapps/common/Ten/data/a.bin"), "level");
        // Still downloading, gone from disk, and one that leaves the folder
        app(&root, 20, 1026, "Twenty");
        write(&root.join("steamapps/common/Twenty/game.exe"), "half");
        app(&root, 30, 4, "Thirty");
        app(&root, 40, 4, "../..");
        vec![root, dir.join("nowhere")]
    }

    #[test]
    fn finds_whole_games_in_every_library() {
        let dir = scratch("steam-find");
        let roots = steam(&dir);
        let files = ["game.exe".to_string(), "../x".into(), "other.exe".into()];
        let found = find(&roots, &[10, 20, 30, 40, 50], &files);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].app_id, found[0].size), (10, 9));
        assert_eq!(found[0].name, "Game 10");
        assert_eq!(found[0].present, ["game.exe"]);
        assert_eq!(found[0].manifests, [("101".into(), "77".into())].into());
        assert!(found[0].dir.ends_with("steamapps/common/Ten"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn copies_and_leaves_steams_own_alone() {
        let dir = scratch("steam-copy");
        let roots = steam(&dir);
        let (tx, cancel) = watch::channel(false);
        let target = dir.join("games/ten");
        copy(&roots, 10, &target, None, &cancel, &|_| {}).unwrap();
        assert_eq!(fs::read(target.join("data/a.bin")).unwrap(), b"level");
        let original = dir.join("Second/steamapps/common/Ten");
        assert!(original.join("game.exe").is_file());

        let key = |id, target: &Path| {
            copy(&roots, id, target, None, &cancel, &|_| {})
                .unwrap_err()
                .key
        };
        // Never over files, into Steam's folders, or a game that isn't there
        assert_eq!(key(10, &target), "errors.move.target_used");
        assert_eq!(
            key(10, &dir.join("Steam/steamapps/common/New")),
            INSIDE_STEAM
        );
        assert_eq!(key(30, &dir.join("games/thirty")), GONE);

        // Only the files wanted, and no folder left empty
        let some = dir.join("games/some");
        let wanted = |path: &str| path == "game.exe";
        copy(&roots, 10, &some, Some(&wanted), &cancel, &|_| {}).unwrap();
        assert!(some.join("game.exe").is_file());
        assert!(!some.join("data").exists());

        tx.send(true).unwrap();
        let stopped = dir.join("games/stopped");
        assert_eq!(key(10, &stopped), "errors.download.cancelled");
        assert!(!stopped.exists());
        assert!(original.join("game.exe").is_file());
        fs::remove_dir_all(dir).unwrap();
    }
}
