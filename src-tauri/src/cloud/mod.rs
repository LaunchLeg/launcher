//! A cloud the player runs themself or was invited to: save backups and the
//! launcher's data on a server, for their other computers. Everything that
//! needs the token is here; the page gets only what comes of it.

mod account;
mod client;
mod connect;

use std::path::Path;
use std::time::Duration;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri_plugin_opener::OpenerExt;

use crate::{
    error::CommandError,
    files::saves::{
        remote::{self, Game, Remote},
        Backup, SavesRequest,
    },
};
use account::{with_accounts, Account, ACCOUNTS};
use client::{hex, server_url, Client, TOO_LARGE};
use connect::Attempt;

/// The brand's own cloud (BRAND_CLOUD_URL), the only one it connects to. Empty
/// without one.
const OWN_SERVER: Option<&str> = option_env!("BRAND_CLOUD_URL");

const NOT_CLOUD: &str = "errors.cloud.not_cloud";
const OTHER_VERSION: &str = "errors.cloud.other_version";
/// The server is for a launcher of another brand
const OTHER_LAUNCHER: &str = "errors.cloud.other_launcher";
const NOT_CONNECTED: &str = "errors.cloud.not_connected";
const NEWER_NOT_FETCHED: &str = "errors.cloud.newer_not_fetched";
/// The server no longer knows this launcher: it was disconnected there
const SIGNED_OUT: &str = "errors.cloud.signed_out";
/// Another computer saved its data since: fetch, merge and save again
const DATA_CHANGED: &str = "errors.cloud.data_changed";

/// The version of the server's API this speaks
const API: u64 = 1;

/// A launch waits this long to learn whether there are newer saves, and this
/// long for them
const LOOK_TIME: Duration = Duration::from_secs(8);
const FETCH_TIME: Duration = Duration::from_secs(120);
/// How many backups it brings at most to find one of the Steam account in use
const MAX_FETCHED: usize = 3;

#[derive(Deserialize)]
struct Info {
    service: String,
    api: u64,
    #[serde(default)]
    features: Vec<String>,
    /// That of the links of the only launcher it takes
    #[serde(default)]
    scheme: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    id: String,
    username: String,
    display_name: Option<String>,
    storage: Usage,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    used_bytes: u64,
    quota_bytes: u64,
}

/// The connection, for the page
#[derive(Serialize)]
pub struct Status {
    #[serde(flatten)]
    account: Account,
    /// Only when the server was asked
    storage: Option<Usage>,
}

/// As an account's `url` has it
fn own_server() -> Option<String> {
    OWN_SERVER.filter(|url| !url.is_empty()).map(str::to_string)
}

/// Whether a cloud is connected, without asking it
pub fn is_connected() -> bool {
    ACCOUNTS.account().is_some()
}

async fn signed_in() -> Result<(Account, Client), CommandError> {
    let (account, token) = with_accounts(|accounts| accounts.signed_in())
        .await?
        .ok_or(CommandError::new(NOT_CONNECTED))?;
    let client = Client::new(server_url(&account.url)?, Some(token))?;
    Ok((account, client))
}

async fn info(client: &Client) -> Result<Info, CommandError> {
    let info: Info = client.get("info").await.map_err(|err| {
        // It answered, but not as a cloud does
        if err.key == "errors.cloud.refused" {
            NOT_CLOUD.into()
        } else {
            err
        }
    })?;
    if info.service != "launchleg-cloud" {
        return Err(NOT_CLOUD.into());
    }
    if info.api != API {
        return Err(OTHER_VERSION.into());
    }
    Ok(info)
}

fn open(app: &tauri::AppHandle, url: &Url) -> Result<(), CommandError> {
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|err| {
            eprintln!("[cloud] the browser could not be opened: {err}");
            CommandError::new("errors.cloud.no_browser")
        })
}

