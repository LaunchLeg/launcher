use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use steamroom::auth::GuardType;
use steamroom::client::{LoggedIn, SteamClient};
use steamroom::enums::EResultError;
use steamroom_client::{
    login::{CredentialsLoginFlow, LoginBuilder, LoginError},
    steam_creds::{extract_token, list_users, steam_dir, LocalUser},
};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

use crate::providers::steam::depot::forget_account;
use crate::providers::steam::store::{with_sessions, Place};
use crate::system::reports;

fn safe_send(channel: &tauri::ipc::Channel<LoginState>, state: LoginState) {
    if let Err(err) = channel.send(state) {
        eprintln!("[auth] channel send failed (frontend likely reloaded): {err}");
    }
}

fn map_login_error(err: &LoginError) -> String {
    match err {
        LoginError::InvalidGuardCode => "errors.auth.invalid_guard_code".to_string(),
        LoginError::NoSupportedConfirmation => "errors.auth.no_supported_confirmation".to_string(),
        _ => {
            let msg = err.to_string().to_lowercase();
            if msg.contains("credential") || msg.contains("password") || msg.contains("account") {
                "errors.auth.invalid_credentials".to_string()
            } else if msg.contains("rate") || msg.contains("limit") || msg.contains("too many") {
                "errors.auth.too_many_requests".to_string()
            } else {
                "errors.auth.login_failed".to_string()
            }
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountData {
    username: String,
    password: String,
}

#[derive(Clone, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "event",
    content = "data"
)]
pub enum LoginState {
    NeedsCode { allowed_kinds: Vec<i32> },
    GuardScan { challenge_url: String },
    Approved { account_name: String },
    Expired,
    Error { error: String },
}

#[derive(Clone, Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "event",
    content = "data"
)]
// The variant names are what the frontend sends
#[allow(clippy::enum_variant_names)]
pub enum GuardCode {
    EmailCode { code: String },
    SteamGuardCode { code: String },
    SteamGuardConfirm,
}

#[derive(Default)]
pub struct LoginCode(pub Mutex<Option<UnboundedSender<GuardCode>>>);

pub const SESSION_EXPIRED: &str = "errors.auth.session_expired";
pub const CONNECT_FAILED: &str = "errors.steam.connect_failed";
pub const GAME_NOT_OWNED: &str = "errors.auth.game_not_owned";
pub const PUBLIC_DENIED: &str = "errors.steam.public_denied";

/// A Steam client for downloading: logged in with the account's saved
/// session, or anonymously without an account (for what a registry marks
/// anonymous). Only Steam turning the session down reads as expired; not
/// reaching Steam is a connection error, so being offline never signs
/// anyone out.
pub async fn steam_client(account_name: Option<&str>) -> Result<SteamClient<LoggedIn>, String> {
    let Some(account_name) = account_name else {
        return LoginBuilder::new()
            .anonymous()
            .login()
            .await
            .map_err(|_| CONNECT_FAILED.to_string());
    };
    reports::hide(account_name);
    let account = account_name.to_string();
    let token = with_sessions(move |sessions| sessions.get(&account))
        .await?
        .ok_or(SESSION_EXPIRED)?;
    LoginBuilder::new()
        .with_refresh_token(account_name, token)
        .login()
        .await
        .map_err(|err| token_login_error(&err).to_string())
}

/// What a failed login with a saved session means for the user. Only Steam
/// refusing the session itself is expired (the frontend then signs out and
/// asks again); maintenance, timeouts and rate limits keep the account.
fn token_login_error(err: &LoginError) -> &'static str {
    match err {
        LoginError::InvalidPassword => SESSION_EXPIRED,
        LoginError::LogonFailed(result) => match result {
            EResultError::InvalidPassword
            | EResultError::AccessDenied
            | EResultError::Revoked
            | EResultError::Expired
            | EResultError::AccountNotFound
            | EResultError::NotLoggedOn => SESSION_EXPIRED,
            // Signing in again would not help
            EResultError::Banned => "errors.auth.login_failed",
            _ => CONNECT_FAILED,
        },
        _ => CONNECT_FAILED,
    }
}

/// The error for a depot the client may not access: the account does not
/// own the game, or the depot is not open to anonymous access after all
pub fn access_denied(account_name: Option<&str>) -> String {
    if account_name.is_some() {
        GAME_NOT_OWNED.into()
    } else {
        PUBLIC_DENIED.into()
    }
}

