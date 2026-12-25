//! A depot's manifest, fetched from Steam's CDN (see `depot`): read to show a
//! download's size before it starts (`fetch_manifest`).

use std::{io::Error, sync::Arc, time::Duration};

use serde::Serialize;
use steamroom::depot::manifest::DepotManifest;

use crate::{
    files::filter::{file_list, selected_files, selected_size},
    providers::steam::depot::{open_depot, Depot, Source},
};

pub(super) fn is_auth_error(error: &str) -> bool {
    let message = error.to_lowercase();
    message.contains("auth")
        || message.contains("unauthorized")
        || message.contains("forbidden")
        || message.contains("permission")
        || message.contains("access")
}

pub(super) fn decompress_manifest(data: &[u8]) -> Result<Vec<u8>, Error> {
    // Manifest data from CDN is zip-compressed
    if data.len() > 2 && data[0] == 0x50 && data[1] == 0x4B {
        let cursor = std::io::Cursor::new(data);
        let mut archive = zip::ZipArchive::new(cursor)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        if archive.is_empty() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "empty manifest archive",
            ));
        }
        let mut file = archive
            .by_index(0)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        let mut buf = Vec::new();
        std::io::Read::read_to_end(&mut file, &mut buf)?;
        Ok(buf)
    } else {
        // Not compressed, return as-is
        Ok(data.to_vec())
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionManifest {
    creation_time: Option<u32>,
    pub(super) total_uncompressed_size: Option<u64>,
    pub(super) total_compressed_size: Option<u64>,
}

impl VersionManifest {
    /// The sizes cover only the selected files when a file list chose some
    fn new(manifest: &DepotManifest, selected: Option<&std::collections::HashSet<String>>) -> Self {
        let (total_uncompressed_size, total_compressed_size) = match selected {
            Some(selected) => {
                let (uncompressed, compressed) = selected_size(&manifest.files, selected);
                (Some(uncompressed), compressed)
            }
            None => (
                manifest.total_uncompressed_size,
                manifest.total_compressed_size,
            ),
        };
        Self {
            creation_time: manifest.creation_time,
            total_uncompressed_size,
            total_compressed_size,
        }
    }
}

/// Opens a depot for its manifest, see `open_depot`. Without an account, Steam
/// is used anonymously (a download the registry marks anonymous).
pub(super) async fn load_depot(
    account: Option<&str>,
    app_id: u32,
    depot_id: u32,
    branch: Option<&str>,
    manifest_id: &str,
) -> Result<Arc<Depot>, String> {
    let source = Source {
        account: account.map(str::to_string),
        app_id,
        depot_id,
        branch: branch.map(str::to_string),
        manifest_id: manifest_id.to_string(),
    };
    match tokio::time::timeout(Duration::from_secs(30), open_depot(&source)).await {
        Ok(result) => result,
        Err(_) => Err("errors.manifest.fetch_timeout".into()),
    }
}

/// The manifest's sizes, for showing them before downloading
#[tauri::command]
pub async fn fetch_manifest(
    account_name: Option<String>,
    app_id: u32,
    depot_id: u32,
    branch: Option<String>,
    manifest_id: String,
    // Only these files of the depot, see files::filter
    files: Option<Vec<String>>,
) -> Result<VersionManifest, String> {
    let list = file_list(files);
    let depot = load_depot(
        account_name.as_deref(),
        app_id,
        depot_id,
        branch.as_deref(),
        &manifest_id,
    )
    .await?;
    let selected = selected_files(&depot.manifest.files, list.as_deref())?;
    Ok(VersionManifest::new(&depot.manifest, selected.as_ref()))
}