/// Opens the page of the server at `url` where the player approves this
/// launcher. `scheme` is that of the links that open it.
#[tauri::command]
pub async fn cloud_connect(
    app: tauri::AppHandle,
    url: String,
    scheme: String,
) -> Result<(), CommandError> {
    let server = server_url(&url)?;
    if own_server().is_some_and(|own| own != server.origin().ascii_serialization()) {
        return Err(OTHER_LAUNCHER.into());
    }
    let Info {
        features,
        scheme: only,
        ..
    } = info(&Client::new(server.clone(), None)?).await?;
    if only.is_some_and(|only| only != scheme) {
        return Err(OTHER_LAUNCHER.into());
    }
    let attempt = Attempt::new(server, features)?;
    let computer = sysinfo::System::host_name()
        .ok()
        .map(|name| name.chars().filter(|c| !c.is_control()).take(80).collect())
        .filter(|name: &String| !name.trim().is_empty())
        .unwrap_or_else(|| "Computer".to_string());
    let page = attempt.page(&computer, &scheme);
    attempt.wait();
    open(&app, &page)
}

/// Trades the code the browser came back with for this launcher's token
#[tauri::command]
pub async fn cloud_finish(code: String, state: Option<String>) -> Result<Status, CommandError> {
    let attempt = connect::take(state.as_deref())?;
    match finish(&attempt, &code).await {
        Ok(status) => Ok(status),
        Err(err) => {
            connect::put_back(attempt);
            Err(err)
        }
    }
}

async fn finish(attempt: &Attempt, code: &str) -> Result<Status, CommandError> {
    #[derive(Deserialize)]
    struct Granted {
        token: String,
        scopes: Vec<String>,
    }
    let granted: Granted = Client::new(attempt.server.clone(), None)?
        .post(
            "connect/token",
            &json!({ "code": code.trim(), "verifier": attempt.verifier }),
        )
        .await
        .map_err(|err| {
            // What isn't shaped like a code is no code either
            if err
                .params
                .get("code")
                .is_some_and(|code| code.starts_with("invalid"))
            {
                "errors.cloud.code_invalid".into()
            } else {
                err
            }
        })?;
    let client = Client::new(attempt.server.clone(), Some(granted.token.clone()))?;
    let profile: Profile = client.get("me").await?;
    // The one before is of no use any more, there either
    if let Ok((_, old)) = signed_in().await {
        let _ = old.delete("device").await;
    }
    let account = Account {
        url: attempt.server.origin().ascii_serialization(),
        id: profile.id,
        username: profile.username,
        display_name: profile.display_name,
        features: attempt.features.clone(),
        scopes: granted.scopes,
    };
    let saved = account.clone();
    if let Err(err) = with_accounts(move |accounts| accounts.connect(saved, &granted.token)).await {
        let _ = client.delete("device").await;
        return Err(err);
    }
    Ok(Status {
        account,
        storage: Some(profile.storage),
    })
}

/// The connection; None without one. With `check` the server is asked, which
/// also brings a new name and what it can do now.
#[tauri::command]
pub async fn cloud_status(check: bool) -> Result<Option<Status>, CommandError> {
    let Some(account) = with_accounts(|accounts| Ok(accounts.account())).await? else {
        return Ok(None);
    };
    if !check {
        return Ok(Some(Status {
            account,
            storage: None,
        }));
    }
    let (account, client) = signed_in().await?;
    let (info, profile) = tokio::try_join!(info(&client), client.get::<Profile>("me"))?;
    let account = Account {
        username: profile.username,
        display_name: profile.display_name,
        features: info.features,
        ..account
    };
    let saved = account.clone();
    with_accounts(move |accounts| accounts.update(saved)).await?;
    Ok(Some(Status {
        account,
        storage: Some(profile.storage),
    }))
}

/// Forgets the cloud, and has it forget this launcher when it can be
/// reached. Resolves with whether it could: otherwise the panel still lists it.
#[tauri::command]
pub async fn cloud_disconnect() -> Result<bool, CommandError> {
    let told = match signed_in().await {
        Ok((_, client)) => match client.delete("device").await {
            Ok(()) => true,
            Err(err) => err.key == SIGNED_OUT,
        },
        Err(err) => err.key == NOT_CONNECTED,
    };
    with_accounts(|accounts| accounts.forget()).await?;
    Ok(told)
}

