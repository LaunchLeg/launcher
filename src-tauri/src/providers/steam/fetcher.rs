//! Chunk fetcher for Steam depot downloads that cannot hang.
//!
//! steamroom's own `CdnChunkFetcher` uses an HTTP client without any timeout.
//! A CDN server that accepts a request and then stops sending leaves that
//! chunk, and with it the whole depot, waiting forever: nothing ever fails, so
//! the server is never put in cooldown and the chunk is never retried on
//! another one. This fetcher sends the same requests with timeouts. A timeout
//! is a failed request like any other, so steamroom's retry loop picks the
//! next server from the pool.
//!
//! Servers come from the launcher's own pool (see `pool`), which prefers the
//! fastest. One fetcher serves every job of a download (see `download`), so
//! it also caps how many chunks download at once across all of them.

use std::time::Duration;

use bytes::Bytes;
use steamroom::cdn::CdnServer;
use steamroom::depot::{ChunkId, DepotId};
use steamroom_client::download::{BoxError, ChunkFetcher};
use tokio::sync::Semaphore;

use crate::providers::steam::pool::ServerPool;

/// Time to open a connection to a CDN server.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Time without receiving any data, once a request is sent.
const STALL_TIMEOUT: Duration = Duration::from_secs(30);
/// Time for a whole chunk (at most about 1 MB). Only a backstop for a server
/// that keeps sending a trickle of data: at the Normal Steam speed 16 chunks
/// download at once (see download::settings), so this only fails connections
/// slower than about 30 KB/s in total; about 15 KB/s at Low, 55 KB/s at High.
const CHUNK_TIMEOUT: Duration = Duration::from_secs(600);

pub struct TimeoutChunkFetcher {
    client: reqwest::Client,
    pool: ServerPool,
    cdn_auth_token: Option<String>,
    in_flight: Semaphore,
}

impl TimeoutChunkFetcher {
    /// Downloads at most `in_flight` chunks at once
    pub fn new(
        pool: ServerPool,
        cdn_auth_token: Option<String>,
        in_flight: usize,
    ) -> Result<Self, reqwest::Error> {
        Self::with_timeouts(
            pool,
            cdn_auth_token,
            in_flight,
            CONNECT_TIMEOUT,
            STALL_TIMEOUT,
            CHUNK_TIMEOUT,
        )
    }

    fn with_timeouts(
        pool: ServerPool,
        cdn_auth_token: Option<String>,
        in_flight: usize,
        connect: Duration,
        stall: Duration,
        total: Duration,
    ) -> Result<Self, reqwest::Error> {
        // reqwest is built without its own TLS backend; steamroom installs it
        steamroom::tls::ensure_crypto_provider();
        let client = reqwest::Client::builder()
            .connect_timeout(connect)
            // Resets after every read, so a slow but working download is fine
            .read_timeout(stall)
            .timeout(total)
            .build()?;
        Ok(Self {
            client,
            pool,
            cdn_auth_token,
            in_flight: Semaphore::new(in_flight),
        })
    }

    /// One chunk from one server; the same request steamroom's `CdnClient` sends.
    async fn download(
        &self,
        server: &CdnServer,
        depot_id: DepotId,
        chunk_id: &ChunkId,
    ) -> Result<Bytes, steamroom::Error> {
        let path = format!("/depot/{}/chunk/{}", depot_id.0, chunk_id);
        let url = server.build_url(&path, self.cdn_auth_token.as_deref());
        let response = self.client.get(url).send().await?;
        let status = response.status();
        if status == reqwest::StatusCode::OK {
            return Ok(response.bytes().await?);
        }
        let retry_after = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok());
        // Kept as steamroom's own error, so its retry loop still honours the
        // Retry-After of a rate limit
        Err(steamroom::Error::CdnStatus {
            status,
            retry_after,
        })
    }
}