/// Forgets the account's saved session, so it has to sign in again to be
/// used. The Steam desktop app's own session is not touched.
#[tauri::command]
pub async fn sign_out(account: String) -> Result<(), String> {
    forget_account(&account);
    with_sessions(move |sessions| sessions.remove(&account)).await
}

/// Where the launcher keeps an account's session, for the settings
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPlace {
    place: Place,
    /// The file, which only `Place::File` has the session in
    path: String,
}

#[tauri::command]
pub async fn session_place(account: String) -> Result<Option<SessionPlace>, String> {
    with_sessions(move |sessions| {
        Ok(sessions.place(&account)?.map(|place| SessionPlace {
            place,
            path: sessions.path().to_string_lossy().into_owned(),
        }))
    })
    .await
}

/// Saves the session, then tells the frontend: it may use it right away
async fn approve(
    channel: &tauri::ipc::Channel<LoginState>,
    account_name: String,
    refresh_token: String,
) {
    reports::hide(&account_name);
    let account = account_name.clone();
    if let Err(err) = with_sessions(move |sessions| sessions.set(&account, &refresh_token)).await {
        eprintln!("[auth] failed to save the session: {err}");
    }
    safe_send(channel, LoginState::Approved { account_name });
}

#[tauri::command]
pub async fn login_creds(
    account: AccountData,
    channel: tauri::ipc::Channel<LoginState>,
    state: tauri::State<'_, LoginCode>,
) -> Result<(), String> {
    let (tx, mut rx) = unbounded_channel::<GuardCode>();

    // Store the sender so `submit_guard_code` can send codes into this flow.
    {
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(tx);
        }
    }

    reports::hide(&account.username);
    let login_builder = LoginBuilder::new();
    let login_result = login_builder
        .with_credentials(account.username, account.password)
        .begin()
        .await;
    let result = match login_result {
        Ok(flow) => {
            match flow {
                CredentialsLoginFlow::Approved(session) => {
                    let acc_name = session.tokens().account_name.clone().unwrap_or_default();
                    approve(&channel, acc_name, session.tokens().refresh_token.clone()).await;
                    let _ = session.finish().await;
                    Ok(())
                }
                CredentialsLoginFlow::NeedsConfirmation(challenge) => {
                    let allowed_kinds: Vec<i32> = challenge
                        .code_kinds()
                        .iter()
                        .chain(challenge.confirmation_kinds().iter())
                        .map(|g| g.to_proto())
                        .collect();

                    safe_send(&channel, LoginState::NeedsCode { allowed_kinds });

                    let tokens_res = {
                        let poll = challenge.wait_for_tokens();
                        tokio::pin!(poll);

                        loop {
                            tokio::select! {
                                biased;
                                res = &mut poll => {
                                    break res;
                                }
                                msg = rx.recv() => {
                                    match msg {
                                        Some(GuardCode::EmailCode { code }) => {
                                            if let Err(err) = challenge.submit_code(&code, GuardType::EmailCode).await {
                                                if matches!(err, LoginError::InvalidGuardCode) {
                                                    safe_send(
                                                        &channel,
                                                        LoginState::NeedsCode {
                                                            allowed_kinds: challenge
                                                                .code_kinds()
                                                                .iter()
                                                                .chain(challenge.confirmation_kinds().iter())
                                                                .map(|g| g.to_proto())
                                                                .collect(),
                                                        },
                                                    );
                                                } else {
                                                    break Err(err);
                                                }
                                            }
                                        }
                                        Some(GuardCode::SteamGuardCode { code }) => {
                                            if let Err(err) = challenge.submit_code(&code, GuardType::DeviceCode).await {
                                                if matches!(err, LoginError::InvalidGuardCode) {
                                                    safe_send(
                                                        &channel,
                                                        LoginState::NeedsCode {
                                                            allowed_kinds: challenge
                                                                .code_kinds()
                                                                .iter()
                                                                .chain(challenge.confirmation_kinds().iter())
                                                                .map(|g| g.to_proto())
                                                                .collect(),
                                                        },
                                                    );
                                                } else {
                                                    break Err(err);
                                                }
                                            }
                                        }
                                        Some(GuardCode::SteamGuardConfirm) => {
                                            // User confirmed in mobile app, wait_for_tokens poll will yield tokens when approved
                                        }
                                        None => {
                                            break Err(LoginError::NoSupportedConfirmation);
                                        }
                                    }
                                }
                            }
                        }
                    };

                    match tokens_res {
                        Ok(tokens) => {
                            let session = challenge.into_approved(tokens);
                            let account_name =
                                session.tokens().account_name.clone().unwrap_or_default();
                            let refresh_token = session.tokens().refresh_token.clone();
                            approve(&channel, account_name, refresh_token).await;
                            let _ = session.finish().await;
                        }
                        Err(err) => {
                            safe_send(
                                &channel,
                                LoginState::Error {
                                    error: map_login_error(&err),
                                },
                            );
                        }
                    }
                    Ok(())
                }
                _ => Ok(()),
            }
        }
        Err(err) => {
            safe_send(
                &channel,
                LoginState::Error {
                    error: map_login_error(&err),
                },
            );
            Ok(())
        }
    };

    // Clear the sender so no dangling references remain.
    {
        if let Ok(mut guard) = state.0.lock() {
            *guard = None;
        }
    }

    result
}