/// Opens the server's panel, signed in
#[tauri::command]
pub async fn cloud_panel(app: tauri::AppHandle) -> Result<(), CommandError> {
    #[derive(Deserialize)]
    struct Link {
        url: String,
    }
    let (account, client) = signed_in().await?;
    let link: Link = client.post("panel-link", &json!({})).await?;
    // Only a page of the server itself
    let url = Url::parse(&link.url)
        .ok()
        .filter(|url| url.origin().ascii_serialization() == account.url)
        .ok_or(CommandError::new("errors.cloud.other_address"))?;
    open(&app, &url)
}

/// The launcher's data there, and the revision it is
#[derive(Serialize, Deserialize)]
pub struct Document {
    revision: u64,
    data: Option<Value>,
}

#[tauri::command]
pub async fn cloud_data() -> Result<Document, CommandError> {
    signed_in().await?.1.get("data").await
}

/// Saves data made from `revision` (0 when there was none), and resolves with
/// its own. Rejects with `errors.cloud.data_changed` when there is a newer one.
#[tauri::command]
pub async fn cloud_save_data(revision: u64, data: Value) -> Result<u64, CommandError> {
    #[derive(Deserialize)]
    struct Revision {
        revision: u64,
    }
    let saved: Revision = signed_in()
        .await?
        .1
        .put_revision("data", revision, &data)
        .await?;
    Ok(saved.revision)
}

/// What became of sending backups
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    sent: usize,
    /// Left out, as the server takes none that large
    too_large: usize,
}

#[derive(Deserialize)]
struct Announced {
    id: String,
    state: String,
}

/// A backup's id is part of a path and of a file's name
fn checked_id(id: &str) -> Result<&str, CommandError> {
    let plain = !id.is_empty()
        && id.len() <= 64
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-');
    if plain {
        Ok(id)
    } else {
        Err(CommandError::new("errors.cloud.refused").with("code", "bad_answer"))
    }
}

fn hash_file(path: &Path) -> std::io::Result<String> {
    let mut hash = Sha256::new();
    std::io::copy(&mut std::fs::File::open(path)?, &mut hash)?;
    Ok(hex(&hash.finalize()))
}

/// Sends this computer's newest backups of the games that the server lacks.
/// One its owner deleted there is not sent again.
#[tauri::command]
pub async fn cloud_upload_backups(
    app: tauri::AppHandle,
    games: Vec<Game>,
) -> Result<Sent, CommandError> {
    // One at a time: a game may end while the start's are sent
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _turn = TURN.lock().await;
    let (_, client) = signed_in().await?;
    let there: Vec<Remote> = client.get("backups").await?;
    let mut done = Sent::default();
    for backup in remote::outgoing(app, games, there).await? {
        let path = backup.path.clone();
        let hashed = tokio::task::spawn_blocking(move || hash_file(&path)).await;
        // Deleted meanwhile
        let Ok(Ok(sha256)) = hashed else { continue };
        let mut details = serde_json::to_value(&backup)
            .map_err(|_| CommandError::new("errors.cloud_upload_backups.failed"))?;
        details["sha256"] = sha256.into();
        let Announced { id, state } = match client.post("backups", &details).await {
            Err(err) if err.key == TOO_LARGE => {
                done.too_large += 1;
                continue;
            }
            answer => answer?,
        };
        if state != "pending" {
            continue;
        }
        client
            .upload(
                &format!("backups/{}/content", checked_id(&id)?),
                &backup.path,
                backup.size,
            )
            .await?;
        done.sent += 1;
    }
    Ok(done)
}

