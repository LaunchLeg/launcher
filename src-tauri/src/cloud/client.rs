//! Requests to a cloud server's API (`/api/v1`).

use std::{net::IpAddr, path::Path, sync::OnceLock, time::Duration};

use reqwest::{
    header::{AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, IF_MATCH},
    Method, RequestBuilder, Response, StatusCode, Url,
};
use serde::de::DeserializeOwned;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use super::{DATA_CHANGED, SIGNED_OUT};
use crate::error::CommandError;

const BAD_ADDRESS: &str = "errors.cloud.bad_address";
const INSECURE: &str = "errors.cloud.insecure_address";
const UNREACHABLE: &str = "errors.cloud.unreachable";
const REFUSED: &str = "errors.cloud.refused";
const QUOTA_FULL: &str = "errors.cloud.quota_full";
/// Everyone's saves together fill what the server has for them
const SERVER_FULL: &str = "errors.cloud.server_full";
pub const TOO_LARGE: &str = "errors.cloud.backup_too_large";
const DAMAGED: &str = "errors.cloud.damaged";

/// For an answer that isn't a file
const ANSWER_TIME: Duration = Duration::from_secs(30);
/// An answer longer than this is no answer of ours
const MAX_ANSWER: usize = 16 * 1024 * 1024;

/// The server's address from what the player typed: https, but for a server
/// on this very computer
pub fn server_url(typed: &str) -> Result<Url, CommandError> {
    let typed = typed.trim();
    let bad = || CommandError::new(BAD_ADDRESS);
    let whole = if typed.contains("://") {
        typed.to_string()
    } else {
        format!("https://{typed}")
    };
    let mut url = Url::parse(&whole).map_err(|_| bad())?;
    let host = url.host_str().ok_or_else(bad)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(bad());
    }
    let here = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    match url.scheme() {
        "https" => {}
        "http" if here => {}
        "http" => return Err(INSECURE.into()),
        _ => return Err(bad()),
    }
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

/// Never follows a redirect: the token would go along
fn http() -> Result<reqwest::Client, CommandError> {
    static HTTP: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = HTTP.get() {
        return Ok(client.clone());
    }
    let client = crate::providers::https::client_builder()
        .connect_timeout(Duration::from_secs(10))
        // `server_url` lets no other plain address through
        .https_only(false)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| CommandError::new(UNREACHABLE))?;
    Ok(HTTP.get_or_init(|| client).clone())
}

pub struct Client {
    http: reqwest::Client,
    base: Url,
    token: Option<String>,
}

fn unreachable(err: reqwest::Error) -> CommandError {
    // Without the address, which may be in the log of an error report
    eprintln!("[cloud] the server can't be reached: {}", err.without_url());
    UNREACHABLE.into()
}

async fn read_answer(mut response: Response) -> Result<Vec<u8>, CommandError> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_ANSWER {
            return Err(CommandError::new(REFUSED).with("code", "too_long"));
        }
    }
    Ok(body)
}

/// What a refusal says: `{ "error": code }`
async fn refusal(response: Response) -> CommandError {
    let status = response.status();
    let code = read_answer(response)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice::<Value>(&body).ok())
        .and_then(|body| body["error"].as_str().map(str::to_string))
        .filter(|code| code.len() <= 40 && code.chars().all(|c| c.is_ascii_lowercase() || c == '_'))
        .unwrap_or_else(|| status.as_u16().to_string());
    let key = match (status, code.as_str()) {
        (StatusCode::UNAUTHORIZED, _) => SIGNED_OUT,
        (_, "scope_missing") => "errors.cloud.scope_missing",
        (_, "code_invalid") => "errors.cloud.code_invalid",
        (_, "data_changed") => DATA_CHANGED,
        (_, "quota_full") => QUOTA_FULL,
        (_, "server_full") => SERVER_FULL,
        (_, "backup_too_large") => TOO_LARGE,
        _ => return CommandError::new(REFUSED).with("code", code),
    };
    key.into()
}

impl Client {
    pub fn new(base: Url, token: Option<String>) -> Result<Self, CommandError> {
        Ok(Self {
            http: http()?,
            base,
            token,
        })
    }

    fn request(&self, method: Method, path: &str) -> Result<RequestBuilder, CommandError> {
        let url = self
            .base
            .join(&format!("api/v1/{path}"))
            .map_err(|_| CommandError::new(BAD_ADDRESS))?;
        let request = self.http.request(method, url);
        Ok(match &self.token {
            Some(token) => request.header(AUTHORIZATION, format!("Bearer {token}")),
            None => request,
        })
    }

    async fn send(request: RequestBuilder) -> Result<Response, CommandError> {
        let response = request.send().await.map_err(unreachable)?;
        if response.status().is_success() {
            Ok(response)
        } else {
            Err(refusal(response).await)
        }
    }

    async fn answer<T: DeserializeOwned>(request: RequestBuilder) -> Result<T, CommandError> {
        let body = read_answer(Self::send(request.timeout(ANSWER_TIME)).await?).await?;
        serde_json::from_slice(&body)
            .map_err(|_| CommandError::new(REFUSED).with("code", "bad_answer"))
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, CommandError> {
        Self::answer(self.request(Method::GET, path)?).await
    }

    fn with_json(request: RequestBuilder, body: &Value) -> RequestBuilder {
        request
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_string())
    }

