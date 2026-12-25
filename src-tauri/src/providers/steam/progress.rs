//! What a Steam download tells the page while it runs: the events of each
//! of its jobs passed on, with the files steamroom reads through to check
//! them, which it says nothing about.

use std::{collections::HashMap, path::PathBuf};

use steamroom::depot::manifest::ManifestFile;
use steamroom_client::event::DownloadEvent;
use tokio::{sync::mpsc::UnboundedReceiver, task::JoinHandle};

use crate::download::DownloadState;

/// One job's files, in the order it goes through them, to tell when it reads
/// one through to check it. steamroom says nothing then, though a big file
/// takes a while: before it skips a file that is on disk with the right size
/// (or downloads it again, when it does not match), and once it wrote every
/// chunk of one. A job works on one file at a time.
pub(super) struct Checks {
    files: Vec<CheckedFile>,
    position: HashMap<String, usize>,
    /// The file being downloaded, and its bytes written so far
    current: Option<(usize, u64)>,
    /// How much smaller the job's chunks are as downloaded than unpacked,
    /// for counting the launcher's traffic (see download::activity)
    wire_ratio: f64,
}

/// Compressed over unpacked size of the chunks that give both; 1 when none do
pub(super) fn wire_ratio(files: &[ManifestFile]) -> f64 {
    let (compressed, unpacked) = files
        .iter()
        .flat_map(|file| &file.chunks)
        .filter_map(|chunk| {
            Some((
                u64::from(chunk.compressed_size?),
                u64::from(chunk.uncompressed_size),
            ))
        })
        .fold((0u64, 0u64), |(c, u), (chunk_c, chunk_u)| {
            (c + chunk_c, u + chunk_u)
        });
    if unpacked == 0 {
        1.0
    } else {
        compressed as f64 / unpacked as f64
    }
}

pub(super) struct CheckedFile {
    filename: String,
    size: u64,
    path: PathBuf,
    /// Has content to check: not a folder, a link or an empty file
    content: bool,
}

impl Checks {
    pub(super) fn new(files: &[ManifestFile], install_dir: &std::path::Path) -> Self {
        let wire_ratio = wire_ratio(files);
        let files: Vec<CheckedFile> = files
            .iter()
            .map(|file| CheckedFile {
                filename: file.filename.clone(),
                size: file.size,
                path: install_dir.join(file.normalized_path()),
                content: !file.chunks.is_empty() && file.link_target.is_none(),
            })
            .collect();
        let position = files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.filename.clone(), index))
            .collect();
        Self {
            files,
            position,
            current: None,
            wire_ratio,
        }
    }

    fn size(&self, filename: &str) -> u64 {
        self.position
            .get(filename)
            .map_or(0, |&index| self.files[index].size)
    }

    /// The file checked next, once the job is past `done`: the next one with
    /// content (the others take no time), when it is on disk to check
    fn checked_after(&self, done: Option<usize>) -> Option<&str> {
        let next = done.map_or(0, |index| index + 1);
        let file = self.files.get(next..)?.iter().find(|file| file.content)?;
        let on_disk = std::fs::metadata(&file.path).is_ok_and(|meta| meta.len() == file.size);
        on_disk.then_some(file.filename.as_str())
    }

    fn started(&mut self, filename: &str) {
        self.current = self.position.get(filename).map(|&index| (index, 0));
    }

    /// The job is past `filename`; the file it checks now, if any
    fn ended(&mut self, filename: &str) -> Option<String> {
        self.current = None;
        let done = self.position.get(filename).copied();
        self.checked_after(done).map(str::to_string)
    }

    /// A chunk of the file being downloaded was written; the file, when that
    /// was its last one and it is checked now
    fn wrote(&mut self, bytes: u64) -> Option<String> {
        let (index, written) = self.current.as_mut()?;
        let before = *written;
        *written += bytes;
        let file = &self.files[*index];
        (before < file.size && *written >= file.size).then(|| file.filename.clone())
    }
}

/// Passes one job's events on. Its start and its own running total are left
/// out: the download sends one start for all its jobs, and the frontend adds
/// up the chunks and skipped files of all of them instead.
pub(super) fn forward_data(
    mut event_rx: UnboundedReceiver<DownloadEvent>,
    channel: tauri::ipc::Channel<DownloadState>,
    mut checks: Checks,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let checking = |filename: Option<String>| {
            if let Some(filename) = filename {
                let _ = channel.send(DownloadState::FileChecking { filename });
            }
        };
        checking(checks.checked_after(None).map(str::to_string));
        while let Some(event) = event_rx.recv().await {
            match event {
                DownloadEvent::FileStarted { filename } => {
                    checks.started(&filename);
                    let _ = channel.send(DownloadState::FileStarted { filename });
                }
                DownloadEvent::FileCompleted { filename } => {
                    let next = checks.ended(&filename);
                    let _ = channel.send(DownloadState::FileCompleted { filename });
                    checking(next);
                }
                // Already in place (verify found it unchanged)
                DownloadEvent::FileSkipped { filename } => {
                    let bytes = checks.size(&filename);
                    let next = checks.ended(&filename);
                    let _ = channel.send(DownloadState::FileSkipped { filename, bytes });
                    checking(next);
                }
                DownloadEvent::ChunkCompleted { bytes } => {
                    crate::download::activity::count_steam_chunk(bytes, checks.wire_ratio);
                    let written = checks.wrote(bytes);
                    let _ = channel.send(DownloadState::ChunkCompleted { bytes });
                    checking(written);
                }
                _ => {}
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file of `size` bytes in one chunk; none when it is empty
    fn with_content(name: &str, size: u64) -> ManifestFile {
        let mut file = ManifestFile::new(name.into(), size);
        if size > 0 {
            file.chunks
                .push(steamroom::depot::manifest::ManifestChunk::new(
                    steamroom::depot::ChunkId([0; 20]),
                    0,
                    size as u32,
                ));
        }
        file
    }

    #[test]
    fn tells_which_file_is_checked() {
        let dir = crate::files::confine::tests::scratch("steam-checks");
        std::fs::write(dir.join("there.pak"), [0; 10]).unwrap();
        std::fs::write(dir.join("short.pak"), [0; 3]).unwrap();
        let files = vec![
            with_content("empty", 0),
            with_content("there.pak", 10),
            with_content("missing.pak", 20),
            with_content("short.pak", 5),
        ];
        let mut checks = Checks::new(&files, &dir);

        // The first file with content is on disk: checked before the job
        // gets to say anything; an empty one before it takes no time
        assert_eq!(checks.checked_after(None), Some("there.pak"));
        // Then one that is not there, and one of another size: downloaded
        // without a check first
        assert_eq!(checks.ended("there.pak"), None);
        checks.started("missing.pak");
        assert_eq!(checks.wrote(15), None);
        // Its last chunk written, it is read through
        assert_eq!(checks.wrote(5).as_deref(), Some("missing.pak"));
        assert_eq!(checks.wrote(1), None);
        assert_eq!(checks.ended("missing.pak"), None);
        assert_eq!(checks.size("short.pak"), 5);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
