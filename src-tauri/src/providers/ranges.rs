//! One file over several connections at once, like a download manager: many
//! file hosts slow each connection down rather than the visitor. Each
//! connection asks for pieces of the file and writes them where they belong.
//!
//! Only when the server proves that it gives pieces of the very file it
//! offered. Otherwise the file comes over the connection it was offered on,
//! see providers::https. A host that allows fewer connections turns some
//! away: those stop, and the others bring their pieces.
//!
//! One that is stopped, or loses its connection for good, leaves its file and
//! a record of what is in it (providers::partial): the next try goes on from
//! there while the server still has the same version.

use std::{
    collections::{BTreeSet, VecDeque},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Duration,
};

use reqwest::{
    header::{HeaderValue, ACCEPT_RANGES, CONTENT_RANGE, ETAG, IF_RANGE, LAST_MODIFIED, RANGE},
    StatusCode,
};
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncSeekExt, AsyncWriteExt},
    sync::watch,
};

use crate::{
    download::{checksum::sha256_hex, wait_cancelled, DownloadState},
    files::disk::{write_error, NO_SPACE, WRITE_FAILED},
    providers::{
        https::{
            send_error, status_error, CANCELLED, CONNECTION_LOST, HTTP_FAILED, PROGRESS_EVERY,
            SERVER_BUSY,
        },
        partial::{start_over, Partial},
    },
};

/// Whether a piece failed on this computer's disk rather than on the way
fn not_written(error: &str) -> bool {
    [WRITE_FAILED, NO_SPACE].contains(&error)
}

// How much one request asks for: enough that asking costs little next to it,
// and little enough that the connections end together. A large file has larger
// pieces, as a host may count requests.
const PIECE: u64 = 32 << 20;
const MAX_PIECE: u64 = 128 << 20;
const PIECES: u64 = 64;
// A smaller file is there soon enough over one connection
const MIN_SIZE: u64 = 2 * PIECE;
// How often in a row a piece may bring nothing before the download fails
const TRIES: u32 = 5;
const WAIT: Duration = Duration::from_secs(1);
// How long a server has to show that it gives pieces
const ASK_TIMEOUT: Duration = Duration::from_secs(10);
// How often what is there is recorded, for a launcher that ends without
// stopping its downloads
const SAVE_EVERY: Duration = Duration::from_secs(15);
// How much of a piece comes before it counts as there
const FLUSH_EVERY: u64 = 8 << 20;

/// A file whose server gives any piece of it
#[derive(Clone)]
pub(crate) struct Ranged {
    // One connection per request at a time: HTTP/2 would send them all over one
    client: reqwest::Client,
    url: reqwest::Url,
    // Which version of the file the pieces have to be from: its tag, or when
    // it last changed
    version: HeaderValue,
    size: u64,
    connections: usize,
    piece: u64,
    wait: Duration,
}

/// Where a piece starts, and the whole file's size, from `Content-Range`
fn content_range(value: &str) -> Option<(u64, u64)> {
    let (range, size) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, _) = range.split_once('-')?;
    Some((start.parse().ok()?, size.parse().ok()?))
}

impl Ranged {
    /// The file `response` offers, when its server says that it gives pieces
    /// of it, and does when asked for its first byte
    pub(crate) async fn of(
        response: &reqwest::Response,
        client: reqwest::Client,
        connections: usize,
    ) -> Option<Self> {
        let header = |name| response.headers().get(name);
        // A weak tag (W/"...") does not promise the same bytes
        let version = header(ETAG)
            .filter(|tag| tag.as_bytes().starts_with(b"\""))
            .or_else(|| header(LAST_MODIFIED))?
            .clone();
        let size = response.content_length()?;
        if connections < 2
            || size < MIN_SIZE
            || !header(ACCEPT_RANGES)?
                .as_bytes()
                .eq_ignore_ascii_case(b"bytes")
        {
            return None;
        }
        let file = Self {
            client,
            url: response.url().clone(),
            version,
            size,
            connections,
            piece: (size / PIECES).clamp(PIECE, MAX_PIECE),
            wait: WAIT,
        };
        let asked = tokio::time::timeout(ASK_TIMEOUT, file.ask(0, 1)).await;
        asked.ok()?.ok()?;
        Some(file)
    }

