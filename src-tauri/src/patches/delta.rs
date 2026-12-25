//! Binary differences: turns a game file into another version of it with a
//! patch file a download brought.
//!
//! The format is bsdiff's (`BSDIFF40`): a header, then three bzip2 streams,
//! the steps (how much to add over the old file, how much new to take, how
//! far to move in the old file), the differences and the new bytes. Patch
//! files are untrusted: everything is read as a stream, so nothing one says
//! decides how much memory is used, and the result is bounded.
//!
//! The format has no checksum of its own, so a registry gives the hash of the
//! file before and after. The result is written next to the file, checked,
//! and only then put in its place.

use std::{
    fs::{self, File},
    io::{self, BufReader, BufWriter, ErrorKind, Read, Seek, SeekFrom, Take, Write},
    path::{Path, PathBuf},
};

use bzip2::read::BzDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;

use crate::{
    download::{
        checksum::{normalize, sha256_file, sha256_hex},
        work::{self, Phase},
        DownloadState,
    },
    files::confine::{existing_file, instance_root},
    patches::{
        backup::{relative, Track},
        config::{refuse_own, PatchError},
        FILE_MISSING,
    },
};

const FAILED: &str = "errors.patch.failed";
const REPLACE_FAILED: &str = "errors.patch.replace_file_failed";
/// The patch file isn't there
pub const DIFF_MISSING: &str = "errors.patch.diff_missing";
/// Not a bsdiff patch
pub const DIFF_UNSUPPORTED: &str = "errors.patch.diff_unsupported";
/// A bsdiff patch that doesn't add up
pub const DIFF_INVALID: &str = "errors.patch.diff_invalid";
/// Neither the file the patch is for nor its result
pub const DIFF_SOURCE: &str = "errors.patch.diff_source";
/// What the patch made isn't what the registry says
pub const DIFF_RESULT: &str = "errors.patch.diff_result";
pub const DIFF_TOO_LARGE: &str = "errors.patch.diff_too_large";

const MAGIC: &[u8; 8] = b"BSDIFF40";
const HEADER: u64 = 32;
/// The largest file a patch may make
const MAX_RESULT: u64 = 8 << 30;
/// Steps in a row that write nothing before the patch counts as broken
const MAX_IDLE: u32 = 1 << 16;
const BLOCK: usize = 64 * 1024;

/// What a delta task names. Hashes are SHA-256 as hex, with or without
/// `sha256:`.
#[derive(Clone, Debug, Deserialize)]
pub struct Delta {
    pub file: String,
    pub diff: String,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub result: Option<String>,
    #[serde(default)]
    pub optional: bool,
}

fn number(bytes: &[u8]) -> i64 {
    // Sign and magnitude, little-endian
    let raw = u64::from_le_bytes(bytes.try_into().expect("8 bytes"));
    let size = (raw & !(1 << 63)) as i64;
    if raw >> 63 == 1 {
        -size
    } else {
        size
    }
}

/// Where a patch's streams are, and how large the file it makes is
#[derive(Debug, PartialEq)]
pub struct Header {
    steps: u64,
    differences: u64,
    pub size: u64,
}

pub fn read_header(diff: &mut File) -> Result<Header, PatchError> {
    let length = diff
        .metadata()
        .map_err(|_| PatchError::new(DIFF_INVALID))?
        .len();
    let mut header = [0; HEADER as usize];
    diff.read_exact(&mut header)
        .map_err(|_| PatchError::new(DIFF_UNSUPPORTED))?;
    if &header[..8] != MAGIC {
        return Err(PatchError::new(DIFF_UNSUPPORTED));
    }
    let invalid = || PatchError::new(DIFF_INVALID);
    let field = |at: usize| u64::try_from(number(&header[at..at + 8])).map_err(|_| invalid());
    let (steps, differences, size) = (field(8)?, field(16)?, field(24)?);
    if HEADER
        .checked_add(steps)
        .and_then(|sum| sum.checked_add(differences))
        .is_none_or(|sum| sum > length)
    {
        return Err(invalid());
    }
    if size > MAX_RESULT {
        return Err(PatchError::new(DIFF_TOO_LARGE));
    }
    Ok(Header {
        steps,
        differences,
        size,
    })
}

