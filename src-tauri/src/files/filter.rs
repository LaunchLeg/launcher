//! Downloading only some files of a depot.
//!
//! A registry lists them as DepotDownloader does: each entry is a path from the
//! depot's root, or `regex:` followed by a pattern.

use std::collections::HashSet;

use steamroom::depot::manifest::ManifestFile;
use steamroom_client::download::FileFilter;

/// The files a download asks for, blank entries left out. `None` means the
/// whole depot (an empty list too: as a filter it would match nothing).
pub fn file_list(files: Option<Vec<String>>) -> Option<Vec<String>> {
    let lines: Vec<String> = files?
        .into_iter()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    (!lines.is_empty()).then_some(lines)
}

/// steamroom's filter for a file list. Built anew for each use: the download
/// job takes it by value and it cannot be copied.
pub fn build_filter(list: Option<&[String]>) -> Result<FileFilter, String> {
    match list {
        None => Ok(FileFilter::None),
        Some(lines) => FileFilter::from_filelist(lines)
            .map_err(|_| "errors.download.invalid_file_filter".to_string()),
    }
}

/// The manifest's files a list selects, by their name in the manifest. A list
/// that selects nothing is an error: a typo would otherwise install nothing and
/// still report success.
pub fn selected_files(
    files: &[ManifestFile],
    list: Option<&[String]>,
) -> Result<Option<HashSet<String>>, String> {
    let Some(lines) = list else {
        return Ok(None);
    };
    let filter = build_filter(Some(lines))?;
    let selected: HashSet<String> = files
        .iter()
        .filter(|file| filter.matches(&file.filename))
        .map(|file| file.filename.clone())
        .collect();
    if selected.is_empty() {
        return Err("errors.download.no_files_matched".into());
    }
    Ok(Some(selected))
}

/// Uncompressed and compressed size of the selected files. The compressed size
/// is unknown when a chunk does not record its own.
pub fn selected_size(files: &[ManifestFile], selected: &HashSet<String>) -> (u64, Option<u64>) {
    let chosen = files
        .iter()
        .filter(|file| selected.contains(&file.filename));
    let uncompressed = chosen.clone().map(|file| file.size).sum();
    let compressed = chosen
        .flat_map(|file| &file.chunks)
        .map(|chunk| chunk.compressed_size.map(u64::from))
        .sum();
    (uncompressed, compressed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest_files() -> Vec<ManifestFile> {
        vec![
            ManifestFile::new("csgo.exe".into(), 10),
            ManifestFile::new("bin\\engine.dll".into(), 20),
            ManifestFile::new("bin\\client.dll".into(), 30),
            ManifestFile::new("csgo\\maps\\de_dust2.bsp".into(), 40),
        ]
    }

    fn list(lines: &[&str]) -> Vec<String> {
        lines.iter().map(|line| line.to_string()).collect()
    }

    fn names(set: Option<HashSet<String>>) -> Vec<String> {
        let mut names: Vec<String> = set.unwrap().into_iter().collect();
        names.sort();
        names
    }

    #[test]
    fn no_list_or_blank_list_means_everything() {
        assert_eq!(file_list(None), None);
        assert_eq!(file_list(Some(list(&["", "  "]))), None);
        assert_eq!(selected_files(&manifest_files(), None), Ok(None));
    }

    #[test]
    fn literal_paths_match_whole_paths_with_either_separator() {
        let lines = file_list(Some(list(&[" csgo.exe ", "BIN/Engine.dll", "bin"]))).unwrap();
        let selected = selected_files(&manifest_files(), Some(&lines)).unwrap();
        assert_eq!(names(selected), ["bin\\engine.dll", "csgo.exe"]);
    }

    #[test]
    fn regex_entries_match_the_forward_slash_form() {
        let lines = list(&["regex:^bin/.*\\.dll$", "regex:\\.bsp$"]);
        let selected = selected_files(&manifest_files(), Some(&lines)).unwrap();
        assert_eq!(
            names(selected),
            [
                "bin\\client.dll",
                "bin\\engine.dll",
                "csgo\\maps\\de_dust2.bsp"
            ]
        );
    }

    #[test]
    fn invalid_regex_is_reported() {
        let lines = list(&["regex:(unclosed"]);
        assert_eq!(
            selected_files(&manifest_files(), Some(&lines)),
            Err("errors.download.invalid_file_filter".to_string())
        );
    }

    #[test]
    fn a_list_that_selects_nothing_is_an_error() {
        let lines = list(&["missing.exe"]);
        assert_eq!(
            selected_files(&manifest_files(), Some(&lines)),
            Err("errors.download.no_files_matched".to_string())
        );
    }

    #[test]
    fn sizes_cover_only_the_selected_files() {
        let files = manifest_files();
        let selected: HashSet<String> =
            ["csgo.exe".to_string(), "bin\\client.dll".to_string()].into();
        // No chunks recorded, so the compressed size adds up to nothing known
        assert_eq!(selected_size(&files, &selected), (40, Some(0)));
    }
}
