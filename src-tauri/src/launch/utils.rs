use serde::Serialize;
use std::path::Path;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpace {
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
}

/// Tauri command that checks disk space for the given directory path.
///
/// Returns the total, available, and used disk space in bytes.
/// If the specified directory does not exist, it falls back to checking
/// the nearest existing parent directory.
#[tauri::command(async)]
pub fn check_disk_space(path: String) -> Result<DiskSpace, String> {
    if path.trim().is_empty() {
        return Err("errors.disk.path_empty".to_string());
    }

    let mut current_path = Path::new(&path).to_path_buf();

    // If the path does not exist, walk up the parent hierarchy until we find an existing directory
    while !current_path.exists() {
        if let Some(parent) = current_path.parent() {
            current_path = parent.to_path_buf();
        } else {
            break;
        }
    }

    if !current_path.exists() {
        return Err("errors.disk.path_does_not_exist".to_string());
    }

    let total_bytes = fs4::total_space(&current_path)
        .map_err(|_| "errors.disk.get_total_space_failed".to_string())?;

    let available_bytes = fs4::available_space(&current_path)
        .map_err(|_| "errors.disk.get_available_space_failed".to_string())?;

    let used_bytes = total_bytes.saturating_sub(available_bytes);

    Ok(DiskSpace {
        total_bytes,
        available_bytes,
        used_bytes,
    })
}

/// `mode` with the execute permission added for everyone who may read.
#[cfg_attr(not(unix), allow(dead_code))]
fn with_exec_bits(mode: u32) -> u32 {
    mode | ((mode & 0o444) >> 2)
}

/// Makes a file executable, leaving it alone when it already is.
#[cfg(unix)]
pub fn make_executable(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    let mut permissions = std::fs::metadata(path)?.permissions();
    let mode = with_exec_bits(permissions.mode());
    if mode != permissions.mode() {
        permissions.set_mode(mode);
        std::fs::set_permissions(path, permissions)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::with_exec_bits;

    #[test]
    fn exec_bits_follow_read_bits() {
        assert_eq!(with_exec_bits(0o644), 0o755);
        assert_eq!(with_exec_bits(0o600), 0o700);
        assert_eq!(with_exec_bits(0o640), 0o750);
        assert_eq!(with_exec_bits(0o755), 0o755);
        assert_eq!(with_exec_bits(0o000), 0o000);
        // File type bits are left alone
        assert_eq!(with_exec_bits(0o100644), 0o100755);
    }
}
