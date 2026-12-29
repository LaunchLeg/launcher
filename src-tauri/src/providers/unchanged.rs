//! Tells a plain file downloaded earlier that is still the server's current
//! one, so that it isn't fetched again: a mod downloaded before every launch,
//! say, from a bucket that only now and then has a new build.
//!
//! The file itself is not kept a second time. What is kept, per address, is
//! the ETag the server gave with the file and the file's hash, in
//! `<app cache>/downloads/<hash of the address>.json`. While the file in the
//! instance folder still has that hash, the request asks for it only if its
//! ETag changed (`If-None-Match`), and a server with the same one answers
//! 304 without the file. Some servers and CDNs ignore the question and send
//! the file anyway: its ETag then tells, before any of it is read. A file
//! that changed on disk, as a patch does to it, is fetched in full.
//!
//! Only the ETag is asked about: a date (`If-Modified-Since`) would miss a
//! file put back to an older one.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use reqwest::{
    header::{HeaderMap, CONTENT_LENGTH, ETAG, LAST_MODIFIED},
    StatusCode,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    download::checksum::{file_matches, sha256_hex},
    error::CommandError,
    providers::https::http_client,
    registry::assets::write_whole,
};

/// What is kept about the file an address gave
#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Record {
    etag: String,
    sha256: String,
}

/// A file on disk that is what its address gave before
#[derive(Debug, PartialEq)]
pub(crate) struct Known {
    pub etag: String,
    pub bytes: u64,
}

impl Known {
    /// Whether the server's answer is that the file is still its current one:
    /// it says so, or offers a file with the same ETag
    pub(crate) fn is_current(&self, response: &reqwest::Response) -> bool {
        self.matches(response.status(), response.headers())
    }

    fn matches(&self, status: StatusCode, headers: &HeaderMap) -> bool {
        status == StatusCode::NOT_MODIFIED
            || (status.is_success() && etag(headers).as_ref() == Some(&self.etag))
    }
}

/// The record of the address `url` in `folder`. Named after a hash: an
/// address may hold a token, which has no place in a cache.
pub(crate) fn record_path(folder: &Path, url: &reqwest::Url) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(url.as_str().as_bytes());
    folder.join(format!("{}.json", sha256_hex(hasher)))
}

/// `file` with the ETag it came with, when it is still as `record` says.
/// Reads the whole file to hash it.
pub(crate) fn known(record: &Path, file: &Path) -> Option<Known> {
    let text = std::fs::read_to_string(record).ok()?;
    let Record { etag, sha256 } = serde_json::from_str(&text).ok()?;
    let bytes = file_matches(file, &sha256)?;
    Some(Known { etag, bytes })
}

/// The ETag a response gives its file
pub(crate) fn etag(headers: &HeaderMap) -> Option<String> {
    Some(headers.get(ETAG)?.to_str().ok()?.to_string())
}

/// Writes a record whole, with the folder it is in
pub(crate) fn write_record(path: &Path, record: &impl Serialize) -> std::io::Result<()> {
    let json = serde_json::to_vec(record).map_err(std::io::Error::other)?;
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    write_whole(path, &json)
}

/// Keeps what the address of `record` gave; without an ETag there is nothing
/// to ask about next time. Failing only means that the file is fetched again.
pub(crate) fn remember(record: &Path, etag: Option<String>, sha256: String) {
    let Some(etag) = etag else {
        let _ = std::fs::remove_file(record);
        return;
    };
    if let Err(error) = write_record(record, &Record { etag, sha256 }) {
        eprintln!("Not remembering a download's ETag: {error}");
    }
}

// How long a server has to say which file it has
const ASK_TIMEOUT: Duration = Duration::from_secs(10);

/// What tells the file of a response from another one at the same address:
/// its ETag, or when it changed and its size
fn version(headers: &HeaderMap) -> Option<String> {
    etag(headers).or_else(|| {
        let text = |name| headers.get(name)?.to_str().ok();
        Some(format!(
            "{} {}",
            text(LAST_MODIFIED)?,
            text(CONTENT_LENGTH).unwrap_or_default()
        ))
    })
}

