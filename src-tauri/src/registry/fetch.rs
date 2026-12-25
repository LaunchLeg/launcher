//! Reads a hosted registry's JSON for the page, from an https:// or a plain
//! http:// address. The page's HTTP plugin may reach https only
//! (capabilities/default.json); this lets a registry on a plain http server,
//! like one on the local network, be added without opening plain http to
//! everything else the page fetches.

use std::{io::Read, time::Duration};

use super::MAX_SIZE;
use crate::error::CommandError;
use crate::providers::https::client_builder;

// The server can't be reached, or stopped answering
const FAILED: &str = "errors.fetch_registry.failed";
const ADDRESS: &str = "errors.fetch_registry.address";
const STATUS: &str = "errors.fetch_registry.status";
const TOO_LARGE: &str = "errors.fetch_registry.too_large";
// How long the server may say nothing, and how long it all may take: a large
// registry needs minutes on a slow connection
const STALL: Duration = Duration::from_secs(30);
const TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// `url` when it is an http:// or https:// address with a host
fn registry_url(url: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(url).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some()).then_some(url)
}

/// Whether a redirect to `next` may be followed, after `previous` (the
/// addresses visited so far): one that reached https stays on https
fn may_follow(previous: &[reqwest::Url], next: &reqwest::Url) -> bool {
    match next.scheme() {
        "https" => true,
        "http" => previous.iter().all(|url| url.scheme() == "http"),
        _ => false,
    }
}

/// The launcher's usual client, but one that also reaches plain http
fn client() -> Result<reqwest::Client, String> {
    client_builder()
        .https_only(false)
        .read_timeout(STALL)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if !may_follow(attempt.previous(), attempt.url()) {
                attempt.error("redirect from https to plain http")
            } else if attempt.previous().len() >= 10 {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|_| FAILED.to_string())
}

/// `body`, unpacked when the server sent it packed, up to `max` bytes
fn unpack(body: Vec<u8>, gzip: bool, max: usize) -> Result<Vec<u8>, &'static str> {
    if !gzip {
        return Ok(body);
    }
    let mut unpacked = Vec::new();
    flate2::read::MultiGzDecoder::new(body.as_slice())
        .take(max as u64 + 1)
        .read_to_end(&mut unpacked)
        .map_err(|_| FAILED)?;
    if unpacked.len() > max {
        return Err(TOO_LARGE);
    }
    Ok(unpacked)
}

/// What a registry's address serves
#[derive(Debug, serde::Serialize)]
pub struct FetchedRegistry {
    /// Its text; none when it is still what the page's `etag` stands for
    body: Option<String>,
    /// The server's name for this text, to ask with the next time
    etag: Option<String>,
}

async fn fetch_body(
    url: reqwest::Url,
    etag: Option<&str>,
) -> Result<FetchedRegistry, CommandError> {
    let mut request = client()?
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        // Packed, a registry is about a tenth of its size
        .header(reqwest::header::ACCEPT_ENCODING, "gzip");
    // One that can't be sent as a header is not asked with
    let known = etag.and_then(|etag| reqwest::header::HeaderValue::from_str(etag).ok());
    let asked = known.is_some();
    if let Some(known) = known {
        request = request.header(reqwest::header::IF_NONE_MATCH, known);
    }
    let mut response = request.send().await.map_err(|_| FAILED)?;
    if asked && response.status() == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(FetchedRegistry {
            body: None,
            etag: etag.map(str::to_string),
        });
    }
    if !response.status().is_success() {
        return Err(CommandError::new(STATUS).with("status", response.status().as_u16()));
    }
    let gzip = response
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .is_some_and(|encoding| encoding.as_bytes().eq_ignore_ascii_case(b"gzip"));
    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|etag| etag.to_str().ok())
        .map(str::to_string);
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILED)? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_SIZE {
            return Err(TOO_LARGE.into());
        }
    }
    let body = unpack(body, gzip, MAX_SIZE)?;
    // Text in another encoding is not JSON, which the page says when it reads it
    Ok(FetchedRegistry {
        body: Some(String::from_utf8_lossy(&body).into_owned()),
        etag,
    })
}