    pub async fn post<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &Value,
    ) -> Result<T, CommandError> {
        Self::answer(Self::with_json(self.request(Method::POST, path)?, body)).await
    }

    /// Replaces the revision it was made from, and no other
    pub async fn put_revision<T: DeserializeOwned>(
        &self,
        path: &str,
        revision: u64,
        body: &Value,
    ) -> Result<T, CommandError> {
        let request = self
            .request(Method::PUT, path)?
            .header(IF_MATCH, format!("\"{revision}\""));
        Self::answer(Self::with_json(request, body)).await
    }

    pub async fn delete(&self, path: &str) -> Result<(), CommandError> {
        let request = self.request(Method::DELETE, path)?.timeout(ANSWER_TIME);
        Self::send(request).await.map(|_| ())
    }

    pub async fn upload(&self, path: &str, file: &Path, size: u64) -> Result<(), CommandError> {
        let file = tokio::fs::File::open(file)
            .await
            .map_err(|_| CommandError::new(DAMAGED))?;
        let request = self
            .request(Method::PUT, path)?
            .header(CONTENT_TYPE, "application/zip")
            .header(CONTENT_LENGTH, size)
            // The server answers once it has it all, however long that takes
            .timeout(Duration::from_secs(60 * 60))
            .body(file);
        Self::send(request).await.map(|_| ())
    }

    /// Writes a file that has to be of that size and hash
    pub async fn download(
        &self,
        path: &str,
        to: &Path,
        size: u64,
        sha256: &str,
    ) -> Result<(), CommandError> {
        let damaged = || CommandError::new(DAMAGED);
        let not_written = |err: std::io::Error| {
            eprintln!("[cloud] a backup could not be written: {err}");
            CommandError::new(DAMAGED)
        };
        let mut response = Self::send(self.request(Method::GET, path)?).await?;
        let mut file = tokio::fs::File::create(to).await.map_err(not_written)?;
        let mut hash = Sha256::new();
        let mut left = size;
        while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
            left = left.checked_sub(chunk.len() as u64).ok_or_else(damaged)?;
            hash.update(&chunk);
            file.write_all(&chunk).await.map_err(not_written)?;
        }
        file.sync_all().await.map_err(not_written)?;
        if left != 0 || hex(&hash.finalize()) != sha256 {
            return Err(damaged());
        }
        Ok(())
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::AsyncReadExt,
        net::{TcpListener, TcpStream},
    };

    use super::*;

    #[test]
    fn takes_https_or_this_computer() {
        let url = |typed| server_url(typed).map(|url| url.to_string());
        assert_eq!(url(" cloud.example "), Ok("https://cloud.example/".into()));
        assert_eq!(
            url("https://cloud.example:8443/devices?a#b"),
            Ok("https://cloud.example:8443/".into())
        );
        assert_eq!(
            url("http://localhost:8080"),
            Ok("http://localhost:8080/".into())
        );
        assert_eq!(url("http://[::1]:1"), Ok("http://[::1]:1/".into()));
        for plain in [
            "http://cloud.example",
            "http://192.168.1.2",
            "http://localhost.example",
        ] {
            assert_eq!(url(plain), Err(INSECURE.into()), "{plain}");
        }
        for bad in [
            "",
            "ftp://cloud.example",
            "https://user:pass@cloud.example",
            "file:///c:/x",
        ] {
            assert_eq!(url(bad), Err(BAD_ADDRESS.into()), "{bad}");
        }
    }

    /// Answers one request, and gives back what was asked
    async fn answering(answer: &'static str) -> (Client, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let asked = tokio::spawn(async move {
            let (mut socket, _): (TcpStream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0; 8192];
            let read = socket.read(&mut buffer).await.unwrap();
            socket.write_all(answer.as_bytes()).await.unwrap();
            socket.shutdown().await.unwrap();
            String::from_utf8_lossy(&buffer[..read]).into_owned()
        });
        let client = Client::new(server_url(&address).unwrap(), Some("secret".into())).unwrap();
        (client, asked)
    }

    #[tokio::test]
    async fn names_refusals_and_follows_no_redirect() {
        let (client, asked) = answering(
            "HTTP/1.1 412 Precondition Failed\r\nContent-Length: 24\r\n\r\n{\"error\":\"data_changed\"}",
        )
        .await;
        let put = client
            .put_revision::<Value>("data", 3, &serde_json::json!({}))
            .await;
        assert_eq!(put, Err(DATA_CHANGED.into()));
        let asked = asked.await.unwrap().to_lowercase();
        assert!(asked.starts_with("put /api/v1/data "));
        assert!(asked.contains("if-match: \"3\""));
        assert!(asked.contains("authorization: bearer secret"));

        let (client, _) = answering(
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/\r\nContent-Length: 0\r\n\r\n",
        )
        .await;
        assert_eq!(
            client.get::<Value>("me").await,
            Err(CommandError::new(REFUSED).with("code", 302))
        );
    }

    #[tokio::test]
    async fn refuses_a_file_that_is_not_the_one_listed() {
        let to = std::env::temp_dir().join(format!("launcher-cloud-{}", std::process::id()));
        let good = hex(&Sha256::digest(b"hello"));
        for (size, hash, fits) in [
            (5, good.as_str(), true),
            (4, good.as_str(), false),
            (6, good.as_str(), false),
            (5, "other", false),
        ] {
            let (client, _) = answering("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello").await;
            let result = client.download("x", &to, size, hash).await;
            assert_eq!(result.is_ok(), fits, "{size} {hash}");
        }
        std::fs::remove_file(to).unwrap();
    }
}