type Stream = BzDecoder<BufReader<Take<File>>>;

fn stream(diff: &Path, start: u64, length: u64) -> io::Result<Stream> {
    let mut file = File::open(diff)?;
    file.seek(SeekFrom::Start(start))?;
    Ok(BzDecoder::new(BufReader::new(file.take(length))))
}

/// The old file, read at any place through one block kept in memory. Outside
/// of it are zeros, as bsdiff has it.
struct Old {
    file: File,
    size: i64,
    block: Vec<u8>,
    start: i64,
}

impl Old {
    /// Adds the old file's bytes from `at` on to `buffer`
    fn add_to(&mut self, buffer: &mut [u8], at: i64) -> io::Result<()> {
        let mut done = 0;
        while done < buffer.len() {
            let at = at.saturating_add(done as i64);
            if at >= self.size {
                break;
            }
            if at < 0 {
                done += usize::try_from(at.unsigned_abs())
                    .unwrap_or(usize::MAX)
                    .min(buffer.len() - done);
                continue;
            }
            if at < self.start || at >= self.start + self.block.len() as i64 {
                self.file.seek(SeekFrom::Start(at as u64))?;
                self.block.clear();
                (&mut self.file)
                    .take(BLOCK as u64)
                    .read_to_end(&mut self.block)?;
                self.start = at;
                if self.block.is_empty() {
                    return Err(ErrorKind::UnexpectedEof.into());
                }
            }
            let from = (at - self.start) as usize;
            let count = (self.block.len() - from).min(buffer.len() - done);
            for (new, old) in buffer[done..done + count]
                .iter_mut()
                .zip(&self.block[from..from + count])
            {
                *new = new.wrapping_add(*old);
            }
            done += count;
        }
        Ok(())
    }
}

/// Writes what `diff` makes of the file at `old` to `out`, and returns its
/// SHA-256
pub fn apply(old: &Path, diff: &Path, out: &mut impl Write) -> Result<String, PatchError> {
    let failed = |_: io::Error| PatchError::new(FAILED);
    // Damaged streams, and ones that end too soon
    let invalid = |_: io::Error| PatchError::new(DIFF_INVALID);
    let header = read_header(&mut File::open(diff).map_err(failed)?)?;
    let differences_at = HEADER + header.steps;
    let extra_at = differences_at + header.differences;
    let mut steps = stream(diff, HEADER, header.steps).map_err(failed)?;
    let mut differences = stream(diff, differences_at, header.differences).map_err(failed)?;
    let mut extra = stream(diff, extra_at, u64::MAX - extra_at).map_err(failed)?;

    let file = File::open(old).map_err(failed)?;
    let mut old = Old {
        size: file.metadata().map_err(failed)?.len() as i64,
        file,
        block: Vec::new(),
        start: 0,
    };
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; BLOCK];
    let mut written = 0;
    let mut at: i64 = 0;
    let mut idle = 0;
    while written < header.size {
        let mut step = [0; 24];
        steps.read_exact(&mut step).map_err(invalid)?;
        let size = |at: usize| {
            u64::try_from(number(&step[at..at + 8])).map_err(|_| PatchError::new(DIFF_INVALID))
        };
        let (add, take) = (size(0)?, size(8)?);
        let left = header.size - written;
        if add > left || take > left - add {
            return Err(PatchError::new(DIFF_INVALID));
        }
        idle = if add + take == 0 { idle + 1 } else { 0 };
        if idle > MAX_IDLE {
            return Err(PatchError::new(DIFF_INVALID));
        }
        for (from_old, count) in [(true, add), (false, take)] {
            let mut left = count;
            while left > 0 {
                let part = &mut buffer[..left.min(BLOCK as u64) as usize];
                if from_old {
                    differences.read_exact(part).map_err(invalid)?;
                    old.add_to(part, at).map_err(failed)?;
                    at = at.saturating_add(part.len() as i64);
                } else {
                    extra.read_exact(part).map_err(invalid)?;
                }
                hasher.update(&*part);
                out.write_all(part)
                    .map_err(|_| PatchError::new(REPLACE_FAILED))?;
                left -= part.len() as u64;
                work::add(part.len() as u64);
            }
        }
        written += add + take;
        at = at.saturating_add(number(&step[16..]));
    }
    out.flush().map_err(|_| PatchError::new(REPLACE_FAILED))?;
    Ok(sha256_hex(hasher))
}

