//! The progress of what a job does to files besides fetching them: unpacking
//! an archive, checking files against their hashes, and patching.
//!
//! That work runs on one blocking thread, some of it deep in code that also
//! runs with nobody watching (hashing a file, say). So the thread holds the
//! report: `reported` sets it for a closure, `begin` names what is done and
//! how much of it there is, and whatever goes through bytes calls `add`.
//! Outside of `reported` they do nothing.

use std::{
    cell::RefCell,
    io::{self, Read},
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::ipc::Channel;

use super::DownloadState;

// Each event re-renders the download's progress
const SEND_EVERY: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Unpacking,
    Checking,
    Patching,
}

struct Work {
    channel: Channel<DownloadState>,
    phase: Option<Phase>,
    file: String,
    done: u64,
    total: u64,
    // Which part of the work this is, of how many
    part: (u64, u64),
    sent: Instant,
}

impl Work {
    fn send(&mut self) {
        let Some(phase) = self.phase else { return };
        let (index, count) = self.part;
        // Counted from an estimate: never past the end
        let done = self.done.min(self.total);
        let _ = self.channel.send(DownloadState::WorkProgress {
            phase,
            file: self.file.clone(),
            done: self.total.saturating_mul(index).saturating_add(done),
            total: self.total.saturating_mul(count),
        });
        self.sent = Instant::now();
    }

    fn send_in_time(&mut self) {
        if self.sent.elapsed() >= SEND_EVERY {
            self.send();
        }
    }
}

thread_local! {
    static CURRENT: RefCell<Option<Work>> = const { RefCell::new(None) };
}

fn with(change: impl FnOnce(&mut Work)) {
    // Also called back from UnRAR, which nothing may unwind through
    let _ = CURRENT.try_with(|current| {
        if let Ok(mut current) = current.try_borrow_mut() {
            if let Some(work) = current.as_mut() {
                change(work);
            }
        }
    });
}

/// Ends the report also when the work panics: the thread is used again
struct Ending;

impl Drop for Ending {
    fn drop(&mut self) {
        with(Work::send);
        let _ = CURRENT.try_with(|current| current.take());
    }
}

/// Runs `work`, telling `channel` how far it is
pub fn reported<T>(channel: Channel<DownloadState>, work: impl FnOnce() -> T) -> T {
    CURRENT.set(Some(Work {
        channel,
        phase: None,
        file: String::new(),
        done: 0,
        total: 0,
        part: (0, 1),
        sent: Instant::now(),
    }));
    let _ending = Ending;
    work()
}

/// Starts on `total` bytes of work, or an unknown amount with 0
pub fn begin(phase: Phase, total: u64) {
    with(|work| {
        work.phase = Some(phase);
        work.file.clear();
        work.done = 0;
        work.total = total;
        work.send();
    });
}

/// What `begin` starts next is the part at `index` (from 0) of `count`, all
/// counted as equally long
pub fn part(index: usize, count: usize) {
    with(|work| work.part = (index as u64, count.max(1) as u64));
}

/// The file worked on now, to show
pub fn file(name: &str) {
    with(|work| {
        if work.file != name {
            work.file = name.to_string();
            work.send_in_time();
        }
    });
}

/// This many more bytes are done
pub fn add(bytes: u64) {
    with(|work| {
        work.done = work.done.saturating_add(bytes);
        work.send_in_time();
    });
}

/// Counts what is read through it
pub struct Counted<R>(pub R);

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = self.0.read(buffer)?;
        add(read as u64);
        Ok(read)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// Runs `work` and gives what it reported: phase, file, done and total
    pub fn reports<T>(work: impl FnOnce() -> T) -> (T, Vec<(String, String, u64, u64)>) {
        let sent = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&sent);
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let event: serde_json::Value = serde_json::from_str(&json).unwrap();
                assert_eq!(event["event"], "workProgress");
                let data = &event["data"];
                let text = |key: &str| data[key].as_str().unwrap().to_string();
                let number = |key: &str| data[key].as_u64().unwrap();
                seen.lock().unwrap().push((
                    text("phase"),
                    text("file"),
                    number("done"),
                    number("total"),
                ));
            }
            Ok(())
        });
        let result = reported(channel, work);
        let sent = sent.lock().unwrap().clone();
        (result, sent)
    }

    #[test]
    fn tells_how_far_each_part_is() {
        let ((), sent) = reports(|| {
            // Before anything began there is nothing to tell
            add(5);
            part(0, 2);
            begin(Phase::Unpacking, 10);
            file("a.bin");
            add(10);
            part(1, 2);
            begin(Phase::Unpacking, 4);
            // More than was estimated
            add(9);
        });
        let event = |done, total| ("unpacking".to_string(), String::new(), done, total);
        assert_eq!(sent, [event(0, 20), event(4, 8), event(8, 8)]);
        // Nobody watches any more
        add(1);
    }
}