/// The text a registry's address serves, parsed and checked by the page.
/// With the `etag` of the copy the page has, only when it changed.
#[tauri::command]
pub async fn fetch_registry(
    url: String,
    etag: Option<String>,
) -> Result<FetchedRegistry, CommandError> {
    let url = registry_url(&url).ok_or(ADDRESS)?;
    tokio::time::timeout(TIMEOUT, fetch_body(url, etag.as_deref()))
        .await
        .map_err(|_| FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_http_and_https_addresses_only() {
        assert!(registry_url("https://example.com/registry.json").is_some());
        assert!(registry_url("http://192.168.1.10:8080/registry.json").is_some());
        assert!(registry_url("file:///C:/registry.json").is_none());
        assert!(registry_url("ftp://example.com/registry.json").is_none());
        assert!(registry_url("/launchleg/registry.json").is_none());
        assert!(registry_url("not a url").is_none());
    }

    #[test]
    fn never_follows_https_down_to_http() {
        let url = |s: &str| reqwest::Url::parse(s).unwrap();
        let http = url("http://example.com/a");
        let https = url("https://example.com/a");
        assert!(may_follow(std::slice::from_ref(&http), &http));
        assert!(may_follow(std::slice::from_ref(&http), &https));
        assert!(may_follow(std::slice::from_ref(&https), &https));
        assert!(!may_follow(std::slice::from_ref(&https), &http));
        assert!(!may_follow(&[http.clone(), https], &http));
        assert!(!may_follow(&[http], &url("ftp://example.com/a")));
    }

    fn packed(text: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut writer = flate2::write::GzEncoder::new(Vec::new(), Default::default());
        writer.write_all(text).unwrap();
        writer.finish().unwrap()
    }

    #[test]
    fn unpacks_up_to_the_limit() {
        let text = vec![b' '; 1000];
        assert_eq!(unpack(packed(&text), true, 1000), Ok(text.clone()));
        assert_eq!(unpack(packed(&text), true, 999), Err(TOO_LARGE));
        assert_eq!(unpack(text.clone(), true, 1000), Err(FAILED));
        assert_eq!(unpack(text.clone(), false, 1000), Ok(text));
        let mut cut = packed(b"{}");
        cut.truncate(cut.len() - 4);
        assert_eq!(unpack(cut, true, 1000), Err(FAILED));
    }

    /// What `fetch_body` makes of a server's answer: its status, headers and body
    async fn answer(
        status: &str,
        headers: &str,
        body: &[u8],
        etag: Option<&str>,
    ) -> (String, Result<FetchedRegistry, CommandError>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/registry.json", listener.local_addr().unwrap());
        let mut response = format!(
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n",
            body.len()
        )
        .into_bytes();
        response.extend_from_slice(body);
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0; 4096];
            let read = socket.read(&mut request).await.unwrap();
            socket.write_all(&response).await.unwrap();
            String::from_utf8_lossy(&request[..read]).to_lowercase()
        });
        let text = fetch_body(registry_url(&url).unwrap(), etag).await;
        (server.await.unwrap(), text)
    }

    #[tokio::test]
    async fn reads_a_registry_packed_or_not() {
        let gzip = "Content-Encoding: gzip\r\nETag: W/\"1\"\r\n";
        let (request, read) = answer("200 OK", gzip, &packed(b"{\"id\":\"a\"}"), None).await;
        assert!(request.contains("accept-encoding: gzip"));
        assert!(!request.contains("if-none-match"));
        let read = read.ok().unwrap();
        assert_eq!(read.body.as_deref(), Some("{\"id\":\"a\"}"));
        assert_eq!(read.etag.as_deref(), Some("W/\"1\""));
        let (_, read) = answer("200 OK", "", b"{\"id\":\"b\"}", None).await;
        let read = read.ok().unwrap();
        assert_eq!(read.body.as_deref(), Some("{\"id\":\"b\"}"));
        assert_eq!(read.etag, None);
    }

    #[tokio::test]
    async fn reads_only_a_changed_registry_again() {
        let (request, read) = answer("304 Not Modified", "", b"", Some("W/\"1\"")).await;
        assert!(request.contains("if-none-match: w/\"1\""));
        let read = read.ok().unwrap();
        assert_eq!(read.body, None);
        assert_eq!(read.etag.as_deref(), Some("W/\"1\""));
        let (_, read) = answer("200 OK", "ETag: \"2\"\r\n", b"{}", Some("\"1\"")).await;
        let read = read.ok().unwrap();
        assert_eq!(read.body.as_deref(), Some("{}"));
        assert_eq!(read.etag.as_deref(), Some("\"2\""));
        // Not asked for: there is no copy it could stand for
        let (_, read) = answer("304 Not Modified", "", b"", None).await;
        assert!(read.is_err());
    }

    #[tokio::test]
    #[ignore = "network; REGISTRY_URL names the registry"]
    async fn reads_a_hosted_registry() {
        let url = std::env::var("REGISTRY_URL").unwrap();
        let start = std::time::Instant::now();
        let read = fetch_body(registry_url(&url).unwrap(), None)
            .await
            .ok()
            .unwrap();
        let text = read.body.unwrap();
        println!("{} bytes in {:?}", text.len(), start.elapsed());
        serde_json::from_str::<serde::de::IgnoredAny>(&text).unwrap();
    }
}