#[tauri::command]
pub fn submit_guard_code(
    code: GuardCode,
    state: tauri::State<'_, LoginCode>,
) -> Result<(), String> {
    let guard = state
        .0
        .lock()
        .map_err(|_| "errors.auth.send_code_failed".to_string())?;
    match guard.as_ref() {
        Some(tx) => tx
            .send(code)
            .map_err(|_| "errors.auth.send_code_failed".to_string()),
        None => Err("errors.auth.no_login_in_progress".into()),
    }
}

#[tauri::command]
pub async fn login_qr(channel: tauri::ipc::Channel<LoginState>) {
    let login_builder = LoginBuilder::new();
    let login_flow = match login_builder.with_qr().begin().await {
        Ok(flow) => flow,
        Err(err) => {
            safe_send(
                &channel,
                LoginState::Error {
                    error: map_login_error(&err),
                },
            );
            return;
        }
    };
    let _ = channel.send(LoginState::GuardScan {
        challenge_url: login_flow.challenge_url().to_string().clone(),
    });
    let session = match login_flow.wait_for_scan().await {
        Ok(result) => result,
        Err(_) => {
            safe_send(&channel, LoginState::Expired);
            return;
        }
    };
    let acc_name = session.tokens().account_name.clone().unwrap_or_default();
    approve(&channel, acc_name, session.tokens().refresh_token.clone()).await;
    let _ = session.finish().await;
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamAccount {
    steam_id: String,
    account_name: String,
    persona_name: String,
    most_recent: bool,
}

impl From<LocalUser> for SteamAccount {
    fn from(u: LocalUser) -> Self {
        Self {
            steam_id: u.steam_id,
            account_name: u.account_name,
            persona_name: u.persona_name,
            most_recent: u.most_recent,
        }
    }
}

#[tauri::command]
pub fn list_accounts() -> Vec<SteamAccount> {
    let Some(path) = steam_dir() else {
        return [].to_vec();
    };
    let users = list_users(&path);
    for user in &users {
        reports::hide(&user.account_name);
    }
    users.into_iter().map(SteamAccount::from).collect()
}

#[tauri::command]
pub async fn login_auto(account: String, channel: tauri::ipc::Channel<LoginState>) {
    let token = extract_token(account.as_str());
    let Some(auth_token) = token else {
        safe_send(
            &channel,
            LoginState::Error {
                error: "errors.auth.extract_token_failed".into(),
            },
        );
        return;
    };
    let login_builder = LoginBuilder::new();
    let login_action = login_builder
        .with_refresh_token(
            auth_token.account_name.clone(),
            auth_token.refresh_token.clone(),
        )
        .login();
    match login_action.await {
        Ok(_) => {
            approve(
                &channel,
                auth_token.account_name.clone(),
                auth_token.refresh_token.clone(),
            )
            .await;
        }
        Err(err) => {
            safe_send(
                &channel,
                LoginState::Error {
                    error: map_login_error(&err),
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_refused_session_reads_as_expired() {
        let refused = |result| token_login_error(&LoginError::LogonFailed(result));
        assert_eq!(refused(EResultError::Expired), SESSION_EXPIRED);
        assert_eq!(refused(EResultError::AccessDenied), SESSION_EXPIRED);
        assert_eq!(refused(EResultError::ServiceUnavailable), CONNECT_FAILED);
        assert_eq!(refused(EResultError::RateLimitExceeded), CONNECT_FAILED);
        assert_eq!(refused(EResultError::Timeout), CONNECT_FAILED);
        assert_eq!(token_login_error(&LoginError::NoCmServers), CONNECT_FAILED);
    }
}
