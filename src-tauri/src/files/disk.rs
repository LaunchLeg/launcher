//! Telling a full disk apart from the other reasons a file can't be written.

use std::error::Error;
use std::io::{self, ErrorKind};

pub const NO_SPACE: &str = "errors.download.no_space";
pub const WRITE_FAILED: &str = "errors.download.write_failed";

/// Whether an error, or one that led to it, is a disk without space left
pub fn is_full(error: &(dyn Error + 'static)) -> bool {
    let mut next = Some(error);
    while let Some(error) = next {
        if error.downcast_ref::<io::Error>().is_some_and(io_full) {
            return true;
        }
        next = error.source();
    }
    false
}

fn io_full(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded
    )
    // An error put inside this one isn't among its sources
    || error.get_ref().is_some_and(|inner| is_full(inner))
}

/// The error key for a file that couldn't be written: a full disk's own, or
/// `other`
pub fn write_error(error: &io::Error, other: &str) -> String {
    if io_full(error) { NO_SPACE } else { other }.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_a_full_disk_also_inside_another_error() {
        let full = || io::Error::from(ErrorKind::StorageFull);
        assert!(is_full(&full()));
        assert!(is_full(&io::Error::other(full())));
        assert!(!is_full(&io::Error::from(ErrorKind::PermissionDenied)));
        assert_eq!(write_error(&full(), "other"), NO_SPACE);
        assert_eq!(
            write_error(&ErrorKind::PermissionDenied.into(), "other"),
            "other"
        );
    }

    #[cfg(windows)]
    #[test]
    fn knows_the_codes_of_windows() {
        // ERROR_HANDLE_DISK_FULL and ERROR_DISK_FULL
        for code in [39, 112] {
            assert!(is_full(&io::Error::from_raw_os_error(code)));
        }
    }
}