async fn backups_of(client: &Client, app_id: &str) -> Result<Vec<Remote>, CommandError> {
    let query: String = reqwest::Url::parse_with_params("x:/", [("app", app_id)])
        .ok()
        .and_then(|url| url.query().map(str::to_string))
        .unwrap_or_default();
    client.get(&format!("backups?{query}")).await
}

/// Brings a backup among those here
async fn fetch(
    app: tauri::AppHandle,
    client: &Client,
    backup: Remote,
) -> Result<Backup, CommandError> {
    let id = checked_id(&backup.id)?.to_string();
    let temp = remote::arriving(app.clone(), backup.app_id.clone(), id.clone()).await?;
    let path = format!("backups/{id}/content");
    let result = match client
        .download(&path, &temp, backup.size, &backup.sha256)
        .await
    {
        Ok(()) => remote::receive(app, backup, temp.clone()).await,
        Err(err) => Err(err),
    };
    if result.is_err() {
        remote::discard(&temp);
    }
    result
}

/// Before a launch: brings another computer's newer saves here, for
/// `newer_save_backup` to find. A server that can't be reached has none, and
/// doesn't hold the game up; saves it has but can't give are an error.
#[tauri::command]
pub async fn cloud_fetch_newer(
    app: tauri::AppHandle,
    request: SavesRequest,
) -> Result<(), CommandError> {
    for _ in 0..MAX_FETCHED {
        if !fetch_newer(&app, &request).await? {
            break;
        }
    }
    Ok(())
}

/// Whether to look again: what came was of another Steam account, which the
/// cloud doesn't tell
async fn fetch_newer(app: &tauri::AppHandle, request: &SavesRequest) -> Result<bool, CommandError> {
    let look = async {
        let (_, client) = signed_in().await?;
        let there = backups_of(&client, request.app_id()).await?;
        let newer = remote::newer(app.clone(), request.clone(), there).await?;
        Ok::<_, CommandError>(newer.map(|backup| (client, backup)))
    };
    let (client, backup) = match tokio::time::timeout(LOOK_TIME, look).await {
        Ok(Ok(Some(found))) => found,
        Ok(Ok(None)) => return Ok(false),
        Ok(Err(err)) => {
            eprintln!("[cloud] looking for newer saves failed: {}", err.key);
            return Ok(false);
        }
        Err(_) => {
            eprintln!("[cloud] looking for newer saves took too long");
            return Ok(false);
        }
    };
    match tokio::time::timeout(FETCH_TIME, fetch(app.clone(), &client, backup)).await {
        Ok(Ok(backup)) => Ok(backup.other_account),
        _ => Err(NEWER_NOT_FETCHED.into()),
    }
}

/// A backup only the cloud has, for the page
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBackup {
    id: String,
    instance_id: String,
    reason: String,
    created: u64,
    size: u64,
    files: usize,
    name: String,
    computer: String,
}

#[tauri::command]
pub async fn cloud_backups(
    app: tauri::AppHandle,
    app_id: String,
) -> Result<Vec<CloudBackup>, CommandError> {
    let (_, client) = signed_in().await?;
    let there = backups_of(&client, &app_id).await?;
    Ok(remote::missing(app, app_id, there)
        .await?
        .into_iter()
        .map(|backup| CloudBackup {
            id: backup.id,
            instance_id: backup.instance_id,
            reason: backup.reason,
            created: backup.made_at,
            size: backup.size,
            files: backup.files,
            name: backup.name,
            computer: backup.computer_name,
        })
        .collect())
}

/// Brings one of them here, to restore it
#[tauri::command]
pub async fn cloud_fetch_backup(
    app: tauri::AppHandle,
    app_id: String,
    id: String,
) -> Result<String, CommandError> {
    let (_, client) = signed_in().await?;
    let backup = backups_of(&client, &app_id)
        .await?
        .into_iter()
        .find(|backup| backup.id == id && backup.app_id == app_id)
        .ok_or(CommandError::new("errors.cloud.backup_gone"))?;
    Ok(fetch(app, &client, backup).await?.file)
}
