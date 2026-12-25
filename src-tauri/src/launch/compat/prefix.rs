//! Working on a Windows game's Proton prefix: winecfg, winetricks, and
//! resetting it.
//!
//! A custom prefix is a folder the user typed, and resetting deletes what
//! is in it, so where a prefix may be is checked here, both when it is
//! saved and before anything is deleted.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use super::{
    command::{
        proton_env, steam_app_id, text, umu_env, umu_for, unset_for, LaunchCommand, ProtonPlan,
        Runner,
    },
    CompatError,
};
use crate::launch::{host_env::Cleaned, paths::outside_protected};

pub const PROTECTED: &str = "errors.proton.prefix_protected";
pub const NOT_A_PREFIX: &str = "errors.proton.not_a_prefix";
pub const NOT_EMPTY: &str = "errors.proton.prefix_not_empty";
pub const NOT_CREATED: &str = "errors.proton.prefix_not_created";
pub const WINETRICKS_MISSING: &str = "errors.proton.winetricks_missing";
pub const VERBS_NEEDED: &str = "errors.proton.winetricks_verbs_needed";
pub const WINE_MISSING: &str = "errors.proton.wine_not_found";
pub const RESET_FAILED: &str = "errors.proton.reset_failed";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PrefixAction {
    Winecfg,
    /// winetricks with these verbs; its own window without any
    Winetricks(Vec<String>),
}

/// The folder of a Proton build's own `wine` and `wineserver`
pub fn wine_bin(tool: &Path) -> Option<PathBuf> {
    ["files/bin", "files/bin-wow64", "dist/bin"]
        .iter()
        .map(|dir| tool.join(dir))
        .find(|dir| dir.join("wine").is_file() && dir.join("wineserver").is_file())
}

/// The winetricks umu runs: only the copy a build ships for its fixes
/// (umu would otherwise download one)
fn umu_winetricks(plan: &ProtonPlan) -> bool {
    plan.tool
        .path
        .join("protonfixes")
        .join("winetricks")
        .is_file()
}

/// The command that runs a tool in the prefix of `plan`, with the same
/// runner a launch of the game would use where it can
pub fn prefix_command(
    plan: &ProtonPlan,
    action: &PrefixAction,
    env: &BTreeMap<String, String>,
    cleaned: &Cleaned,
    system_winetricks: Option<&Path>,
) -> Result<LaunchCommand, CompatError> {
    let mut vars = cleaned.set.clone();
    vars.extend(env.iter().map(|(k, v)| (k.clone(), v.clone())));
    if let Some(dir) = &plan.log_dir {
        vars.insert("PROTON_LOG".into(), "1".into());
        vars.insert("PROTON_LOG_DIR".into(), text(dir));
    }
    let steam_app = steam_app_id(&vars);
    let umu = umu_for(plan, steam_app.as_deref());
    let (runner, program, args) = match (action, umu) {
        (PrefixAction::Winecfg, Some(umu)) => {
            umu_env(&mut vars, plan, steam_app.as_deref());
            (Runner::Umu, text(umu), vec!["winecfg".to_string()])
        }
        (PrefixAction::Winecfg, None) => {
            proton_env(&mut vars, plan);
            (
                Runner::Proton,
                text(&plan.tool.path.join("proton")),
                vec!["run".to_string(), "winecfg".to_string()],
            )
        }
        // umu 1.4.4 fails on winetricks without verbs (is_installed_verb
        // raises), so its own window needs the system's winetricks
        (PrefixAction::Winetricks(verbs), Some(umu))
            if umu_winetricks(plan) && !verbs.is_empty() =>
        {
            umu_env(&mut vars, plan, steam_app.as_deref());
            let mut args = vec!["winetricks".to_string()];
            args.extend_from_slice(verbs);
            (Runner::Umu, text(umu), args)
        }
        (PrefixAction::Winetricks(verbs), umu) => {
            let winetricks = system_winetricks.ok_or_else(|| {
                CompatError::new(if umu.is_some() && umu_winetricks(plan) {
                    VERBS_NEEDED
                } else {
                    WINETRICKS_MISSING
                })
            })?;
            let pfx = plan.prefix.join("pfx");
            // winetricks on its own would make a plain Wine prefix, which
            // Proton then would not take as its own
            if fs::symlink_metadata(&pfx).is_err() {
                return Err(CompatError::new(NOT_CREATED));
            }
            let bin = wine_bin(&plan.tool.path).ok_or_else(|| {
                CompatError::with_params(WINE_MISSING, &[("path", &text(&plan.tool.path))])
            })?;
            vars.insert("WINEPREFIX".into(), text(&pfx));
            vars.insert("WINE".into(), text(&bin.join("wine")));
            vars.insert("WINELOADER".into(), text(&bin.join("wine")));
            vars.insert("WINESERVER".into(), text(&bin.join("wineserver")));
            (Runner::Native, text(winetricks), verbs.clone())
        }
    };
    let unset = unset_for(cleaned, &vars);
    Ok(LaunchCommand {
        program,
        args,
        env: vars,
        unset,
        runner,
    })
}

