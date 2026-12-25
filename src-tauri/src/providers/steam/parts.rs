//! Splitting a depot download into parts that download side by side.

use std::collections::HashMap;

use steamroom::depot::manifest::ManifestFile;

/// The staging file steamroom writes a file to before moving it in place
/// (`.DepotDownloader/staging/<name with _ for separators>`). Files whose
/// names meet there, also by case on Windows, must be in the same job.
pub(super) fn staging_key(file: &ManifestFile) -> String {
    file.filename.replace(['/', '\\'], "_").to_lowercase()
}

/// Splits the files to download into at most `parts` parts of about the same
/// size, none empty, each largest file first. steamroom reads every file it
/// wrote again to check it: when the big ones come first, that happens while
/// the other parts still download, and the end has only small files to check
/// instead of a big one in every part at once.
pub(super) fn split_files(files: Vec<ManifestFile>, parts: usize) -> Vec<Vec<ManifestFile>> {
    // Files that share a staging file stay together
    let mut groups: HashMap<String, Vec<(usize, ManifestFile)>> = HashMap::new();
    for (index, file) in files.into_iter().enumerate() {
        groups
            .entry(staging_key(&file))
            .or_default()
            .push((index, file));
    }
    let mut groups: Vec<Vec<(usize, ManifestFile)>> = groups.into_values().collect();
    let size = |group: &Vec<(usize, ManifestFile)>| group.iter().map(|(_, f)| f.size).sum::<u64>();
    // Largest first, each to the part with the fewest bytes (then files) so far
    groups.sort_by_key(|group| (std::cmp::Reverse(size(group)), group[0].0));
    let mut split: Vec<(u64, Vec<(usize, ManifestFile)>)> =
        (0..parts.max(1)).map(|_| (0, Vec::new())).collect();
    for group in groups {
        let (bytes, part) = split
            .iter_mut()
            .min_by_key(|(bytes, part)| (*bytes, part.len()))
            .expect("at least one part");
        *bytes += size(&group);
        part.extend(group);
    }
    split
        .into_iter()
        .filter(|(_, part)| !part.is_empty())
        .map(|(_, mut part)| {
            // Equal sizes in the manifest's order
            part.sort_by_key(|(index, file)| (std::cmp::Reverse(file.size), *index));
            part.into_iter().map(|(_, file)| file).collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(part: &[ManifestFile]) -> Vec<&str> {
        part.iter().map(|file| file.filename.as_str()).collect()
    }

    #[test]
    fn splits_files_into_even_parts_largest_first() {
        let files = vec![
            ManifestFile::new("big.pak".into(), 100),
            ManifestFile::new("a.dll".into(), 10),
            ManifestFile::new("b.dll".into(), 10),
            ManifestFile::new("medium.pak".into(), 60),
            ManifestFile::new("c.dll".into(), 10),
            ManifestFile::new("d.dll".into(), 10),
        ];
        let parts = split_files(files, 3);
        let sizes: Vec<u64> = parts
            .iter()
            .map(|part| part.iter().map(|f| f.size).sum())
            .collect();
        assert_eq!(sizes, [100, 60, 40]);
        assert_eq!(names(&parts[1]), ["medium.pak"]);
        assert_eq!(names(&parts[2]), ["a.dll", "b.dll", "c.dll", "d.dll"]);
    }

    #[test]
    fn a_part_starts_with_its_largest_files() {
        let files = vec![
            ManifestFile::new("small.txt".into(), 1),
            ManifestFile::new("big.pak".into(), 100),
            ManifestFile::new("a.dll".into(), 10),
            ManifestFile::new("b.dll".into(), 10),
        ];
        let parts = split_files(files, 1);
        assert_eq!(names(&parts[0]), ["big.pak", "a.dll", "b.dll", "small.txt"]);
    }

    #[test]
    fn files_sharing_a_staging_file_stay_in_one_part() {
        // `bin/x.dll`, `bin_x.dll` and `BIN\X.DLL` all stage as `bin_x.dll`
        let files = vec![
            ManifestFile::new("bin/x.dll".into(), 50),
            ManifestFile::new("other".into(), 50),
            ManifestFile::new("bin_x.dll".into(), 50),
            ManifestFile::new("BIN\\X.DLL".into(), 50),
        ];
        let parts = split_files(files, 4);
        assert_eq!(parts.len(), 2);
        let together = parts.iter().find(|part| part.len() == 3).unwrap();
        assert_eq!(names(together), ["bin/x.dll", "bin_x.dll", "BIN\\X.DLL"]);
    }

    #[test]
    fn fewer_files_than_parts_leaves_no_empty_part() {
        let parts = split_files(vec![ManifestFile::new("only".into(), 1)], 4);
        assert_eq!(parts.len(), 1);
        assert!(split_files(Vec::new(), 4).is_empty());
    }
}
