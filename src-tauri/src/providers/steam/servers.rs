//! Which Steam CDN servers a depot downloads from.
//!
//! steamroom's own list keeps only each server's address. Steam also says
//! what kind of server it is, which apps it may serve, whether it is only for
//! Steam China, and how loaded it is. Like DepotDownloader, the launcher
//! keeps the content servers ("CDN", and "SteamCache" ones at ISPs) that may
//! serve the app, least loaded first. The chunk fetcher prefers the first
//! few of them (see `fetcher`).

use prost::Message;
use steamroom::{
    cdn::CdnServer,
    client::{LoggedIn, SteamClient},
    depot::CellId,
    generated::{
        CContentServerDirectoryGetServersForSteamPipeRequest,
        CContentServerDirectoryGetServersForSteamPipeResponse, CContentServerDirectoryServerInfo,
    },
};

/// How many servers to ask Steam for. More than are used: some are filtered
/// out.
const ASKED: u32 = 30;

/// A server Steam listed, with what the launcher picks by
#[derive(Debug)]
struct Listed {
    server: CdnServer,
    load: f32,
}

/// The server a listing describes, the way steamroom reads one: HTTPS when
/// the server supports it, the port from the host when it has one
fn cdn_server(info: &CContentServerDirectoryServerInfo) -> Option<CdnServer> {
    let host = info.host.as_deref().filter(|host| !host.is_empty())?;
    let https = matches!(
        info.https_support.as_deref(),
        Some("mandatory" | "optional")
    );
    let default_port = if https { 443 } else { 80 };
    let (host, port) = match host.rsplit_once(':') {
        Some((name, port)) => (name, port.parse().unwrap_or(default_port)),
        None => (host, default_port),
    };
    // CdnServer can't be built field by field outside steamroom
    // (#[non_exhaustive]); its serde form can
    serde_json::from_value(serde_json::json!({
        "host": host,
        "port": port,
        "https": https,
        "vhost": info.vhost.clone().unwrap_or_default(),
    }))
    .ok()
}

/// The content servers of a listing that may serve `app_id`, least loaded
/// first. Proxies, Steam China's servers and other kinds are left out.
fn rank(infos: &[CContentServerDirectoryServerInfo], app_id: u32) -> Vec<CdnServer> {
    let mut listed: Vec<Listed> = infos
        .iter()
        .filter(|info| matches!(info.r#type.as_deref(), Some("CDN" | "SteamCache")))
        .filter(|info| info.allowed_app_ids.is_empty() || info.allowed_app_ids.contains(&app_id))
        .filter(|info| !info.steam_china_only.unwrap_or(false))
        .filter(|info| !info.use_as_proxy.unwrap_or(false))
        .filter_map(|info| {
            Some(Listed {
                server: cdn_server(info)?,
                load: info.weighted_load.unwrap_or(f32::MAX),
            })
        })
        .collect();
    // Stable: equally loaded servers keep Steam's order
    listed.sort_by(|a, b| a.load.total_cmp(&b.load));
    listed.into_iter().map(|listed| listed.server).collect()
}

/// The servers to download `app_id`'s depots from, best first. When Steam
/// lists none that fit, the whole list as steamroom reads it, as before.
pub async fn cdn_servers(
    client: &SteamClient<LoggedIn>,
    app_id: u32,
) -> Result<Vec<CdnServer>, String> {
    const FAILED: &str = "errors.cdn.get_servers_failed";
    let request = CContentServerDirectoryGetServersForSteamPipeRequest {
        cell_id: Some(0),
        max_servers: Some(ASKED),
        ..Default::default()
    };
    let response = client
        .call_service_method(
            "ContentServerDirectory.GetServersForSteamPipe#1",
            &request.encode_to_vec(),
        )
        .await
        .map_err(|_| FAILED.to_string())?;
    let listing: CContentServerDirectoryGetServersForSteamPipeResponse =
        response.decode().map_err(|_| FAILED.to_string())?;
    let ranked = rank(&listing.servers, app_id);
    let servers = if ranked.is_empty() {
        client
            .get_cdn_servers(CellId(0), Some(ASKED))
            .await
            .map_err(|_| FAILED.to_string())?
    } else {
        ranked
    };
    if servers.is_empty() {
        return Err("errors.cdn.no_servers_available".into());
    }
    Ok(servers)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(kind: &str, host: &str, load: f32) -> CContentServerDirectoryServerInfo {
        CContentServerDirectoryServerInfo {
            r#type: Some(kind.into()),
            host: Some(host.into()),
            vhost: Some(host.into()),
            weighted_load: Some(load),
            https_support: Some("optional".into()),
            ..Default::default()
        }
    }

    fn hosts(servers: &[CdnServer]) -> Vec<&str> {
        servers.iter().map(|server| server.host.as_str()).collect()
    }

    #[test]
    fn keeps_content_servers_for_the_app_least_loaded_first() {
        let mut other_app = info("CDN", "other-app", 1.0);
        other_app.allowed_app_ids = vec![730];
        let mut this_app = info("SteamCache", "this-app", 50.0);
        this_app.allowed_app_ids = vec![700330, 730];
        let mut china = info("CDN", "china", 1.0);
        china.steam_china_only = Some(true);
        let mut proxy = info("CDN", "proxy", 1.0);
        proxy.use_as_proxy = Some(true);
        let mut no_load = info("CDN", "no-load", 0.0);
        no_load.weighted_load = None;
        let infos = vec![
            info("CDN", "busy", 90.0),
            info("CS", "content-server", 1.0),
            other_app,
            this_app,
            china,
            proxy,
            no_load,
            info("CDN", "idle", 10.0),
            info("CDN", "idle-too", 10.0),
        ];

        let ranked = rank(&infos, 700330);
        assert_eq!(
            hosts(&ranked),
            ["idle", "idle-too", "this-app", "busy", "no-load"]
        );
    }

    #[tokio::test]
    #[ignore = "talks to Steam"]
    async fn steam_lists_content_servers_for_an_app() {
        let client = crate::providers::steam::session::steam_client(None)
            .await
            .unwrap();
        let request = CContentServerDirectoryGetServersForSteamPipeRequest {
            cell_id: Some(0),
            max_servers: Some(ASKED),
            ..Default::default()
        };
        let response = client
            .call_service_method(
                "ContentServerDirectory.GetServersForSteamPipe#1",
                &request.encode_to_vec(),
            )
            .await
            .unwrap();
        let listing: CContentServerDirectoryGetServersForSteamPipeResponse =
            response.decode().unwrap();
        for info in &listing.servers {
            println!(
                "{:?} {:?} load {:?} apps {:?}",
                info.r#type, info.host, info.weighted_load, info.allowed_app_ids
            );
        }
        // Without the fallback: the listing itself has servers that fit
        let ranked = rank(&listing.servers, 730);
        assert!(!ranked.is_empty());
    }

    #[test]
    fn reads_the_address_like_steamroom() {
        let mut plain = info("CDN", "cache1.example:8080", 1.0);
        plain.https_support = Some("unavailable".into());
        let secure = info("CDN", "cache2.example", 2.0);

        let ranked = rank(&[plain, secure], 1);
        assert_eq!(
            (ranked[0].host.as_str(), ranked[0].port, ranked[0].https),
            ("cache1.example", 8080, false)
        );
        assert_eq!(
            (ranked[1].host.as_str(), ranked[1].port, ranked[1].https),
            ("cache2.example", 443, true)
        );
        assert_eq!(ranked[1].vhost, "cache2.example");
    }
}
