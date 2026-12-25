//! A crash dump is a copy of parts of the launcher's memory: every thread's
//! stack and registers, and the list of loaded libraries with their paths. It
//! can't be cleaned like text. On Linux it also carries the process's whole
//! environment and command line, which say nothing about a crash: those are
//! blanked.

/// The stream types of Breakpad's Linux extensions
const LINUX_CMD_LINE: u32 = 0x4767_0006;
const LINUX_ENVIRON: u32 = 0x4767_0007;

const ENTRY_SIZE: usize = 12;

fn read_u32(dump: &[u8], at: usize) -> Option<u32> {
    let bytes = dump.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

/// Overwrites the environment and command line streams with zeros. Leaves
/// anything that isn't a minidump alone.
pub fn blank_environment(dump: &mut [u8]) {
    if !dump.starts_with(b"MDMP") {
        return;
    }
    let (Some(count), Some(directory)) = (read_u32(dump, 8), read_u32(dump, 12)) else {
        return;
    };
    for index in 0..count as usize {
        let entry = directory as usize + index * ENTRY_SIZE;
        let (Some(kind), Some(size), Some(start)) = (
            read_u32(dump, entry),
            read_u32(dump, entry + 4),
            read_u32(dump, entry + 8),
        ) else {
            return;
        };
        if kind == LINUX_CMD_LINE || kind == LINUX_ENVIRON {
            let start = start as usize;
            let end = start.saturating_add(size as usize).min(dump.len());
            if let Some(stream) = dump.get_mut(start..end) {
                stream.fill(0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blanks_only_the_environment_and_command_line() {
        let streams: [(u32, &[u8]); 3] = [
            (3, b"threads"),
            (LINUX_ENVIRON, b"HOME=/home/gabe"),
            (LINUX_CMD_LINE, b"/usr/bin/x"),
        ];
        let mut dump = b"MDMP\0\0\0\0".to_vec();
        dump.extend(3u32.to_le_bytes());
        dump.extend(32u32.to_le_bytes());
        dump.resize(32, 0);
        let mut at = 32 + streams.len() * ENTRY_SIZE;
        for (kind, data) in streams {
            for value in [kind, data.len() as u32, at as u32] {
                dump.extend(value.to_le_bytes());
            }
            at += data.len();
        }
        for (_, data) in streams {
            dump.extend(data);
        }
        let length = dump.len();
        blank_environment(&mut dump);
        assert_eq!(dump.len(), length);
        assert_eq!(&dump[68..75], b"threads");
        assert!(dump[75..].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn survives_damaged_dumps() {
        let mut other = b"HOME=/home/gabe".to_vec();
        blank_environment(&mut other);
        assert_eq!(other, b"HOME=/home/gabe");
        blank_environment(&mut b"MDMP".to_vec());
        let mut far = b"MDMP\0\0\0\0\xff\xff\xff\xff\xff\xff\xff\xff".to_vec();
        blank_environment(&mut far);
    }
}