async fn ask_version(client: &reqwest::Client, url: &str) -> Option<String> {
    let url = reqwest::Url::parse(url).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    // Dropped right after the headers arrive, which ends the transfer
    let answer = tokio::time::timeout(ASK_TIMEOUT, client.get(url).send()).await;
    let response = answer.ok()?.ok()?;
    if !response.status().is_success() {
        return None;
    }
    version(response.headers())
}

/// Which file each of `urls` gives now, for telling later whether it is
/// another one; `None` where the server doesn't say. Only the headers are
/// read.
#[tauri::command]
pub async fn file_versions(urls: Vec<String>) -> Result<Vec<Option<String>>, CommandError> {
    let client = http_client()?;
    let mut asked = tokio::task::JoinSet::new();
    let mut versions = vec![None; urls.len()];
    for (index, url) in urls.into_iter().enumerate() {
        let client = client.clone();
        asked.spawn(async move { (index, ask_version(&client, &url).await) });
    }
    while let Some(answer) = asked.join_next().await {
        if let Ok((index, version)) = answer {
            versions[index] = version;
        }
    }
    Ok(versions)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::confine::tests::scratch;

    // SHA-256 of "a"
    const A: &str = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb";

    #[test]
    fn an_answer_tells_whether_the_file_changed() {
        let known = Known {
            etag: "\"1\"".into(),
            bytes: 1,
        };
        let tagged = |tag: &'static str| HeaderMap::from_iter([(ETAG, tag.parse().unwrap())]);
        assert!(known.matches(StatusCode::NOT_MODIFIED, &HeaderMap::new()));
        // Sent in full all the same
        assert!(known.matches(StatusCode::OK, &tagged("\"1\"")));
        assert!(!known.matches(StatusCode::OK, &tagged("\"2\"")));
        assert!(!known.matches(StatusCode::OK, &HeaderMap::new()));
        // An error is never the file
        assert!(!known.matches(StatusCode::NOT_FOUND, &tagged("\"1\"")));
    }

    #[test]
    fn a_file_has_the_version_its_server_gives() {
        let headers = |list: &[(&'static str, &'static str)]| {
            let mut headers = HeaderMap::new();
            for (name, value) in list {
                headers.insert(*name, value.parse().unwrap());
            }
            headers
        };
        let date = ("last-modified", "Mon, 01 Jan 2024 00:00:00 GMT");
        assert_eq!(
            version(&headers(&[("etag", "\"1\""), date])).as_deref(),
            Some("\"1\"")
        );
        let sized = |size| version(&headers(&[date, ("content-length", size)]));
        assert!(sized("5").is_some());
        assert_ne!(sized("5"), sized("6"));
        // A size alone tells nothing
        assert_eq!(version(&headers(&[("content-length", "5")])), None);
    }

    #[tokio::test]
    async fn only_https_addresses_are_asked() {
        let urls = vec!["http://127.0.0.1/a".into(), "nothing".into()];
        assert_eq!(file_versions(urls).await.unwrap(), [None, None]);
    }

    #[test]
    fn a_file_is_known_while_it_is_as_it_came() {
        let dir = scratch("unchanged");
        let url = |url: &str| reqwest::Url::parse(url).unwrap();
        let cache = dir.join("cache");
        let record = record_path(&cache, &url("https://example.com/mod.dll"));
        assert_ne!(
            record,
            record_path(&cache, &url("https://example.com/other.dll"))
        );
        let file = dir.join("mod.dll");
        std::fs::write(&file, b"a").unwrap();
        assert_eq!(known(&record, &file), None);

        remember(&record, Some("\"1\"".into()), A.into());
        let same = Known {
            etag: "\"1\"".into(),
            bytes: 1,
        };
        assert_eq!(known(&record, &file), Some(same));

        // Patched, then gone
        std::fs::write(&file, b"b").unwrap();
        assert_eq!(known(&record, &file), None);
        std::fs::remove_file(&file).unwrap();
        assert_eq!(known(&record, &file), None);

        // The server gives no ETag any more
        std::fs::write(&file, b"a").unwrap();
        remember(&record, None, A.into());
        assert!(!record.exists());
        // A record cut short
        std::fs::write(&record, b"{\"etag\":").unwrap();
        assert_eq!(known(&record, &file), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