/// Checks where a prefix is. Deleting it must never take `protected` (the
/// home folder, the instance's folder, the launcher's own) with it, so the
/// prefix may not be one of them, nor a folder that holds one, nor the
/// root. Returns where it really is.
pub fn check_location(prefix: &Path, protected: &[PathBuf]) -> Result<PathBuf, CompatError> {
    outside_protected(prefix, protected)
        .ok_or_else(|| CompatError::with_params(PROTECTED, &[("path", &text(prefix))]))
}

/// Checks a prefix folder the user chose, before it is saved: on top of
/// `check_location`, it must not exist yet, be empty, or be a prefix
/// already. Proton fills any folder it is given, after which Reset would
/// take it for a prefix and empty everything else in it.
pub fn check_new_location(prefix: &Path, protected: &[PathBuf]) -> Result<PathBuf, CompatError> {
    let real = check_location(prefix, protected)?;
    let usable = match fs::read_dir(&real) {
        Ok(mut entries) => entries.next().is_none() || looks_like_prefix(&real),
        // Not there yet: made on the first launch
        Err(_) => fs::symlink_metadata(&real).is_err(),
    };
    if usable {
        Ok(real)
    } else {
        Err(CompatError::with_params(
            NOT_EMPTY,
            &[("path", &text(prefix))],
        ))
    }
}

/// Whether a folder is what Proton or umu made as compat data: `pfx` with
/// Proton's own files, or (umu's, where `pfx` links back to the folder)
/// `drive_c` with them
pub fn looks_like_prefix(dir: &Path) -> bool {
    let proton_files = ["version", "config_info", "tracked_files"]
        .iter()
        .any(|name| dir.join(name).is_file());
    let has_pfx = fs::symlink_metadata(dir.join("pfx")).is_ok();
    (has_pfx && (proton_files || dir.join("pfx").join("drive_c").is_dir()))
        || (dir.join("drive_c").is_dir() && proton_files)
}