/// What there is to do for a task
pub enum Plan {
    /// Not there, and it may be
    Skip,
    /// The file is the result already
    Done,
    Apply {
        path: PathBuf,
        diff: PathBuf,
        diff_hash: String,
        result: Option<String>,
    },
}

fn hash(value: &Option<String>) -> Result<Option<String>, PatchError> {
    value
        .as_deref()
        .map(|hash| normalize(hash).ok_or_else(|| PatchError::new(FAILED)))
        .transpose()
}

/// Looks at the file and the patch, changing nothing
pub fn plan(root: &Path, task: &Delta, track: &Track) -> Result<Plan, PatchError> {
    refuse_own(&task.file)?;
    refuse_own(&task.diff)?;
    let (source, result) = (hash(&task.source)?, hash(&task.result)?);
    let Some(path) = existing_file(root, &task.file)? else {
        return if task.optional {
            Ok(Plan::Skip)
        } else {
            Err(PatchError::new(FILE_MISSING))
        };
    };
    let current = if source.is_some() || result.is_some() {
        Some(sha256_file(&path).ok_or_else(|| PatchError::new(FAILED))?)
    } else {
        None
    };
    if result.is_some() && current == result {
        return Ok(Plan::Done);
    }
    let missing = || PatchError::new(DIFF_MISSING).with("diff", &task.diff);
    let diff = existing_file(root, &task.diff)?.ok_or_else(missing)?;
    let diff_hash = sha256_file(&diff).ok_or_else(missing)?;
    // Without the result's hash, by what this patch did before
    if result.is_none() && track.has_diff(&relative(root, &path)?, &diff_hash) {
        return Ok(Plan::Done);
    }
    if source.is_some() && current != source {
        return Err(PatchError::new(DIFF_SOURCE));
    }
    Ok(Plan::Apply {
        path,
        diff,
        diff_hash,
        result,
    })
}

/// How many bytes a task goes through: the file and the patch read to check
/// them, the result written, and both versions hashed for undoing it (see
/// `Track::changing`). 0 when that can't be told; `plan` then says why.
fn work_of(root: &Path, task: &Delta) -> u64 {
    let size = |path: &str| {
        let path = existing_file(root, path).ok().flatten()?;
        Some((fs::metadata(&path).ok()?.len(), path))
    };
    let (Some((file, _)), Some((diff, diff_path))) = (size(&task.file), size(&task.diff)) else {
        return 0;
    };
    let made = File::open(diff_path)
        .ok()
        .and_then(|mut diff| read_header(&mut diff).ok())
        .map_or(0, |header| header.size);
    let checked = task.source.is_some() || task.result.is_some();
    file * (1 + u64::from(checked)) + diff + made * 2
}