    /// Asks for the bytes from `start` up to `end`
    async fn ask(&self, start: u64, end: u64) -> Result<reqwest::Response, String> {
        let response = self
            .client
            .get(self.url.clone())
            .header(RANGE, format!("bytes={start}-{}", end - 1))
            .header(IF_RANGE, self.version.clone())
            .send()
            .await
            .map_err(|error| send_error(&error).to_string())?;
        if !response.status().is_success() {
            return Err(status_error(response.status()).into());
        }
        // The whole file in place of a piece: it changed meanwhile
        let range = response.headers().get(CONTENT_RANGE);
        let given = range
            .and_then(|range| range.to_str().ok())
            .and_then(content_range);
        if response.status() != StatusCode::PARTIAL_CONTENT || given != Some((start, self.size)) {
            return Err(HTTP_FAILED.into());
        }
        Ok(response)
    }

    /// Writes the file to `path` like `https::transfer`, over all its
    /// connections, going on from what `record` says is there. Every handle
    /// on it is closed before this returns. When it fails, `record` is only
    /// there if the next try can go on from the file.
    pub(crate) async fn transfer(
        self,
        path: &Path,
        record: Option<&Path>,
        channel: &Channel<DownloadState>,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<(u64, String), String> {
        let (size, piece) = (self.size, self.piece);
        // Without a version it can write down, it is not gone on from
        let version = self.version.to_str().ok().map(str::to_string);
        let record = record.filter(|_| version.is_some());
        let mut partial = Partial::new(path, version.unwrap_or_default(), size, piece);
        if record.is_some_and(|record| partial.resume(record)) {
            // There already: progress, but nothing fetched
            let _ = channel.send(DownloadState::FileSkipped {
                filename: String::new(),
                bytes: partial.bytes(),
            });
        } else {
            if let Some(record) = record {
                start_over(record, path);
            }
            let file = tokio::fs::File::create(path)
                .await
                .map_err(|error| write_error(&error, WRITE_FAILED))?;
            let sized = file.set_len(size).await;
            drop(file.into_std().await);
            sized.map_err(|error| write_error(&error, WRITE_FAILED))?;
        }

        let (written, done) = std::sync::mpsc::channel();
        let mut waiting = VecDeque::new();
        for (index, reached) in partial.reached.iter().enumerate() {
            let (start, end) = partial.bounds(index);
            if start + reached == end {
                let _ = written.send(index as u64);
            } else {
                waiting.push_back(Rest {
                    index: index as u64,
                    at: start + reached,
                    end,
                });
            }
        }
        // Stops the others when one fails, or all of them
        let (stop, stopped) = watch::channel(false);
        let hashed = path.to_path_buf();
        let halted = stopped.clone();
        let mut hash = tokio::task::spawn_blocking(move || {
            hash_in_order(&hashed, size, piece, &done, &halted)
        });
        let left = Arc::new(Mutex::new(Left {
            waiting,
            open: self.connections,
        }));
        let partial = Arc::new(Mutex::new(partial));
        let received = Arc::new(AtomicU64::new(0));
        let mut workers = tokio::task::JoinSet::new();
        for _ in 0..self.connections {
            workers.spawn(
                Worker {
                    file: self.clone(),
                    path: path.to_path_buf(),
                    left: Arc::clone(&left),
                    partial: Arc::clone(&partial),
                    received: Arc::clone(&received),
                    written: written.clone(),
                    stop: stopped.clone(),
                }
                .run(),
            );
        }
        drop(written);

        let report = || {
            let bytes = received.swap(0, Ordering::Relaxed);
            if bytes > 0 {
                let _ = channel.send(DownloadState::ChunkCompleted { bytes });
            }
        };
        let save = |record: &Path| {
            let (partial, record) = (lock(&partial).clone(), record.to_path_buf());
            tokio::task::spawn_blocking(move || {
                if let Err(error) = partial.save(&record) {
                    eprintln!("Not recording how far a download is: {error}");
                }
            })
        };
        let mut saving: Option<tokio::task::JoinHandle<()>> = None;
        let mut result = Ok(());
        let mut tick = tokio::time::interval(PROGRESS_EVERY);
        let mut save_tick =
            tokio::time::interval_at(tokio::time::Instant::now() + SAVE_EVERY, SAVE_EVERY);
        loop {
            tokio::select! {
                ended = workers.join_next() => {
                    let Some(ended) = ended else { break };
                    let ended = ended.unwrap_or_else(|_| Err(CONNECTION_LOST.into()));
                    if result.is_ok() && ended.is_err() {
                        result = ended;
                        let _ = stop.send(true);
                    }
                }
                _ = wait_cancelled(cancel), if result.is_ok() => {
                    result = Err(CANCELLED.into());
                    let _ = stop.send(true);
                }
                _ = tick.tick() => report(),
                _ = save_tick.tick() => {
                    // A slow disk may still be at the last one
                    if saving.as_ref().is_none_or(|saving| saving.is_finished()) {
                        saving = record.map(save);
                    }
                }
            }
        }
        report();
        // Reading back what was there before may take a while longer
        let hash = tokio::select! {
            hash = &mut hash => hash,
            _ = wait_cancelled(cancel), if result.is_ok() => {
                result = Err(CANCELLED.into());
                let _ = stop.send(true);
                hash.await
            }
        };
        if let Some(saving) = saving {
            let _ = saving.await;
        }
        let result =
            result.and_then(|()| hash.ok().flatten().ok_or_else(|| WRITE_FAILED.to_string()));
        if let Some(record) = record {
            let goes_on = matches!(&result, Err(error)
                if [CANCELLED, CONNECTION_LOST, SERVER_BUSY].contains(&error.as_str()))
                && lock(&partial).bytes() > 0;
            if goes_on {
                let _ = save(record).await;
            } else {
                let _ = std::fs::remove_file(record);
            }
        }
        Ok((size, result?))
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Part of a piece still to be fetched
struct Rest {
    index: u64,
    at: u64,
    end: u64,
}

/// What is left to fetch, shared by the connections
struct Left {
    // The pieces nobody has, in order; first what a connection had that the
    // host then turned away
    waiting: VecDeque<Rest>,
    // The connections still at work
    open: usize,
}

/// One of the connections
struct Worker {
    file: Ranged,
    path: PathBuf,
    left: Arc<Mutex<Left>>,
    // What is in the file, for the next try
    partial: Arc<Mutex<Partial>>,
    // Bytes not reported yet
    received: Arc<AtomicU64>,
    // Told each piece that is written
    written: std::sync::mpsc::Sender<u64>,
    stop: watch::Receiver<bool>,
}

impl Worker {
    /// Takes one piece after the other until none is left, or the host wants
    /// fewer connections
    async fn run(mut self) -> Result<(), String> {
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&self.path)
            .await
            .map_err(|error| write_error(&error, WRITE_FAILED))?;
        let result = self.pieces(&mut file).await;
        // Windows keeps an open file
        drop(file.into_std().await);
        result
    }

    /// The next part to fetch. With none, this connection is done.
    fn take(&self) -> Option<Rest> {
        let mut left = lock(&self.left);
        let rest = left.waiting.pop_front();
        if rest.is_none() {
            left.open -= 1;
        }
        rest
    }

    /// Leaves `rest` to the other connections. Not when this is the last one.
    fn hand_over(&self, rest: &Rest) -> bool {
        let mut left = lock(&self.left);
        if left.open < 2 {
            return false;
        }
        left.open -= 1;
        left.waiting.push_front(Rest { ..*rest });
        true
    }

    async fn pieces(&mut self, file: &mut tokio::fs::File) -> Result<(), String> {
        while let Some(mut rest) = self.take() {
            let brought = self.piece(file, &mut rest).await;
            // What came before it was stopped counts too. After a failed
            // write it is not known what did.
            if !matches!(&brought, Err(error) if not_written(error)) {
                self.flush(file, &rest).await?;
            }
            if !brought? {
                return Ok(());
            }
            let _ = self.written.send(rest.index);
        }
        Ok(())
    }

    /// Waits until what came of the piece is written, and counts it as there
    async fn flush(&self, file: &mut tokio::fs::File, rest: &Rest) -> Result<(), String> {
        file.flush()
            .await
            .map_err(|error| write_error(&error, WRITE_FAILED))?;
        let mut partial = lock(&self.partial);
        let index = rest.index as usize;
        let (start, _) = partial.bounds(index);
        partial.reached[index] = rest.at - start;
        Ok(())
    }

    /// Brings one piece, going on from where a lost connection left it.
    /// `false` when the host turned this connection away and another one goes
    /// on with the piece: many allow a visitor only so many.
    async fn piece(&mut self, file: &mut tokio::fs::File, rest: &mut Rest) -> Result<bool, String> {
        file.seek(SeekFrom::Start(rest.at))
            .await
            .map_err(|error| write_error(&error, WRITE_FAILED))?;
        let mut tries = 0;
        while rest.at < rest.end {
            let before = rest.at;
            let Err(error) = self.read(file, rest).await else {
                break;
            };
            if error == CANCELLED || not_written(&error) {
                return Err(error);
            }
            tries = if rest.at > before { 1 } else { tries + 1 };
            // An answer without the piece, or no answer time after time
            if error != CONNECTION_LOST || tries >= TRIES {
                self.flush(file, rest).await?;
                if self.hand_over(rest) {
                    return Ok(false);
                }
            }
            if tries >= TRIES {
                return Err(error);
            }
            tokio::select! {
                _ = tokio::time::sleep(self.file.wait * tries) => {}
                _ = wait_cancelled(&mut self.stop) => return Err(CANCELLED.into()),
            }
        }
        Ok(true)
    }

    /// Writes what one request brings, moving `rest` along
    async fn read(&mut self, file: &mut tokio::fs::File, rest: &mut Rest) -> Result<(), String> {
        let mut flushed = rest.at;
        let mut response = tokio::select! {
            response = self.file.ask(rest.at, rest.end) => response?,
            _ = wait_cancelled(&mut self.stop) => return Err(CANCELLED.into()),
        };
        while rest.at < rest.end {
            let chunk = tokio::select! {
                chunk = response.chunk() => chunk.map_err(|_| CONNECTION_LOST.to_string())?,
                _ = wait_cancelled(&mut self.stop) => return Err(CANCELLED.into()),
            };
            let chunk = chunk.ok_or(CONNECTION_LOST)?;
            let bytes = chunk.len() as u64;
            // Into the next piece, which another connection writes
            if bytes > rest.end - rest.at {
                return Err(HTTP_FAILED.into());
            }
            crate::download::activity::count_received(bytes);
            tokio::select! {
                _ = crate::download::settings::throttle_http(chunk.len()) => {}
                _ = wait_cancelled(&mut self.stop) => return Err(CANCELLED.into()),
            }
            file.write_all(&chunk)
                .await
                .map_err(|error| write_error(&error, WRITE_FAILED))?;
            rest.at += bytes;
            self.received.fetch_add(bytes, Ordering::Relaxed);
            if rest.at - flushed >= FLUSH_EVERY {
                self.flush(file, rest).await?;
                flushed = rest.at;
            }
        }
        Ok(())
    }
}

/// The file's SHA-256, read back in order while its pieces are written in
/// any, so that the end does not wait for all of it to be read. `None` when a
/// piece never comes or can't be read, or once `stop` says so.
fn hash_in_order(
    path: &Path,
    size: u64,
    piece: u64,
    written: &std::sync::mpsc::Receiver<u64>,
    stop: &watch::Receiver<bool>,
) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    let mut waiting = BTreeSet::new();
    let mut index = 0;
    while index * piece < size {
        while !waiting.remove(&index) {
            waiting.insert(written.recv().ok()?);
        }
        let start = index * piece;
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut left = piece.min(size - start);
        while left > 0 {
            if *stop.borrow() {
                return None;
            }
            let length = left.min(buffer.len() as u64) as usize;
            file.read_exact(&mut buffer[..length]).ok()?;
            hasher.update(&buffer[..length]);
            left -= length as u64;
        }
        index += 1;
    }
    Some(sha256_hex(hasher))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;
    use std::sync::atomic::AtomicBool;
    use tokio::{io::AsyncReadExt, net::TcpListener};

    /// How the test server treats requests
    #[derive(Clone, Copy, PartialEq)]
    enum Server {
        Good,
        // Closes the first connections halfway through their piece
        Drops,
        // Sends the whole file whatever is asked for
        Whole,
        // Sends the start of a piece and no more
        Stalls,
        // Gives a visitor one connection at a time
        OnlyOne,
        // Turns everyone away
        Refuses,
    }

    // Whether the one connection `OnlyOne` gives is taken
    static ONE: AtomicBool = AtomicBool::new(false);

    fn body() -> Vec<u8> {
        (0..100_003u32).map(|n| (n * 7 % 251) as u8).collect()
    }

    async fn serve(kind: Server) -> reqwest::Url {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(AtomicU64::new(0));
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let nth = requests.fetch_add(1, Ordering::Relaxed);
                tokio::spawn(async move {
                    let body = body();
                    let mut buffer = [0u8; 4096];
                    let read = socket.read(&mut buffer).await.unwrap_or(0);
                    let asked = String::from_utf8_lossy(&buffer[..read]).to_lowercase();
                    let range = asked.split("range: bytes=").nth(1).unwrap();
                    let (start, end) = range.lines().next().unwrap().split_once('-').unwrap();
                    let start: usize = start.parse().unwrap();
                    let end: usize = end.trim().parse::<usize>().unwrap() + 1;
                    let turned_away = kind == Server::Refuses
                        || (kind == Server::OnlyOne && ONE.swap(true, Ordering::SeqCst));
                    let (status, piece) = if turned_away {
                        ("429 Too Many Requests", &body[..0])
                    } else if kind == Server::Whole {
                        ("200 OK", &body[..])
                    } else {
                        ("206 Partial Content", &body[start..end])
                    };
                    if kind == Server::OnlyOne && !turned_away {
                        // Long enough for the others to be turned away
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        ONE.store(false, Ordering::SeqCst);
                    }
                    let head = format!(
                        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\
                         Content-Range: bytes {start}-{}/{}\r\n\r\n",
                        piece.len(),
                        end - 1,
                        body.len()
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let half = kind == Server::Stalls || (kind == Server::Drops && nth < 3);
                    let sent = if half { piece.len() / 2 } else { piece.len() };
                    let _ = socket.write_all(&piece[..sent]).await;
                    let _ = socket.flush().await;
                    if kind == Server::Stalls {
                        tokio::time::sleep(Duration::from_secs(3600)).await;
                    }
                });
            }
        });
        format!("http://127.0.0.1:{port}/file.bin").parse().unwrap()
    }

    async fn file(kind: Server) -> Ranged {
        steamroom::tls::ensure_crypto_provider();
        Ranged {
            client: reqwest::Client::new(),
            url: serve(kind).await,
            version: HeaderValue::from_static("\"tag\""),
            size: body().len() as u64,
            connections: 4,
            piece: 10_000,
            wait: Duration::from_millis(5),
        }
    }

    fn channel() -> (Channel<DownloadState>, Arc<AtomicU64>) {
        let reported = Arc::new(AtomicU64::new(0));
        let sum = Arc::clone(&reported);
        let channel = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
            let tauri::ipc::InvokeResponseBody::Json(json) = body else {
                return Ok(());
            };
            let state: serde_json::Value = serde_json::from_str(&json).unwrap();
            let bytes = state.pointer("/data/bytes").or(state.get("bytes"));
            sum.fetch_add(bytes.unwrap().as_u64().unwrap(), Ordering::Relaxed);
            Ok(())
        });
        (channel, reported)
    }

    async fn brings_the_file(kind: Server, name: &str) {
        let dir = scratch(name);
        let path = dir.join("file.bin.part");
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let (channel, reported) = channel();
        let (size, hash) = file(kind)
            .await
            .transfer(&path, None, &channel, &mut cancel)
            .await
            .unwrap();
        let mut hasher = Sha256::new();
        hasher.update(body());
        assert_eq!(size, body().len() as u64);
        assert_eq!(hash, sha256_hex(hasher));
        assert!(std::fs::read(&path).unwrap() == body());
        // Each byte once, a lost connection's too
        assert_eq!(reported.load(Ordering::Relaxed), size);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn the_pieces_make_up_the_file() {
        brings_the_file(Server::Good, "ranges-good").await;
    }

    #[tokio::test]
    async fn a_lost_connection_goes_on_where_it_was() {
        brings_the_file(Server::Drops, "ranges-drops").await;
    }

    #[tokio::test]
    async fn a_host_that_allows_one_connection_gets_one() {
        brings_the_file(Server::OnlyOne, "ranges-one").await;
    }

    #[tokio::test]
    async fn a_host_that_turns_every_connection_away_fails() {
        let dir = scratch("ranges-refuses");
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let result = file(Server::Refuses)
            .await
            .transfer(&dir.join("file.part"), None, &channel().0, &mut cancel)
            .await;
        assert_eq!(result.unwrap_err(), "errors.download.server_busy");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_file_that_changed_meanwhile_fails() {
        let dir = scratch("ranges-whole");
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let result = file(Server::Whole)
            .await
            .transfer(&dir.join("file.part"), None, &channel().0, &mut cancel)
            .await;
        assert_eq!(result.unwrap_err(), HTTP_FAILED);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn cancel_stops_every_connection_and_frees_the_file() {
        let dir = scratch("ranges-cancel");
        let path = dir.join("file.part");
        let (cancel_tx, mut cancel) = watch::channel(false);
        let (channel, _) = channel();
        let file = file(Server::Stalls).await;
        let (result, ()) = tokio::join!(file.transfer(&path, None, &channel, &mut cancel), async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            let _ = cancel_tx.send(true);
        });
        assert_eq!(result.unwrap_err(), CANCELLED);
        // Closed already: Windows refuses to remove an open file
        std::fs::remove_file(&path).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_stopped_download_goes_on_from_what_came() {
        let dir = scratch("ranges-resume");
        let path = dir.join("file.bin.part");
        let record = dir.join("cache").join("file.partial.json");
        let (cancel_tx, mut cancel) = watch::channel(false);
        let (first, came) = channel();
        let stalling = file(Server::Stalls).await;
        let (result, ()) = tokio::join!(
            stalling.transfer(&path, Some(&record), &first, &mut cancel),
            async {
                tokio::time::sleep(Duration::from_millis(300)).await;
                let _ = cancel_tx.send(true);
            }
        );
        assert_eq!(result.unwrap_err(), CANCELLED);
        // Half a piece over each connection
        let came = came.load(Ordering::Relaxed);
        assert_eq!(came, 20_000);
        assert!(record.exists());

        // A server that is busy meanwhile changes nothing
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let refused = file(Server::Refuses)
            .await
            .transfer(&path, Some(&record), &channel().0, &mut cancel)
            .await;
        assert_eq!(refused.unwrap_err(), SERVER_BUSY);

        let events = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&events);
        let second = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let state: serde_json::Value = serde_json::from_str(&json).unwrap();
                let event = state["event"].as_str().unwrap().to_string();
                let bytes = state["data"]["bytes"].as_u64().unwrap();
                seen.lock().unwrap().push((event, bytes));
            }
            Ok(())
        });
        let (size, hash) = file(Server::Good)
            .await
            .transfer(&path, Some(&record), &second, &mut cancel)
            .await
            .unwrap();
        let mut hasher = Sha256::new();
        hasher.update(body());
        assert_eq!(hash, sha256_hex(hasher));
        assert!(std::fs::read(&path).unwrap() == body());
        assert!(!record.exists());
        let events = events.lock().unwrap();
        assert_eq!(events[0], ("fileSkipped".to_string(), came));
        let fetched: u64 = events[1..].iter().map(|(_, bytes)| bytes).sum();
        assert_eq!(fetched, size - came);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn another_version_starts_over() {
        let dir = scratch("ranges-version");
        let path = dir.join("file.bin.part");
        let record = dir.join("file.partial.json");
        let size = body().len() as u64;
        std::fs::write(&path, vec![0; size as usize]).unwrap();
        let mut old = Partial::new(&path, "\"old\"".into(), size, 10_000);
        old.reached[0] = 10_000;
        old.save(&record).unwrap();
        let (_cancel_tx, mut cancel) = watch::channel(false);
        file(Server::Good)
            .await
            .transfer(&path, Some(&record), &channel().0, &mut cancel)
            .await
            .unwrap();
        assert!(std::fs::read(&path).unwrap() == body());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_where_a_piece_starts() {
        assert_eq!(content_range("bytes 5-9/100"), Some((5, 100)));
        assert_eq!(content_range("bytes 5-9/*"), None);
        assert_eq!(content_range("bytes */100"), None);
    }
}