/// Empties a prefix folder so the next launch makes a new one. The folder
/// itself stays, as it may be a link the user made. Returns false when
/// there was nothing to reset.
pub fn reset(prefix: &Path, protected: &[PathBuf]) -> Result<bool, CompatError> {
    if fs::symlink_metadata(prefix).is_err() {
        return Ok(false);
    }
    let real = check_location(prefix, protected)?;
    if !looks_like_prefix(&real) {
        return Err(CompatError::with_params(
            NOT_A_PREFIX,
            &[("path", &text(prefix))],
        ));
    }
    let failed = || CompatError::with_params(RESET_FAILED, &[("path", &text(prefix))]);
    for entry in fs::read_dir(&real).map_err(|_| failed())? {
        let entry = entry.map_err(|_| failed())?;
        // Not followed: `pfx` may link back to this folder
        let kind = entry.file_type().map_err(|_| failed())?;
        let path = entry.path();
        if kind.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        }
        .map_err(|_| failed())?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::compat::discovery::{ToolInfo, ToolSource};

    use std::sync::atomic::{AtomicU32, Ordering};

    /// A fresh folder, removed again when the test ends
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "launcher-prefix-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn strings(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn plan(tool: &Path, prefix: &Path, umu: bool) -> ProtonPlan {
        ProtonPlan {
            tool: ToolInfo {
                name: "GE-Proton10-25".into(),
                path: tool.to_path_buf(),
                source: ToolSource::Compatibilitytools,
                has_manifest: true,
            },
            prefix: prefix.to_path_buf(),
            umu: umu.then(|| PathBuf::from("/usr/bin/umu-run")),
            steam_client: String::new(),
            log_dir: None,
        }
    }

    fn touch(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
    }

    #[test]
    fn winecfg_with_umu_and_proton() {
        let dir = TempDir::new();
        let tool = dir.path().join("GE");
        let prefix = dir.path().join(".proton");
        let command = prefix_command(
            &plan(&tool, &prefix, true),
            &PrefixAction::Winecfg,
            &BTreeMap::new(),
            &Cleaned::default(),
            None,
        )
        .unwrap();
        assert_eq!(command.runner, Runner::Umu);
        assert_eq!(command.args, strings(&["winecfg"]));
        assert_eq!(command.env["WINEPREFIX"], text(&prefix));
        assert_eq!(command.env["PROTONPATH"], text(&tool));

        let command = prefix_command(
            &plan(&tool, &prefix, false),
            &PrefixAction::Winecfg,
            &BTreeMap::new(),
            &Cleaned::default(),
            None,
        )
        .unwrap();
        assert_eq!(command.runner, Runner::Proton);
        assert_eq!(PathBuf::from(&command.program), tool.join("proton"));
        assert_eq!(command.args, strings(&["run", "winecfg"]));
        assert_eq!(command.env["STEAM_COMPAT_DATA_PATH"], text(&prefix));
    }

    #[test]
    fn winetricks_through_umu_or_the_systems() {
        let dir = TempDir::new();
        let tool = dir.path().join("GE");
        let prefix = dir.path().join(".proton");
        let verbs = PrefixAction::Winetricks(strings(&["-q", "corefonts"]));
        let system = PathBuf::from("/usr/bin/winetricks");

        // Neither umu's (the build ships none) nor the system's
        let error = prefix_command(
            &plan(&tool, &prefix, true),
            &verbs,
            &BTreeMap::new(),
            &Cleaned::default(),
            None,
        )
        .unwrap_err();
        assert_eq!(error.key, WINETRICKS_MISSING);

        // The system's needs a prefix Proton already made
        let error = prefix_command(
            &plan(&tool, &prefix, true),
            &verbs,
            &BTreeMap::new(),
            &Cleaned::default(),
            Some(&system),
        )
        .unwrap_err();
        assert_eq!(error.key, NOT_CREATED);

        // ...and the build's own Wine
        fs::create_dir_all(prefix.join("pfx")).unwrap();
        let error = prefix_command(
            &plan(&tool, &prefix, false),
            &verbs,
            &BTreeMap::new(),
            &Cleaned::default(),
            Some(&system),
        )
        .unwrap_err();
        assert_eq!(error.key, WINE_MISSING);

        touch(&tool.join("files/bin/wine"));
        touch(&tool.join("files/bin/wineserver"));
        let command = prefix_command(
            &plan(&tool, &prefix, false),
            &verbs,
            &BTreeMap::new(),
            &Cleaned::default(),
            Some(&system),
        )
        .unwrap();
        assert_eq!(command.runner, Runner::Native);
        assert_eq!(command.program, text(&system));
        assert_eq!(command.args, strings(&["-q", "corefonts"]));
        assert_eq!(command.env["WINEPREFIX"], text(&prefix.join("pfx")));
        assert_eq!(
            command.env["WINESERVER"],
            text(&tool.join("files/bin").join("wineserver"))
        );

        // A build that ships winetricks runs it through umu
        touch(&tool.join("protonfixes/winetricks"));
        let command = prefix_command(
            &plan(&tool, &prefix, true),
            &verbs,
            &BTreeMap::new(),
            &Cleaned::default(),
            Some(&system),
        )
        .unwrap();
        assert_eq!(command.runner, Runner::Umu);
        assert_eq!(command.args, strings(&["winetricks", "-q", "corefonts"]));

        // Its window (no verbs) is the system's, which umu cannot open
        let window = PrefixAction::Winetricks(Vec::new());
        let command = prefix_command(
            &plan(&tool, &prefix, true),
            &window,
            &BTreeMap::new(),
            &Cleaned::default(),
            Some(&system),
        )
        .unwrap();
        assert_eq!(command.runner, Runner::Native);
        assert!(command.args.is_empty());
        let error = prefix_command(
            &plan(&tool, &prefix, true),
            &window,
            &BTreeMap::new(),
            &Cleaned::default(),
            None,
        )
        .unwrap_err();
        assert_eq!(error.key, VERBS_NEEDED);
    }

    #[test]
    fn prefix_locations() {
        let dir = TempDir::new();
        let home = dir.path().join("home");
        let game = home.join("Games").join("app");
        fs::create_dir_all(&game).unwrap();
        let protected = vec![home.clone(), game.clone()];
        let refused = |path: &Path| {
            check_location(path, &protected)
                .map(|_| ())
                .unwrap_err()
                .key
        };

        // The protected folders themselves, and what holds them
        assert_eq!(refused(&home), PROTECTED);
        assert_eq!(refused(&game), PROTECTED);
        assert_eq!(refused(&home.join("Games")), PROTECTED);
        assert_eq!(refused(dir.path()), PROTECTED);
        // The root, a relative path, and `..`
        let root = dir.path().ancestors().last().unwrap();
        assert_eq!(refused(root), PROTECTED);
        assert_eq!(refused(Path::new("prefix")), PROTECTED);
        assert_eq!(refused(&game.join("..").join("..")), PROTECTED);

        // Inside them is fine, existing or not
        for ok in [
            game.join(".proton"),
            home.join("Prefixes").join("app"),
            dir.path().join("elsewhere"),
        ] {
            assert!(check_location(&ok, &protected).is_ok(), "{ok:?}");
        }
    }

    #[test]
    fn a_new_prefix_is_missing_empty_or_a_prefix() {
        let dir = TempDir::new();
        let check = |path: &Path| check_new_location(path, &[]).map(|_| ());

        // Not there yet, or empty
        assert!(check(&dir.path().join("new").join("prefix")).is_ok());
        let empty = dir.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        assert!(check(&empty).is_ok());
        // A prefix already (another instance's, or one used before)
        let used = dir.path().join("used");
        fs::create_dir_all(used.join("pfx").join("drive_c")).unwrap();
        assert!(check(&used).is_ok());
        // A folder with other things in it, such as ~/Games or a Steam root:
        // after one launch Reset would empty it
        let games = dir.path().join("Games");
        touch(&games.join("other").join("game.exe"));
        assert_eq!(check(&games).unwrap_err().key, NOT_EMPTY);
        // A file
        let file = dir.path().join("file");
        touch(&file);
        assert_eq!(check(&file).unwrap_err().key, NOT_EMPTY);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_protected_folder_is_refused() {
        let dir = TempDir::new();
        let home = dir.path().join("home");
        fs::create_dir_all(&home).unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&home, &link).unwrap();
        assert_eq!(
            check_location(&link, std::slice::from_ref(&home))
                .unwrap_err()
                .key,
            PROTECTED
        );
    }

    #[test]
    fn what_counts_as_a_prefix() {
        let dir = TempDir::new();
        let proton = dir.path().join("proton");
        fs::create_dir_all(proton.join("pfx").join("drive_c")).unwrap();
        assert!(looks_like_prefix(&proton));

        let umu = dir.path().join("umu");
        fs::create_dir_all(umu.join("drive_c")).unwrap();
        assert!(!looks_like_prefix(&umu));
        touch(&umu.join("version"));
        assert!(looks_like_prefix(&umu));

        let documents = dir.path().join("documents");
        fs::create_dir_all(documents.join("drive_c")).unwrap();
        touch(&documents.join("notes.txt"));
        assert!(!looks_like_prefix(&documents));
        // A folder that is only called pfx is not enough
        let only_pfx = dir.path().join("only");
        fs::create_dir_all(only_pfx.join("pfx")).unwrap();
        assert!(!looks_like_prefix(&only_pfx));
    }

    #[test]
    fn reset_empties_only_a_prefix() {
        let dir = TempDir::new();
        let game = dir.path().join("app");
        let prefix = game.join(".proton");
        fs::create_dir_all(prefix.join("pfx").join("drive_c")).unwrap();
        touch(&prefix.join("version"));
        touch(&game.join("game.exe"));
        let protected = vec![game.clone()];

        assert!(reset(&prefix, &protected).unwrap());
        assert!(prefix.is_dir());
        assert_eq!(fs::read_dir(&prefix).unwrap().count(), 0);
        assert!(game.join("game.exe").is_file());
        // Gone already: nothing to do
        assert!(!reset(&game.join("missing"), &protected).unwrap());

        // Not a prefix: left alone
        let documents = dir.path().join("documents");
        touch(&documents.join("notes.txt"));
        assert_eq!(reset(&documents, &protected).unwrap_err().key, NOT_A_PREFIX);
        assert!(documents.join("notes.txt").is_file());

        // A prefix that holds the game's folder: refused before anything else
        fs::create_dir_all(dir.path().join("pfx")).unwrap();
        touch(&dir.path().join("version"));
        assert_eq!(reset(dir.path(), &protected).unwrap_err().key, PROTECTED);
        assert!(game.join("game.exe").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn reset_does_not_follow_umus_link() {
        let dir = TempDir::new();
        let prefix = dir.path().join("prefix");
        fs::create_dir_all(prefix.join("drive_c")).unwrap();
        touch(&prefix.join("version"));
        std::os::unix::fs::symlink(".", prefix.join("pfx")).unwrap();
        let outside = dir.path().join("keep.txt");
        touch(&outside);
        assert!(reset(&prefix, &[]).unwrap());
        assert_eq!(fs::read_dir(&prefix).unwrap().count(), 0);
        assert!(outside.is_file());
    }
}