/// Runs a task: 1 when it changed the file, 0 when it was the result
/// already, `None` when it isn't there and may be
pub fn patch_delta_in(
    root: &Path,
    task: &Delta,
    track: &mut Track,
) -> Result<Option<usize>, PatchError> {
    work::begin(Phase::Patching, work_of(root, task));
    work::file(&task.file);
    let (path, diff, diff_hash, result) = match plan(root, task, track)? {
        Plan::Skip => return Ok(None),
        Plan::Done => return Ok(Some(0)),
        Plan::Apply {
            path,
            diff,
            diff_hash,
            result,
        } => (path, diff, diff_hash, result),
    };
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".patch-tmp");
    let tmp = PathBuf::from(tmp);
    let made = make(&path, &diff, &tmp, result.as_deref());
    let placed = made.and_then(|()| {
        track.changing_file(root, &path, || {
            fs::rename(&tmp, &path).map_err(|_| PatchError::new(REPLACE_FAILED))
        })
    });
    if placed.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    placed?;
    track.add_diff(&relative(root, &path)?, diff_hash)?;
    Ok(Some(1))
}

/// Writes the result to `tmp` and checks it
fn make(old: &Path, diff: &Path, tmp: &Path, result: Option<&str>) -> Result<(), PatchError> {
    let file = File::create(tmp).map_err(|_| PatchError::new(REPLACE_FAILED))?;
    let mut out = BufWriter::new(file);
    let made = apply(old, diff, &mut out)?;
    drop(out);
    if result.is_some_and(|wanted| wanted != made) {
        return Err(PatchError::new(DIFF_RESULT));
    }
    // Keeps the file's mode, such as an executable bit
    #[cfg(unix)]
    fs::metadata(old)
        .and_then(|meta| fs::set_permissions(tmp, meta.permissions()))
        .map_err(|_| PatchError::new(REPLACE_FAILED))?;
    Ok(())
}

