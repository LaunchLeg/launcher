//! A 7z archive split into volumes (`.7z.001`, `.7z.002`...) is the archive's
//! bytes cut into pieces, with no header of their own: read one after the
//! other, they are the whole archive.

use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::PathBuf,
};

/// The volumes' files read as one: `Read` and `Seek` across all of them
pub struct Volumes {
    files: Vec<File>,
    // Where each volume starts, and the end of the last
    starts: Vec<u64>,
    position: u64,
}

impl Volumes {
    pub fn open(paths: &[PathBuf]) -> io::Result<Self> {
        let mut files = Vec::with_capacity(paths.len());
        let mut starts = Vec::with_capacity(paths.len() + 1);
        let mut start = 0u64;
        for path in paths {
            let file = File::open(path)?;
            starts.push(start);
            start += file.metadata()?.len();
            files.push(file);
        }
        starts.push(start);
        Ok(Volumes {
            files,
            starts,
            position: 0,
        })
    }

    /// The size of all volumes together
    pub fn len(&self) -> u64 {
        *self.starts.last().unwrap_or(&0)
    }
}

impl Read for Volumes {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if buffer.is_empty() || self.position >= self.len() {
            return Ok(0);
        }
        // The last volume that starts at or before the position, skipping
        // empty ones
        let index = self.starts.partition_point(|&start| start <= self.position) - 1;
        let file = &mut self.files[index];
        let offset = self.position - self.starts[index];
        file.seek(SeekFrom::Start(offset))?;
        let left = self.starts[index + 1] - self.position;
        let wanted = buffer
            .len()
            .min(usize::try_from(left).unwrap_or(usize::MAX));
        let read = file.read(&mut buffer[..wanted])?;
        if read == 0 {
            // The file got shorter since it was opened
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        self.position += read as u64;
        Ok(read)
    }
}

impl Seek for Volumes {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let position = match to {
            SeekFrom::Start(offset) => Some(offset),
            SeekFrom::End(offset) => self.len().checked_add_signed(offset),
            SeekFrom::Current(offset) => self.position.checked_add_signed(offset),
        };
        let position = position.ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
        self.position = position;
        Ok(position)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use std::fs;

    #[test]
    fn reads_and_seeks_across_volumes() {
        let dir = scratch("volumes-read");
        let content: Vec<u8> = (0..=255u8).cycle().take(1000).collect();
        let sizes = [300, 0, 1, 450, 249];
        let mut paths = Vec::new();
        let mut at = 0;
        for (index, size) in sizes.iter().enumerate() {
            let path = dir.join(format!("a.7z.{:03}", index + 1));
            fs::write(&path, &content[at..at + size]).unwrap();
            at += size;
            paths.push(path);
        }
        let mut volumes = Volumes::open(&paths).unwrap();
        assert_eq!(volumes.len(), 1000);
        let mut all = Vec::new();
        volumes.read_to_end(&mut all).unwrap();
        assert_eq!(all, content);
        for start in [0u64, 299, 300, 301, 751, 999] {
            volumes.seek(SeekFrom::Start(start)).unwrap();
            let mut piece = [0u8; 10];
            let read = volumes.read(&mut piece).unwrap();
            assert!(read > 0);
            assert_eq!(
                &piece[..read],
                &content[start as usize..start as usize + read]
            );
        }
        assert_eq!(volumes.seek(SeekFrom::End(-1)).unwrap(), 999);
        volumes.seek(SeekFrom::Start(1000)).unwrap();
        assert_eq!(volumes.read(&mut [0u8; 4]).unwrap(), 0);
        fs::remove_dir_all(dir).unwrap();
    }
}