impl ChunkFetcher for TimeoutChunkFetcher {
    async fn fetch_chunk(&self, depot_id: DepotId, chunk_id: &ChunkId) -> Result<Bytes, BoxError> {
        let _permit = self.in_flight.acquire().await?;
        let (lease, wait) = self.pool.pick();
        // Every server is resting; wait for the first one to be ready
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        match self.download(lease.server(), depot_id, chunk_id).await {
            Ok(data) => {
                lease.succeeded(data.len());
                // The user's speed limit, after the request: its timeouts
                // never count this wait. The slot stays taken meanwhile, so
                // no more chunks start than the limit lets through.
                crate::download::settings::throttle_steam(data.len()).await;
                Ok(data)
            }
            Err(error) => {
                let retry_after = match &error {
                    steamroom::Error::CdnStatus { retry_after, .. } => {
                        retry_after.map(Duration::from_secs)
                    }
                    _ => None,
                };
                // Timeouts land here too: the server rests and the retry
                // goes to another one
                lease.failed(retry_after);
                Err(Box::new(error))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::download::settings::SteamLimits;
    use std::time::Instant;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn server(port: u16) -> CdnServer {
        // CdnServer cannot be built directly outside steamroom
        serde_json::from_value(serde_json::json!({
            "host": "127.0.0.1",
            "port": port,
            "https": false,
            "vhost": "127.0.0.1",
        }))
        .unwrap()
    }

    fn chunk_id() -> ChunkId {
        ChunkId([0u8; 20])
    }

    /// Accepts connections and answers every request with `response`, or
    /// never answers at all when it is `None`.
    async fn spawn_server(response: Option<&'static [u8]>) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    return;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    match response {
                        Some(body) => {
                            let head = format!(
                                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                                body.len()
                            );
                            let _ = socket.write_all(head.as_bytes()).await;
                            let _ = socket.write_all(body).await;
                            let _ = socket.flush().await;
                        }
                        // Hold the connection open without a reply
                        None => tokio::time::sleep(Duration::from_secs(3600)).await,
                    }
                });
            }
        });
        port
    }

    fn fetcher(ports: &[u16], stall: Duration) -> TimeoutChunkFetcher {
        let limits = SteamLimits::NORMAL;
        let pool = ServerPool::new(ports.iter().map(|&p| server(p)).collect(), limits.servers);
        TimeoutChunkFetcher::with_timeouts(
            pool,
            None,
            limits.in_flight,
            Duration::from_secs(2),
            stall,
            Duration::from_secs(10),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn stalled_server_times_out_and_next_try_uses_another_server() {
        let stalled = spawn_server(None).await;
        let healthy = spawn_server(Some(b"chunk-bytes")).await;
        // The stalled server comes first in the rotation
        let fetcher = fetcher(&[stalled, healthy], Duration::from_millis(300));

        let started = Instant::now();
        let first = fetcher.fetch_chunk(DepotId(1), &chunk_id()).await;
        assert!(first.is_err(), "the stalled request must fail");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "it must fail by the stall timeout, took {:?}",
            started.elapsed()
        );

        // The retry goes elsewhere, and the stalled server stays in cooldown
        for _ in 0..3 {
            let data = fetcher.fetch_chunk(DepotId(1), &chunk_id()).await.unwrap();
            assert_eq!(data.as_ref(), b"chunk-bytes");
        }
    }

    #[tokio::test]
    async fn rate_limit_keeps_steamroom_error_with_retry_after() {
        let limited = spawn_raw(
            b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nContent-Length: 0\r\n\r\n",
        )
        .await;
        let fetcher = fetcher(&[limited], Duration::from_secs(2));
        let error = fetcher
            .fetch_chunk(DepotId(1), &chunk_id())
            .await
            .unwrap_err();
        match error.downcast_ref::<steamroom::Error>() {
            Some(steamroom::Error::CdnStatus {
                status,
                retry_after,
            }) => {
                assert_eq!(*status, reqwest::StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(*retry_after, Some(7));
            }
            other => panic!("expected a CDN status error, got {other:?}"),
        }
    }

    /// Answers every request with exactly `raw`.
    async fn spawn_raw(raw: &'static [u8]) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let _ = socket.write_all(raw).await;
                let _ = socket.flush().await;
            }
        });
        port
    }
}