/// Applies the binary difference `task` names in the instance folder `dir`,
/// see `patch_delta_in`
#[tauri::command]
pub async fn patch_delta(
    app: tauri::AppHandle,
    dir: String,
    task: Delta,
    patch: Option<String>,
    channel: Channel<DownloadState>,
) -> Result<Option<usize>, PatchError> {
    // A seeding torrent's files must not change under it (providers::torrent::seed)
    crate::providers::torrent::seed::stop_in(&app, &dir).await;
    tauri::async_runtime::spawn_blocking(move || {
        let root = instance_root(&dir)?;
        let mut track = Track::open(&root, patch.as_deref());
        work::reported(channel, || patch_delta_in(&root, &task, &mut track))
            .map_err(|error| error.with("file", &task.file))
    })
    .await
    .map_err(|_| PatchError::new(FAILED))?
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use bzip2::{write::BzEncoder, Compression};

    fn sized(value: i64) -> [u8; 8] {
        let raw = value.unsigned_abs() | if value < 0 { 1 << 63 } else { 0 };
        raw.to_le_bytes()
    }

    fn packed(data: &[u8]) -> Vec<u8> {
        let mut encoder = BzEncoder::new(Vec::new(), Compression::best());
        encoder.write_all(data).unwrap();
        encoder.finish().unwrap()
    }

    /// A patch with the given steps and streams
    pub fn bsdiff(steps: &[[i64; 3]], differences: &[u8], extra: &[u8], size: i64) -> Vec<u8> {
        let steps: Vec<u8> = steps
            .iter()
            .flatten()
            .flat_map(|value| sized(*value))
            .collect();
        let (steps, differences) = (packed(&steps), packed(differences));
        let mut diff = MAGIC.to_vec();
        diff.extend(sized(steps.len() as i64));
        diff.extend(sized(differences.len() as i64));
        diff.extend(sized(size));
        diff.extend(steps);
        diff.extend(differences);
        diff.extend(packed(extra));
        diff
    }

    /// Makes "Hello, old world" into "old world: HellO!"
    pub fn sample() -> Vec<u8> {
        // Take from 7 on, then new text, then from the start with one change
        bsdiff(
            &[[0, 0, 7], [9, 2, -16], [5, 1, 0]],
            &[
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                b'O'.wrapping_sub(b'o'),
            ],
            b": !",
            17,
        )
    }
    const OLD: &[u8] = b"Hello, old world";
    const NEW: &[u8] = b"old world: HellO!";

    fn sha(data: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(data);
        sha256_hex(hasher)
    }

    fn task(source: Option<&[u8]>, result: Option<&[u8]>) -> Delta {
        Delta {
            file: "game.bin".into(),
            diff: "game.bsdiff".into(),
            source: source.map(sha),
            result: result.map(|data| format!("sha256:{}", sha(data).to_uppercase())),
            optional: false,
        }
    }

    fn instance(name: &str, diff: &[u8]) -> PathBuf {
        let root = instance_root(scratch(name).to_str().unwrap()).unwrap();
        fs::write(root.join("game.bin"), OLD).unwrap();
        fs::write(root.join("game.bsdiff"), diff).unwrap();
        root
    }

    #[test]
    fn makes_the_new_file_and_knows_it_again() {
        let root = instance("delta-apply", &sample());
        let task = task(Some(OLD), Some(NEW));
        let mut track = Track::none();
        assert_eq!(patch_delta_in(&root, &task, &mut track), Ok(Some(1)));
        assert_eq!(fs::read(root.join("game.bin")).unwrap(), NEW);
        assert_eq!(patch_delta_in(&root, &task, &mut track), Ok(Some(0)));
        // The result needs no patch file
        fs::remove_file(root.join("game.bsdiff")).unwrap();
        assert_eq!(patch_delta_in(&root, &task, &mut track), Ok(Some(0)));
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn tells_how_far_it_is() {
        let root = instance("delta-progress", &sample());
        let task = task(Some(OLD), Some(NEW));
        let mut track = Track::open(&root, Some("p"));
        let (done, sent) =
            work::tests::reports(|| patch_delta_in(&root, &task, &mut track).unwrap());
        assert_eq!(done, Some(1));
        // The file twice, the patch, and the result twice
        let total = (OLD.len() * 2 + sample().len() + NEW.len() * 2) as u64;
        let end = ("patching".into(), "game.bin".into(), total, total);
        assert_eq!(sent.last(), Some(&end));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_another_file_and_another_result() {
        let root = instance("delta-refuse", &sample());
        let mut track = Track::none();
        let key = |result: Result<Option<usize>, PatchError>| result.unwrap_err().key;
        assert_eq!(
            key(patch_delta_in(
                &root,
                &task(Some(b"other"), None),
                &mut track
            )),
            DIFF_SOURCE
        );
        assert_eq!(
            key(patch_delta_in(
                &root,
                &task(None, Some(b"other")),
                &mut track
            )),
            DIFF_RESULT
        );
        let mut missing = task(None, None);
        missing.file = "none.bin".into();
        assert_eq!(
            key(patch_delta_in(&root, &missing, &mut track)),
            FILE_MISSING
        );
        missing.optional = true;
        assert_eq!(patch_delta_in(&root, &missing, &mut track), Ok(None));
        for path in ["../game.bin", ".launcher-backup/x", "C:\\game.bin"] {
            missing.file = path.into();
            assert!(patch_delta_in(&root, &missing, &mut track).is_err());
        }
        // Untouched, with nothing left behind
        assert_eq!(fs::read(root.join("game.bin")).unwrap(), OLD);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn broken_patches_fail_without_harm() {
        let good = sample();
        let mut broken: Vec<(Vec<u8>, &str)> = vec![
            (
                b"\xd6\xc3\xc4\x00 an xdelta patch".to_vec(),
                DIFF_UNSUPPORTED,
            ),
            (Vec::new(), DIFF_UNSUPPORTED),
            // More than the file it says it makes
            (bsdiff(&[[17, 0, 0]], &[0; 17], b"", 16), DIFF_INVALID),
            // Less, and sizes below zero
            (bsdiff(&[[4, 0, 0]], &[0; 4], b"", 16), DIFF_INVALID),
            (bsdiff(&[[-4, 0, 0]], &[0; 4], b"", 16), DIFF_INVALID),
            (bsdiff(&[], b"", b"", -1), DIFF_INVALID),
            (bsdiff(&[], b"", b"", i64::MAX), DIFF_TOO_LARGE),
            // Steps that never write anything
            (
                bsdiff(&vec![[0, 0, 1]; 1 << 17], b"", b"", 16),
                DIFF_INVALID,
            ),
        ];
        let mut lengths = good.clone();
        lengths[8..16].copy_from_slice(&sized(i64::MAX));
        broken.push((lengths, DIFF_INVALID));
        let root = instance("delta-broken", b"");
        for (diff, key) in &broken {
            fs::write(root.join("game.bsdiff"), diff).unwrap();
            let error = patch_delta_in(&root, &task(None, None), &mut Track::none()).unwrap_err();
            assert_eq!(&error.key, key);
        }
        // Cut off or changed anywhere: an error or the right result, no panic
        for at in 0..good.len() {
            fs::write(root.join("game.bsdiff"), &good[..at]).unwrap();
            // Only the end of the last stream, its checksum, can go unnoticed
            match patch_delta_in(&root, &task(None, None), &mut Track::none()) {
                Ok(_) => assert_eq!(fs::read(root.join("game.bin")).unwrap(), NEW),
                Err(_) => assert_eq!(fs::read(root.join("game.bin")).unwrap(), OLD),
            }
            fs::write(root.join("game.bin"), OLD).unwrap();
            let mut flipped = good.clone();
            flipped[at] ^= 0x5a;
            fs::write(root.join("game.bsdiff"), flipped).unwrap();
            let _ = patch_delta_in(&root, &task(None, Some(NEW)), &mut Track::none());
            fs::write(root.join("game.bin"), OLD).unwrap();
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    /// One another program made (qbsdiff 1.4)
    #[test]
    fn reads_a_real_patch() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let diff = STANDARD.decode(REAL).unwrap();
        let old: String = (0..200)
            .map(|line| format!("line {line}: {}\n", line * line))
            .collect();
        let new = format!(
            "a new start\n{}",
            old.replace("line 50:", "LINE 50:")
                .replace("line 120: 14400\n", "")
        );
        let root = instance("delta-real", &diff);
        fs::write(root.join("game.bin"), &old).unwrap();
        let task = task(Some(old.as_bytes()), Some(new.as_bytes()));
        assert_eq!(
            patch_delta_in(&root, &task, &mut Track::none()),
            Ok(Some(1))
        );
        assert_eq!(fs::read_to_string(root.join("game.bin")).unwrap(), new);
        fs::remove_dir_all(root).unwrap();
    }
    const REAL: &str = "QlNESUZGNDA5AAAAAAAAADMAAAAAAAAAfAsAAAAAAABCWmg2MUFZJlNZirta4gAAAOCAzRxQAAAAoAAgADEA000CUBGafy89YAnTk7CXC7kinChIRV2tcQBCWmg2MUFZJlNZZJA6mAAAAsBBwAAQAEAEAAggADDNAIpiTBuGihXRTxdyRThQkGSQOphCWmg2MUFZJlNZArnCswAAAdGAABBAACIBHIAgACIGJkIMmIYgHJY5PF3JFOFCQArnCsw=";

    #[test]
    fn reads_zeros_outside_the_old_file() {
        let root = instance(
            "delta-outside",
            &bsdiff(&[[0, 0, -2], [4, 0, 14], [2, 0, 0]], b"abcdef", b"", 6),
        );
        let task = task(None, None);
        assert_eq!(
            patch_delta_in(&root, &task, &mut Track::none()),
            Ok(Some(1))
        );
        // -2..2 is "\0\0He", then 16.. is past the end
        let made = [b'a', b'b', b'c' + b'H', b'd'.wrapping_add(b'e'), b'e', b'f'];
        assert_eq!(fs::read(root.join("game.bin")).unwrap(), made);
        fs::remove_dir_all(root).unwrap();
    }
}
