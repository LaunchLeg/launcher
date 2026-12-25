//! Opening a folder or file with the system's own program for it: Explorer or
//! the file manager, a text editor for a config file.
//!
//! Opening runs whatever the system has for the path, so a program or script
//! is refused: only folders and plain files are opened.

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

use crate::error::CommandError;

const MISSING: &str = "errors.open_path.missing";
const REFUSED: &str = "errors.open_path.refused";
const FAILED: &str = "errors.open_path.failed";

/// Extensions (lower case) that run something, install something or change
/// the system's settings when opened, on any system
const RUNS: &[&str] = &[
    // Windows programs, installers and what hosts them
    "appinstaller",
    "application",
    "appref-ms",
    "appx",
    "appxbundle",
    "bat",
    "bgi",
    "chm",
    "cmd",
    "com",
    "cpl",
    "diagcab",
    "diagpkg",
    "dll",
    "drv",
    "exe",
    "gadget",
    "grp",
    "hlp",
    "hta",
    "inf",
    "ins",
    "isp",
    "lnk",
    "mad",
    "maf",
    "mam",
    "maq",
    "mar",
    "mas",
    "mat",
    "mau",
    "mav",
    "maw",
    "mda",
    "mde",
    "mdt",
    "mdw",
    "mdz",
    "msc",
    "msh",
    "msh1",
    "msh2",
    "mshxml",
    "msh1xml",
    "msh2xml",
    "msi",
    "msix",
    "msixbundle",
    "msp",
    "mst",
    "msu",
    "ocx",
    "ops",
    "pcd",
    "pif",
    "prf",
    "prg",
    "pst",
    "rdp",
    "reg",
    "scf",
    "scr",
    "sct",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "shb",
    "shs",
    "sys",
    "theme",
    "themepack",
    "url",
    "vxd",
    "website",
    "wsb",
    "xbap",
    "xll",
    "xnk",
    // Scripts
    "ahk",
    "au3",
    "bash",
    "csh",
    "fish",
    "js",
    "jse",
    "ksh",
    "lua",
    "mjs",
    "pl",
    "ps1",
    "ps1xml",
    "ps2",
    "ps2xml",
    "psc1",
    "psc2",
    "psd1",
    "psm1",
    "py",
    "pyc",
    "pyo",
    "pyw",
    "pyz",
    "pyzw",
    "rb",
    "sh",
    "tcl",
    "vb",
    "vbe",
    "vbs",
    "ws",
    "wsc",
    "wsf",
    "wsh",
    "zsh",
    // Java, and Office files that carry macros
    "class",
    "docm",
    "dotm",
    "jar",
    "jnlp",
    "potm",
    "ppam",
    "ppsm",
    "pptm",
    "sldm",
    "xlam",
    "xlsm",
    "xltm",
    // Disk images, which mount, and what would start from them
    "img",
    "iso",
    "vhd",
    "vhdx",
    // Linux and macOS
    "app",
    "appimage",
    "command",
    "deb",
    "desktop",
    "dmg",
    "flatpak",
    "flatpakref",
    "flatpakrepo",
    "mpkg",
    "out",
    "pkg",
    "rpm",
    "run",
    "scpt",
    "service",
    "snap",
    "terminal",
    "workflow",
];

/// Whether opening a file of this name may run it
fn runs(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| RUNS.contains(&ext.to_string_lossy().to_lowercase().as_str()))
}

/// Whether the file starts like a program or script, whatever its name
fn starts_like_program(path: &Path) -> std::io::Result<bool> {
    let mut start = Vec::new();
    fs::File::open(path)?.take(4).read_to_end(&mut start)?;
    Ok(start.starts_with(b"MZ") || start.starts_with(b"\x7fELF") || start.starts_with(b"#!"))
}

/// The path to hand to the system, when it is an existing folder, or a file
/// that is neither a program nor a script
fn openable(path: &str) -> Result<PathBuf, CommandError> {
    let refused = || CommandError::new(REFUSED).with("path", path);
    let missing = || CommandError::new(MISSING).with("path", path);
    let given = Path::new(path);
    if !given.is_absolute() {
        return Err(refused());
    }
    if fs::metadata(given).map_err(|_| missing())?.is_dir() {
        // A macOS app is a folder
        if cfg!(target_os = "macos") && runs(given) {
            return Err(refused());
        }
        // Without the slash Windows may take `C:\x` for `C:\x.exe`
        return Ok(given.join(""));
    }
    // Its real name: Windows drops a dot or space at the end, and a link
    // can lead anywhere
    let real = fs::canonicalize(given).map_err(|_| missing())?;
    if !real.is_file()
        || runs(given)
        || runs(&real)
        || starts_like_program(&real).map_err(|_| missing())?
    {
        return Err(refused());
    }
    Ok(given.to_path_buf())
}

/// Opens a folder, or a file that is not a program or script, with the
/// system's own program for it
#[tauri::command(async)]
pub fn open_path(path: String) -> Result<(), CommandError> {
    let target = openable(&path)?;
    tauri_plugin_opener::open_path(target, None::<&str>).map_err(|_| CommandError::new(FAILED))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    #[test]
    fn opens_folders_and_plain_files_only() {
        let dir = scratch("open-path");
        let write = |name: &str, bytes: &[u8]| {
            let path = dir.join(name);
            fs::write(&path, bytes).unwrap();
            path.to_str().unwrap().to_string()
        };
        let key = |path: &str| openable(path).unwrap_err().key;

        assert!(openable(dir.to_str().unwrap()).is_ok());
        for name in ["config.cfg", "settings.json", "readme", "a.TXT"] {
            assert!(openable(&write(name, b"x = 1")).is_ok(), "{name}");
        }
        for name in ["a.exe", "a.BAT", "a.ps1", "a.lnk", "a.desktop", "a.txt.url"] {
            assert_eq!(key(&write(name, b"x")), REFUSED, "{name}");
        }
        assert_eq!(key(&write("program.txt", b"MZ\x90\0")), REFUSED);
        assert_eq!(key(&write("script", b"#!/bin/sh\n")), REFUSED);
        assert_eq!(key(dir.join("none").to_str().unwrap()), MISSING);
        assert_eq!(key("relative"), REFUSED);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn sees_through_windows_names() {
        let dir = scratch("open-path-names");
        fs::write(dir.join("a.bat"), "x").unwrap();
        for name in ["a.bat.", "a.bat ", "A.BAT::$DATA"] {
            assert!(openable(&format!("{}\\{name}", dir.display())).is_err());
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
