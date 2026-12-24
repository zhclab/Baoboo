// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
mod auth;
mod confirm;
mod files;
mod home;
#[cfg(unix)]
mod instance;
mod links;
mod keychain;
mod r#move;
mod owner_key;
mod secret_file;
mod smoke;
mod startup;
mod supervisor;
mod door_rule;
mod test_door;
mod update;
mod vm_paths;
mod viewer;

use auth::{AuthError, AuthState};
use home::HostContext;
use keychain::{CachedSecrets, KeychainError, OsKeychain, SecretStore};
use serde_json::{json, Value};
use smoke::Smoke;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use supervisor::{BackoffPolicy, CmdError, SidecarSpec, SidecarState, Supervisor};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as _;

const DEFAULT_API_URL: &str = "https://api.heybaoboo.com";
const SUPPORT_EMAIL: &str = "info@heybaoboo.com";

fn api_origin(host: &HostContext) -> String {
    if let Some(v) = host.api_url_override() {
        return v.trim_end_matches('/').to_string();
    }
    option_env!("BAOBOO_API_URL")
        .unwrap_or(DEFAULT_API_URL)
        .trim_end_matches('/')
        .to_string()
}

struct AppState {
    host: Arc<HostContext>,
    pairing: confirm::PairGate,
    supervisor: Arc<Supervisor>,
    auth: AuthState,
    secrets: Arc<dyn SecretStore>,
    owner_key: Arc<dyn SecretStore>,
    previews: files::PreviewCache,
    http: reqwest::Client,
    download_http: files::DownloadClient,
    api_origin: String,
    smoke: Option<Arc<Smoke>>,
    viewer: viewer::ViewerCache,
}

struct TrayParts {
    icon: TrayIcon,
    status: MenuItem<tauri::Wry>,
    pause: MenuItem<tauri::Wry>,
    retry: MenuItem<tauri::Wry>,
    login: CheckMenuItem<tauri::Wry>,
    update: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
    quit_offline: MenuItem<tauri::Wry>,
}

struct AppMenuQuit(MenuItem<tauri::Wry>);

async fn call(
    state: &AppState,
    cmd: &'static str,
    args: Value,
    secs: u64,
) -> Result<Value, CmdError> {
    let sup = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || sup.request(cmd, args, Duration::from_secs(secs)))
        .await
        .map_err(|e| internal_err(&e))?
}

async fn page_viewer(state: &AppState) -> Result<viewer::Viewer, CmdError> {
    let (gen, v) = state.viewer.get();
    if v != viewer::Viewer::Unknown {
        return Ok(v);
    }
    if keychain_call(state, |s| s.get()).await?.is_none() {
        return Ok(state.viewer.learned(gen, viewer::Viewer::Left(None)));
    }
    match signed_in_account(state).await {
        Ok(a) => Ok(state.viewer.learned(gen, viewer::Viewer::SignedIn(a.id.to_lowercase()))),
        Err(e) if e.code == "not_signed_in" => Ok(viewer::Viewer::Left(None)),
        Err(e) => Err(e),
    }
}

#[tauri::command]
async fn daemon_status(state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(false);
    call(&state, "status", args, 5).await
}

#[tauri::command]
async fn daemon_replace_older(state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(true);
    call(&state, "replace_older", args, 150).await
}

#[tauri::command]
async fn daemon_stop_others(state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(false);
    call(&state, "stop_others", args, 10).await
}

#[tauri::command]
async fn daemon_remove_ended(state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(false);
    call(&state, "remove_ended", args, 120).await
}

#[tauri::command]
async fn daemon_ack_update(state: State<'_, AppState>) -> Result<Value, CmdError> {
    call(&state, "ack_update", Value::Null, 10).await
}

#[tauri::command]
async fn daemon_list_agents(state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(false);
    call(&state, "list_agents", args, 5).await
}

async fn confirm_natively(
    app: &AppHandle,
    title: &'static str,
    message: String,
    buttons: &'static [&'static str],
    ok: &'static str,
) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
    let b = match buttons {
        [a, c] => MessageDialogButtons::OkCancelCustom(a.to_string(), c.to_string()),
        [a, n, c] => MessageDialogButtons::YesNoCancelCustom(a.to_string(), n.to_string(), c.to_string()),
        _ => return false,
    };
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let r = a
            .dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .buttons(b)
            .blocking_show_with_result();
        match r {
            MessageDialogResult::Custom(label) => confirm::pressed_ok(Some(&label), ok),
            _ => confirm::pressed_ok(None, ok),
        }
    })
    .await
    .unwrap_or(false)
}

async fn signed_in_account(state: &AppState) -> Result<confirm::Account, CmdError> {
    let token = keychain_call(state, |s| s.get())
        .await?
        .ok_or_else(sign_in_required)?;
    let r = state
        .http
        .get(format!("{}/v1/me", state.api_origin))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| {
            CmdError::new(
                "offline",
                "Couldn't reach Baoboo. Check your internet connection, then try again.",
            )
        })?;
    if let Some(error) = signed_in_response_error(r.status()) {
        return Err(error);
    }
    let v: Value = r
        .json()
        .await
        .map_err(|_| CmdError::new("bad_response", MSG_SIGN_IN_AGAIN_LATER))?;
    confirm::account_from_me(&v)
        .ok_or_else(|| CmdError::new("bad_response", MSG_SIGN_IN_AGAIN_LATER))
}

fn sign_in_required() -> CmdError {
    CmdError::new("not_signed_in", "Sign in to the Baoboo app first.")
}

fn signed_in_response_error(status: reqwest::StatusCode) -> Option<CmdError> {
    if status.is_success() {
        None
    } else if status == reqwest::StatusCode::UNAUTHORIZED {
        Some(sign_in_required())
    } else {
        Some(CmdError::new(
            "bad_response",
            "Baoboo couldn't check your sign-in. Try again in a moment.",
        ))
    }
}

const INVALID_PAIRING_LINK: &str =
    "That connect link didn't work. Open My AIs and choose Add your AI to try again.";

#[tauri::command]
async fn daemon_start_pairing(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
    name: Option<String>,
) -> Result<Value, CmdError> {
    let token = token.trim().to_string();
    if token.is_empty() || token.len() > 512 {
        return Err(CmdError::new("invalid_args", INVALID_PAIRING_LINK));
    }
    let mut args = json!({ "token": token });
    if let Some(n) = name {
        let n = n.trim().to_string();
        if n.is_empty() || n.chars().count() > 64 {
            return Err(CmdError::new(
                "invalid_args",
                "Choose a name for this computer that is 1 to 64 characters long.",
            ));
        }
        args["name"] = json!(n);
    }
    let Some(gate) = state.pairing.begin() else {
        return Err(CmdError::new("busy", "Another AI is already being added. Finish that one first, or close its window and try again."));
    };
    let r = async {
        let account = signed_in_account(&state).await?;
        let ok = confirm_natively(
            &app,
            confirm::PAIR_TITLE,
            confirm::pairing_question(&account),
            &confirm::PAIR_BUTTONS,
            confirm::PAIR_OK,
        )
        .await;
        if !ok {
            return Err(CmdError::new("declined", "Nothing was added."));
        }
        if !state.pairing.still(gate) {
            return Err(CmdError::new(
                "cancelled",
                "Your sign-in changed, so Baoboo stopped connecting this computer. Nothing was added. Sign in and choose Connect this computer again.",
            ));
        }
        args["expect_owner"] = json!(account.id);
        call(&state, "pair", args, 6 * 60).await
    }
    .await;
    state.pairing.end(gate);
    r
}

async fn cancel_pairing(state: &AppState) {
    if state.pairing.cancel() {
        log::info!("the signed-in account changed: the pending connection is cancelled");
        let _ = call(state, "pair_cancel", Value::Null, 5).await;
    }
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

#[tauri::command]
async fn daemon_connect_tools(
    state: State<'_, AppState>,
    agent_id: Option<String>,
) -> Result<Value, CmdError> {
    let mut args = page_viewer(&state).await?.args(true);
    match agent_id {
        Some(id) if is_uuid(&id) => args["agent_id"] = json!(id),
        Some(_) => return Err(CmdError::new("invalid_args", MSG_TRY_AGAIN)),
        None => {}
    };
    call(&state, "connect_tools", args, 20).await
}

#[tauri::command]
async fn daemon_disconnect_tools(state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(true);
    call(&state, "disconnect_tools", args, 20).await
}

#[tauri::command]
async fn daemon_pause(app: AppHandle, state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(false);
    pause_with(&app, &state, args).await
}

async fn pause_with(app: &AppHandle, state: &AppState, args: Value) -> Result<Value, CmdError> {
    let tray = args.is_null();
    let r = call(state, "pause", args, 10).await?;
    if tray {
        refresh_tray(app, Some(&r));
    }
    Ok(r)
}

#[tauri::command]
async fn daemon_resume(app: AppHandle, state: State<'_, AppState>) -> Result<Value, CmdError> {
    let args = page_viewer(&state).await?.args(true);
    let now = call(&state, "status", args.clone(), 5).await?;
    resume_with_confirmation(&app, &state, now, args).await
}

async fn resume_with_confirmation(
    app: &AppHandle,
    state: &AppState,
    now: Value,
    args: Value,
) -> Result<Value, CmdError> {
    if ais_paused(&now)
        && !confirm_natively(
            app,
            confirm::RESUME_TITLE,
            confirm::RESUME_QUESTION.to_string(),
            &confirm::RESUME_BUTTONS,
            confirm::RESUME_OK,
        )
        .await
    {
        return Ok(now);
    }
    let tray = args.is_null();
    let r = call(state, "resume", args, 10).await?;
    if tray {
        refresh_tray(app, Some(&r));
    }
    Ok(r)
}

const OPEN_SIGN_IN_FAILED: &str =
    "Baoboo couldn't open your browser. Open it, then choose Continue with Google or Continue with GitHub again in Baoboo.";

#[tauri::command]
fn auth_begin_system_browser(
    state: State<'_, AppState>,
    provider: String,
    attempt_id: String,
) -> Result<(), CmdError> {
    let url = state
        .auth
        .begin(&state.api_origin, &provider, &attempt_id)
        .map_err(|e| CmdError::new(e.code(), "Baoboo could not start signing you in. Quit Baoboo, open it again and try once more."))?;
    open_in_browser(&state.host, &url).map_err(|e| {
        state.auth.cancel(Some(&attempt_id));
        log::warn!("open browser: {e}");
        CmdError::new("open_failed", OPEN_SIGN_IN_FAILED)
    })
}

#[tauri::command]
fn auth_interrupted(state: State<'_, AppState>) -> Option<String> {
    state.auth.interrupted()
}

#[tauri::command]
fn auth_take_callback(
    state: State<'_, AppState>,
    attempt_id: Option<String>,
) -> Option<auth::CallbackPayload> {
    state.auth.take_callback(attempt_id.as_deref())
}

#[tauri::command]
fn auth_cancel(state: State<'_, AppState>, attempt_id: Option<String>) {
    state.auth.cancel(attempt_id.as_deref());
}

pub const MSG_TRY_AGAIN: &str = "Something went wrong inside Baoboo. Try again. If it keeps happening, quit Baoboo and open it again.";
pub const MSG_SIGN_IN_AGAIN_LATER: &str = "Baoboo got an answer it could not read. Try again in a moment.";

fn internal_err(e: &dyn std::fmt::Display) -> CmdError {
    log::warn!("internal error: {e}");
    CmdError::new("internal", MSG_TRY_AGAIN)
}

pub const MSG_KEYCHAIN_DENIED: &str = "Baoboo could not use your Keychain. Unlock your Mac, open Baoboo again and choose Always Allow when macOS asks.";

fn keychain_err(e: KeychainError) -> CmdError {
    let msg = match &e {
        KeychainError::Denied(why) => {
            log::warn!("keychain denied: {why}");
            MSG_KEYCHAIN_DENIED.to_string()
        }
        KeychainError::InvalidToken => "Your sign-in could not be read. Sign in again.".to_string(),
        KeychainError::Unavailable(why) => {
            log::warn!("keychain: {why}");
            "Baoboo couldn't open your saved sign-in. Quit Baoboo, open it again and sign in. Still stuck? Restart your Mac, or write to info@heybaoboo.com.".to_string()
        }
    };
    CmdError::new(e.code(), msg)
}

fn session_store(host: &HostContext, smoke: bool) -> Arc<dyn SecretStore> {
    match secret_file::choose(secret_file::has_stable_identity()) {
        secret_file::StoreKind::Keychain if !secret_file::TAKES_OVER_FILE => Arc::new(
            CachedSecrets::new(OsKeychain::with_service(&host.keychain_service(smoke))),
        ),
        secret_file::StoreKind::Keychain => {
            Arc::new(CachedSecrets::new(secret_file::MovedToKeychain::new(
                OsKeychain::with_service(&host.keychain_service(smoke)),
                secret_file::FileSecret::new(host.secret_file(smoke)),
                host.has_install_record(),
            )))
        }
        secret_file::StoreKind::File => {
            log::info!("ad-hoc signed build: the session token is kept in a private file, not the Keychain");
            Arc::new(CachedSecrets::new(secret_file::FileSecret::new(
                host.secret_file(smoke),
            )))
        }
    }
}

async fn keychain_call<T: Send + 'static>(
    state: &AppState,
    f: impl FnOnce(&dyn SecretStore) -> Result<T, KeychainError> + Send + 'static,
) -> Result<T, CmdError> {
    let secrets = state.secrets.clone();
    tauri::async_runtime::spawn_blocking(move || f(secrets.as_ref()))
        .await
        .map_err(|e| internal_err(&e))?
        .map_err(keychain_err)
}


fn owner_key_store(host: &HostContext, smoke: bool) -> Arc<dyn SecretStore> {
    let service = format!("{}.owner-device", host.keychain_service(smoke));
    match secret_file::choose(secret_file::has_stable_identity()) {
        secret_file::StoreKind::Keychain => Arc::new(CachedSecrets::new(OsKeychain::with_service(&service))),
        secret_file::StoreKind::File => Arc::new(CachedSecrets::new(secret_file::FileSecret::new(
            host.secret_file(smoke).with_file_name("owner-device-key"),
        ))),
    }
}

async fn owner_key_call<T: Send + 'static>(
    state: &AppState,
    owner_id: String,
    f: impl FnOnce(&owner_key::DeviceKey) -> Result<T, owner_key::OwnerKeyError> + Send + 'static,
) -> Result<T, CmdError> {
    let mut signed_in = state.viewer.get().1.is(&owner_id);
    if signed_in.is_none() {
        let (store, owner) = (state.owner_key.clone(), owner_id.clone());
        let stored = owner_key_blocking(move || Ok(owner_key::DeviceKey::stored(store.as_ref(), &owner)?.is_some())).await?;
        signed_in = if stored { Some(true) } else { page_viewer(state).await?.is(&owner_id) };
    }
    if signed_in != Some(true) {
        return Err(sign_in_required());
    }
    let store = state.owner_key.clone();
    owner_key_blocking(move || f(&owner_key::DeviceKey::load_or_create(store.as_ref(), &owner_id)?)).await
}

async fn owner_key_blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, owner_key::OwnerKeyError> + Send + 'static,
) -> Result<T, CmdError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| internal_err(&e))?
        .map_err(|e| {
            if let owner_key::OwnerKeyError::Store(why) | owner_key::OwnerKeyError::Denied(why) = &e {
                log::warn!("owner key: {why}");
            }
            CmdError::new(e.code(), e.message())
        })
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn computer_name(host: &HostContext) -> String {
    owner_key::device_name(host.var("HOSTNAME").unwrap_or("Baoboo desktop app"))
}

#[tauri::command]
async fn owner_device_info(state: State<'_, AppState>, owner_id: String) -> Result<Value, CmdError> {
    let name = computer_name(&state.host);
    owner_key_call(&state, owner_id, move |k| {
        Ok(json!({
            "key_id": k.key_id(),
            "public_key": k.public_key_b64(),
            "code": owner_key::device_code(&k.key_id()),
            "name": name,
        }))
    })
    .await
}

#[tauri::command]
async fn owner_device_retire(state: State<'_, AppState>) -> Result<Option<String>, CmdError> {
    let store = state.owner_key.clone();
    owner_key_blocking(move || owner_key::retire(store.as_ref())).await
}

#[tauri::command]
async fn owner_sign_turn(state: State<'_, AppState>, args: owner_key::TurnArgs) -> Result<Value, CmdError> {
    owner_key_call(&state, args.owner_id.clone(), move |k| owner_key::sign_turn(k, &args, now_ms())).await
}

#[tauri::command]
async fn owner_sign_register(state: State<'_, AppState>, owner_id: String, ai_id: String) -> Result<Value, CmdError> {
    let name = computer_name(&state.host);
    owner_key_call(&state, owner_id.clone(), move |k| owner_key::sign_register(k, &owner_id, &ai_id, &name, now_ms())).await
}

#[tauri::command]
async fn owner_sign_permission(
    state: State<'_, AppState>,
    owner_id: String,
    ai_id: String,
    conversation_id: String,
    request_id: String,
    tool_name: String,
    input_preview: String,
    cwd: Option<String>,
) -> Result<Value, CmdError> {
    owner_key_call(&state, owner_id.clone(), move |k| {
        owner_key::sign_permission(
            k,
            &owner_id,
            &ai_id,
            &conversation_id,
            &request_id,
            &tool_name,
            &input_preview,
            cwd.as_deref(),
            now_ms(),
        )
    })
    .await
}

#[tauri::command]
async fn auth_token_get(state: State<'_, AppState>) -> Result<Option<String>, CmdError> {
    keychain_call(&state, |s| s.get()).await
}

#[tauri::command]
async fn auth_token_set(state: State<'_, AppState>, token: String) -> Result<(), CmdError> {
    keychain::validate_token(&token).map_err(keychain_err)?;
    cancel_pairing(&state).await;
    state.previews.clear();
    keychain_call(&state, move |s| s.set(&token)).await?;
    state.viewer.signed_in();
    Ok(())
}

#[tauri::command]
async fn auth_token_clear(
    app: AppHandle,
    state: State<'_, AppState>,
    preserve_sign_in: Option<bool>,
) -> Result<(), CmdError> {
    cancel_pairing(&state).await;
    state.previews.clear();
    {
        use tauri_plugin_notification::NotificationExt;
        let _ = app.notification().remove_all_active();
    }
    if !preserve_sign_in.unwrap_or(false) {
        state.auth.cancel(None);
    }
    keychain_call(&state, |s| s.clear()).await?;
    state.viewer.signed_out();
    Ok(())
}

#[tauri::command]
async fn auth_test_sign_in(state: State<'_, AppState>, name: String, secret: String) -> Result<(), CmdError> {
    let token = test_door::sign_in(&state.http, &state.api_origin, name.trim(), secret.trim())
        .await
        .map_err(|e| {
            log::warn!("test sign-in: {e:?}");
            CmdError::new(e.code(), e.message())
        })?;
    keychain::validate_token(&token).map_err(keychain_err)?;
    cancel_pairing(&state).await;
    state.previews.clear();
    keychain_call(&state, move |s| s.set(&token)).await?;
    state.viewer.signed_in();
    Ok(())
}

const NOTIFY_TITLE_MAX: usize = 120;
const NOTIFY_BODY_MAX: usize = 240;

fn notice_text(title: &str, body: Option<&str>) -> Option<(String, Option<String>)> {
    let clean = |s: &str, max: usize| -> String {
        s.chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(max)
            .collect::<String>()
            .trim()
            .to_string()
    };
    let t = clean(title, NOTIFY_TITLE_MAX);
    if t.is_empty() {
        return None;
    }
    let b = body.map(|b| clean(b, NOTIFY_BODY_MAX)).filter(|b| !b.is_empty());
    Some((t, b))
}

const NOTIFY_URL_MAX: usize = 512;
const NOTIFY_TAG_MAX: usize = 120;

fn notice_url(url: &str) -> Option<String> {
    let u = url.trim();
    if u.is_empty()
        || u.chars().count() > NOTIFY_URL_MAX
        || !u.starts_with('/')
        || u.starts_with("//")
        || u.chars().any(|c| c.is_control() || c == '\\')
    {
        return None;
    }
    Some(u.to_string())
}

fn notice_tag(tag: &str) -> Option<String> {
    let t: String = tag.chars().filter(|c| !c.is_control()).take(NOTIFY_TAG_MAX).collect();
    let t = t.trim().to_string();
    (!t.is_empty()).then_some(t)
}

#[tauri::command]
fn desktop_notify(
    app: tauri::AppHandle,
    title: String,
    body: Option<String>,
    url: Option<String>,
    tag: Option<String>,
) -> Result<(), CmdError> {
    show_notice(&app, &title, body.as_deref(), url.as_deref(), tag.as_deref())
}

fn permission_word(system: Option<&str>) -> &'static str {
    match system {
        Some("denied") => "denied",
        Some("default") | Some("not_determined") => "default",
        Some("authorized") | Some("granted") | Some("provisional") | Some("ephemeral") => "granted",
        _ => "unknown",
    }
}

#[cfg(target_os = "macos")]
fn read_system_permission() -> Option<&'static str> {
    use block2::RcBlock;
    use objc2_foundation::NSBundle;
    use objc2_user_notifications::{UNAuthorizationStatus, UNNotificationSettings, UNUserNotificationCenter};
    use std::{ptr::NonNull, sync::mpsc, time::Duration};
    NSBundle::mainBundle().bundleIdentifier()?;
    let (tx, rx) = mpsc::channel::<&'static str>();
    let handler = RcBlock::new(move |s: NonNull<UNNotificationSettings>| {
        let st = unsafe { s.as_ref() }.authorizationStatus();
        let word = if st == UNAuthorizationStatus::Denied {
            "denied"
        } else if st == UNAuthorizationStatus::NotDetermined {
            "not_determined"
        } else if st == UNAuthorizationStatus::Authorized
            || st == UNAuthorizationStatus::Provisional
            || st == UNAuthorizationStatus::Ephemeral
        {
            "authorized"
        } else {
            "unknown"
        };
        let _ = tx.send(word);
    });
    UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&handler);
    rx.recv_timeout(Duration::from_secs(2)).ok()
}

#[cfg(not(target_os = "macos"))]
fn read_system_permission() -> Option<&'static str> {
    None
}

#[tauri::command]
async fn desktop_notify_permission() -> &'static str {
    permission_word(read_system_permission())
}

#[tauri::command]
fn desktop_open_notification_settings() -> Result<(), CmdError> {
    #[cfg(target_os = "macos")]
    {
        home::command(Path::new("/usr/bin/open"))
            .arg("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
            .spawn()
            .map(|_| ())
            .map_err(|e| {
                log::warn!("open notification settings: {e}");
                CmdError::new("failed", MSG_TRY_AGAIN)
            })
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(())
    }
}

fn on_notice_action(app: &tauri::AppHandle, a: &tauri_plugin_notification::ActionPerformed) {
    if a.action_id() != "tap" {
        return;
    }
    show_main(app);
    let url = a
        .notification()
        .and_then(|n| n.extra().get("url"))
        .and_then(|v| v.as_str())
        .and_then(notice_url);
    if let Some(url) = url {
        let _ = app.emit("baoboo:open", serde_json::json!({ "url": url }));
    }
}

fn show_notice(
    app: &tauri::AppHandle,
    title: &str,
    body: Option<&str>,
    url: Option<&str>,
    tag: Option<&str>,
) -> Result<(), CmdError> {
    use tauri_plugin_notification::NotificationExt;
    let (t, b) = notice_text(title, body)
        .ok_or_else(|| CmdError::new("invalid_args", MSG_TRY_AGAIN))?;
    let mut n = app.notification().builder().title(t);
    if let Some(b) = b {
        n = n.body(b);
    }
    if let Some(u) = url.and_then(notice_url) {
        n = n.extra("url", u);
    }
    if let Some(g) = tag.and_then(notice_tag) {
        n = n.group(g);
    }
    n.show().map_err(|e| {
        log::warn!("notification: {e}");
        CmdError::new("failed", MSG_TRY_AGAIN)
    })
}

#[tauri::command]
fn desktop_launch_at_login(app: tauri::AppHandle, on: Option<bool>) -> Result<bool, CmdError> {
    let al = app.autolaunch();
    if let Some(want) = on {
        let r = if want { al.enable() } else { al.disable() };
        if let Err(e) = r {
            log::warn!("launch-at-login (page) failed: {e}");
            return Err(CmdError::new("failed", MSG_LAUNCH_AT_LOGIN_FAILED));
        }
    }
    let now = al.is_enabled().unwrap_or(false);
    if let Some(p) = app.try_state::<TrayParts>() {
        let _ = p.login.set_checked(now);
    }
    Ok(now)
}

const MSG_LAUNCH_AT_LOGIN_FAILED: &str =
    "Baoboo couldn't change Launch at login. macOS may have blocked it. Check System Settings > General > Login Items & Extensions.";

#[cfg(test)]
mod notice_tests {
    use super::notice_text;

    #[test]
    fn notice_text_is_bounded_plain_and_never_empty() {
        assert_eq!(notice_text("  ", Some("x")), None);
        let (t, b) = notice_text("New\nmessage", Some(&"a".repeat(500))).unwrap();
        assert_eq!(t, "New message");
        assert_eq!(b.unwrap().chars().count(), super::NOTIFY_BODY_MAX);
        assert_eq!(notice_text("Hi", Some("")).unwrap().1, None);
    }
}

fn open_link(host: &HostContext, u: &url::Url) {
    if let Some(addr) = links::link_to_open(u) {
        if let Err(e) = open_in_browser(host, &addr) {
            log::warn!("open link: {e}");
        }
    }
}

fn open_in_browser(host: &HostContext, url: &str) -> std::io::Result<()> {
    host.browser_command(url).spawn().map(|_| ())
}

fn deep_link_may_focus(is_auth_link: bool, accepted: bool) -> bool {
    is_auth_link && accepted
}

fn handle_deep_link(app: &AppHandle, raw: &str) {
    if raw.starts_with("baoboo://auth/") {
        let state = app.state::<AppState>();
        let result = state.auth.complete(raw);
        if deep_link_may_focus(true, result.is_ok()) {
            show_main(app);
        }
        match result {
            Ok(payload) => {
                log::info!("auth callback accepted");
                let _ = app.emit("baoboo:auth-callback", json!({ "attempt_id": payload.attempt_id }));
            }
            Err((e, attempt_id)) => {
                log::warn!("auth callback refused: {}", e.code());
                if !e.tell_page() {
                    return;
                }
                let msg = match &e {
                    AuthError::ProviderError(p) => p.clone(),
                    other => other.code().to_string(),
                };
                let _ = app.emit(
                    "baoboo:auth-error",
                    json!({ "code": e.code(), "message": msg, "attempt_id": attempt_id }),
                );
            }
        }
    } else {
        log::info!("unhandled deep link (stub)");
    }
}

const CLOSED_NOTICE: &str = "Closing this window leaves Baoboo in the menu bar. Click the icon to open it or manage your AIs.";

const QUIT_NOTICE: &str = "Baoboo quit. To take your AIs offline, reopen Baoboo and use its menu bar icon.";
const CLOSED_NOTICE_PAUSED: &str =
    "Baoboo is still running in the menu bar. Your AIs stay offline until you bring them back online there.";
const QUIT_NOTICE_PAUSED: &str = "Baoboo quit. Your AIs stay offline until you reopen Baoboo and bring them back online.";

static AIS_PAUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn ais_are_paused_now() -> bool {
    AIS_PAUSED.load(std::sync::atomic::Ordering::Relaxed)
}
fn closed_notice(paused: bool) -> &'static str {
    if paused { CLOSED_NOTICE_PAUSED } else { CLOSED_NOTICE }
}
fn quit_notice(paused: bool) -> &'static str {
    if paused { QUIT_NOTICE_PAUSED } else { QUIT_NOTICE }
}

fn tell(app: &AppHandle, text: &str, wait: bool, dialog_ok: bool) -> bool {
    if permission_word(read_system_permission()) == "granted" && show_notice(app, "Baoboo", Some(text), None, None).is_ok() {
        return true;
    }
    if !dialog_ok {
        return false;
    }
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    let d = app.dialog().message(text).title("Baoboo").kind(MessageDialogKind::Info);
    if wait {
        let _ = d.blocking_show();
    } else {
        d.show(|_| {});
    }
    true
}

static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Debug, PartialEq, Eq)]
enum ExitPlan {
    Go,
    TellThenGo,
}
fn quit_begin() -> bool {
    QUITTING.swap(true, std::sync::atomic::Ordering::SeqCst)
}
struct QuitEnd;
impl Drop for QuitEnd {
    fn drop(&mut self) {
        QUITTING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}
fn exit_plan(code: Option<i32>, already_quitting: bool) -> ExitPlan {
    if code.is_some() || already_quitting {
        ExitPlan::Go
    } else {
        ExitPlan::TellThenGo
    }
}

fn quit_from_system(app: &AppHandle) {
    let h = app.clone();
    std::thread::spawn(move || {
        let _end = QuitEnd;
        tell(&h, quit_notice(ais_are_paused_now()), false, false);
        std::thread::sleep(std::time::Duration::from_millis(400));
        h.exit(0);
    });
}

fn quit_with_notice(app: &AppHandle) {
    if quit_begin() {
        return;
    }
    let h = app.clone();
    std::thread::spawn(move || {
        let _end = QuitEnd;
        tell(&h, quit_notice(ais_are_paused_now()), false, false);
        std::thread::sleep(std::time::Duration::from_millis(400));
        h.exit(0);
    });
}

fn told_before(flag: &Path) -> bool {
    flag.exists()
}

fn mark_told(flag: &Path) {
    if let Some(dir) = flag.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(flag, "told\n");
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn needs_update(status: &Value) -> bool {
    status
        .get("agents")
        .and_then(Value::as_array)
        .is_some_and(|a| a.iter().any(|x| x.get("update_needed").is_some_and(|u| !u.is_null())))
}

fn older_program(status: &Value) -> bool {
    status.get("older_program").and_then(Value::as_bool) == Some(true)
}
const STATUS_OLDER_PROGRAM: &str = "Status: An older Baoboo runs your AIs. Open Baoboo and choose Switch.";

const STATUS_PAUSED: &str = "Status: Your AIs are offline. Choose Bring my AIs back online.";
const STATUS_UPDATE_NEEDED: &str = "Status: Update needed. Choose Check for Updates…";
const STATUS_CONNECTING: &str = "Status: Connecting… If this lasts more than a minute, quit Baoboo and open it again.";
const STATUS_NOT_STARTED: &str = "Status: Baoboo couldn't start your AIs. Quit Baoboo and open it again.";
const STATUS_RETRYING: &str = "Status: Can't reach Baoboo's helper yet. Baoboo keeps trying. Choose Try again to retry now.";
const TRAY_TRY_AGAIN: &str = "Try again";
const STATUS_UNREACHABLE: &str = "Status: Can't check your AIs. Quit Baoboo and open it again.";
const STATUS_REFUSED: &str = "Status: Can't check your AIs. Restart this computer, then open Baoboo. Still stuck? Turn Baoboo on in System Settings > General > Login Items & Extensions.";
const STATUS_REFUSED_OTHER_COPY: &str =
    "Status: Another copy of Baoboo is running in the background. Open that copy to check your AIs.";
const STATUS_PAUSING: &str = "Status: Taking your AIs offline. Answers already running finish first.";
const STATUS_FINISHING: &str = "Status: Baoboo is restarting your AIs. It gives running answers time to finish. If an answer is interrupted, check the chat before asking again.";
const PAUSE_AIS: &str = "Take my AIs offline";
const RESUME_AIS: &str = "Bring my AIs back online";
const QUIT_APP: &str = "Quit Baoboo (leave background AIs running)";
const QUIT_APP_PAUSED: &str = "Quit Baoboo (AIs stay offline)";
const MENU_QUIT: &str = "Quit Baoboo (leave background AIs running)";
const MENU_QUIT_PAUSED: &str = "Quit Baoboo (AIs stay offline)";
fn quit_app_label(paused: bool) -> &'static str {
    if paused { QUIT_APP_PAUSED } else { QUIT_APP }
}
fn menu_quit_label(paused: bool) -> &'static str {
    if paused { MENU_QUIT_PAUSED } else { MENU_QUIT }
}

const UPDATE_ITEM: &str = "Check for Updates…";
fn update_item_label(ready: Option<&str>) -> String {
    match ready {
        Some(v) => format!("Update ready ({v}): Check for Updates…"),
        None => UPDATE_ITEM.to_string(),
    }
}
static UPDATE_READY: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn tray_status(sidecar: SidecarState, status: Option<&Value>) -> (&'static str, &'static str) {
    match sidecar {
        SidecarState::Starting | SidecarState::Backoff => return (STATUS_CONNECTING, " ○"),
        SidecarState::Stopped => return (STATUS_UNREACHABLE, " ○"),
        SidecarState::Running => {}
    }
    let Some(s) = status else {
        return (STATUS_UNREACHABLE, " ○");
    };
    if needs_update(s) {
        return (STATUS_UPDATE_NEEDED, " !");
    }
    if older_program(s) && s.get("paused").and_then(Value::as_bool) != Some(true) {
        return (STATUS_OLDER_PROGRAM, " !");
    }
    if s.get("background_start_failed").and_then(Value::as_bool) == Some(true) {
        return (STATUS_NOT_STARTED, " ○");
    }
    let refused = s.get("background_refused").and_then(Value::as_str).is_some();
    let other_copy = s.get("background_refused_other_copy").and_then(Value::as_bool) == Some(true);
    match s.get("finishing").and_then(Value::as_str) {
        Some("pause") => return (STATUS_PAUSING, " ⏸"),
        Some("restart") => return (STATUS_FINISHING, " ○"),
        _ => {}
    }
    match s.get("state").and_then(Value::as_str) {
        Some("online") => ("Status: At least one AI is online. Open Baoboo to see each one.", " ●"),
        Some("offline") if refused && other_copy => (STATUS_REFUSED_OTHER_COPY, " ○"),
        Some("offline") if refused => (STATUS_REFUSED, " ○"),
        Some("paused") => (STATUS_PAUSED, " ⏸"),
        Some("unpaired") => ("Status: No AI is connected to this computer. Open My AIs to connect one.", " ○"),
        Some("offline")
            if s.get("agents").and_then(Value::as_array).is_some_and(|agents| {
                agents.iter().any(|a| a.get("state").and_then(Value::as_str) == Some("connecting"))
            }) =>
        {
            (STATUS_CONNECTING, " ○")
        }
        Some("offline") => ("Status: Offline. Open Baoboo to check your AIs.", " ○"),
        _ => (STATUS_UNREACHABLE, " ○"),
    }
}

fn ais_paused(status: &Value) -> bool {
    status.get("paused").and_then(Value::as_bool) == Some(true)
}

const UNREACHABLE_READS: u32 = 3;
fn stopped_notice(sidecar: SidecarState, status: Option<&Value>, misses: u32) -> Option<&'static str> {
    let (label, _) = tray_status(sidecar, status);
    if label == STATUS_UNREACHABLE && sidecar == SidecarState::Running && status.is_none() && misses < UNREACHABLE_READS {
        return None;
    }
    if sidecar == SidecarState::Stopped {
        return None;
    }
    [STATUS_UPDATE_NEEDED, STATUS_NOT_STARTED, STATUS_UNREACHABLE, STATUS_REFUSED, STATUS_REFUSED_OTHER_COPY]
        .contains(&label)
        .then_some(label)
}

fn announce_stop(app: &AppHandle, now: Option<&'static str>) {
    static LAST: std::sync::Mutex<Option<&'static str>> = std::sync::Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if *last == now {
        return;
    }
    *last = now;
    if let Some(label) = now {
        let body = label.trim_start_matches("Status: ");
        if let Err(e) = show_notice(app, "Baoboo", Some(body), None, None) {
            log::warn!("stop notice not shown: {}", e.message);
        }
    }
}

fn keeps_trying(sidecar: SidecarState, failures: u32) -> bool {
    sidecar == SidecarState::Backoff && failures >= 3
}

fn refresh_tray(app: &AppHandle, status: Option<&Value>) {
    let Some(parts) = app.try_state::<TrayParts>() else {
        return;
    };
    let sidecar = app.state::<AppState>().supervisor.state();
    let (mut label, title) = tray_status(sidecar, status);
    if keeps_trying(sidecar, app.state::<AppState>().supervisor.failures()) {
        label = STATUS_RETRYING;
    }
    let _ = parts.retry.set_enabled(sidecar == SidecarState::Backoff);
    static MISSES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let misses = if sidecar == SidecarState::Running && status.is_none() {
        MISSES.fetch_add(1, std::sync::atomic::Ordering::Relaxed).saturating_add(1)
    } else {
        MISSES.store(0, std::sync::atomic::Ordering::Relaxed);
        0
    };
    announce_stop(app, stopped_notice(sidecar, status, misses));
    if label == STATUS_UNREACHABLE && sidecar == SidecarState::Running && status.is_none() && misses < UNREACHABLE_READS {
        label = STATUS_CONNECTING;
    }
    let paused = match status {
        Some(s) => ais_paused(s),
        None => ais_are_paused_now(),
    };
    AIS_PAUSED.store(paused, std::sync::atomic::Ordering::Relaxed);
    let _ = parts.status.set_text(label);
    let _ = parts.pause.set_text(if paused { RESUME_AIS } else { PAUSE_AIS });
    if !QUITTING.load(std::sync::atomic::Ordering::Relaxed) && !OFFLINE_QUIT_BUSY.load(std::sync::atomic::Ordering::Relaxed) {
        let _ = parts.quit.set_text(quit_app_label(paused));
    }
    if let Some(q) = app.try_state::<AppMenuQuit>() {
        let _ = q.0.set_text(menu_quit_label(paused));
    }
    let ready = UPDATE_READY.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let _ = parts.update.set_text(update_item_label(ready.as_deref()));
    let _ = parts.icon.set_title(Some(title));
    let _ = parts.icon.set_tooltip(Some(format!(
        "Baoboo - {}",
        label.trim_start_matches("Status: ")
    )));
}

const TRAY_STATUS_FAILED: &str = "Baoboo couldn't check your AIs. Quit Baoboo and open it again.";
const TRAY_UNSURE: &str = "Baoboo couldn't confirm the change. Open Baoboo and check your AIs before using the tray menu again.";

fn toggle_pause(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let result = async {
            let now = call(&state, "status", Value::Null, 5).await.map_err(|e| (TRAY_STATUS_FAILED, e))?;
            if ais_paused(&now) {
                resume_with_confirmation(&app, &state, now, Value::Null).await.map_err(|e| (TRAY_UNSURE, e))
            } else {
                pause_with(&app, &state, Value::Null).await.map_err(|e| (TRAY_UNSURE, e))
            }
        }
        .await;
        if let Err((text, e)) = result {
            use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
            log::warn!("tray offline or back-online failed: {}: {}", e.code, e.message);
            app.dialog()
                .message(text)
                .title("Baoboo")
                .kind(MessageDialogKind::Warning)
                .show(|_| {});
        }
    });
}

macro_rules! quit_offline_label {
    () => {
        "Quit Baoboo and take my AIs offline (they may restart at login)"
    };
}
pub const QUIT_OFFLINE: &str = quit_offline_label!();
pub const QUIT_OFFLINE_FINISHING: &str = "Baoboo asked your AIs to stop. They may still be online. Choose OK to quit Baoboo.";
pub const QUIT_OFFLINE_FAILED: &str = concat!("Your AIs may still be online. Choose ", quit_offline_label!(), " again in a moment.");

static OFFLINE_QUIT_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

static TRAY_JOBS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
fn jobs_change(counter: &std::sync::atomic::AtomicUsize, start: bool) -> bool {
    use std::sync::atomic::Ordering::SeqCst;
    let now = match counter.fetch_update(SeqCst, SeqCst, |n| Some(if start { n + 1 } else { n.saturating_sub(1) })) {
        Ok(before) | Err(before) => if start { before + 1 } else { before.saturating_sub(1) },
    };
    now > 0
}

fn tray_busy(app: &AppHandle, busy: bool) {
    let grey = jobs_change(&TRAY_JOBS, busy);
    if let Some(p) = app.try_state::<TrayParts>() {
        let _ = p.pause.set_enabled(!grey);
        let _ = p.update.set_enabled(!grey);
        let _ = p.quit.set_enabled(!grey);
        let _ = p.quit_offline.set_enabled(!grey);
    }
    if let Some(q) = app.try_state::<AppMenuQuit>() {
        let _ = q.0.set_enabled(!grey);
    }
}

fn quit_offline(app: AppHandle) {
    let busy_flag = &OFFLINE_QUIT_BUSY;
    if busy_flag.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    tray_busy(&app, true);
    if let Some(t) = app.tray_by_id("main") {
        let _ = t.set_tooltip(Some("Baoboo: taking your AIs offline…"));
    }
    std::thread::spawn(move || {
        let sup = app.state::<AppState>().supervisor.clone();
        let r = sup.request("stop_background", Value::Null, Duration::from_secs(60));
        if let Err(e) = &r {
            log::warn!("stop_background failed: {}", e.message);
        }
        let flag = |k: &str| r.as_ref().ok().and_then(|v| v.get(k)).and_then(Value::as_bool) == Some(true);
        let say = match (flag("stopped"), flag("asked")) {
            (true, _) => None,
            (false, true) => Some((QUIT_OFFLINE_FINISHING, tauri_plugin_dialog::MessageDialogKind::Info)),
            (false, false) => Some((QUIT_OFFLINE_FAILED, tauri_plugin_dialog::MessageDialogKind::Warning)),
        };
        if let Some((msg, kind)) = say {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
            app.dialog()
                .message(msg)
                .title("Baoboo")
                .kind(kind)
                .buttons(MessageDialogButtons::Ok)
                .blocking_show();
        }
        if flag("stopped") || flag("asked") {
            app.exit(0);
        } else {
            OFFLINE_QUIT_BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
            tray_busy(&app, false);
            if let Some(t) = app.tray_by_id("main") {
                let _ = t.set_tooltip(Some("Baoboo"));
            }
        }
    });
}

const UPDATE_CHECK_BUSY: &str = "Baoboo is still working on your last update check.";
const UPDATE_CHECK_FAILED: &str = "Baoboo couldn't finish checking for updates. Choose Check for Updates… again in a moment.";

const QUIET_FIRST_MS: u64 = 60_000;
const QUIET_EVERY_MS: u64 = 24 * 60 * 60 * 1000;
fn start_quiet_update_checks(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(QUIET_FIRST_MS)).await;
        loop {
            quiet_update_look(&app).await;
            tokio::time::sleep(Duration::from_millis(QUIET_EVERY_MS)).await;
        }
    });
}
async fn quiet_update_look(app: &AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    if !secret_file::has_stable_identity() {
        return;
    }
    let cfg = app.config().plugins.0.get("updater").cloned();
    if update::config_problem(cfg.as_ref()).is_some() {
        return;
    }
    let built = app.updater_builder();
    let built = match app.state::<AppState>().host.update_endpoint_override().and_then(|u| url::Url::parse(&u).ok()) {
        Some(u) => built.endpoints(vec![u]),
        None => Ok(built),
    };
    let Ok(updater) = built.and_then(|b| b.build()) else { return };
    let found = match updater.check().await {
        Ok(Some(u)) if dista_refused(None).as_deref() != Some(u.version.as_str()) => Some(u.version),
        Ok(_) => None,
        Err(e) => {
            log::info!("quiet update look failed: {e}");
            return;
        }
    };
    set_update_ready(app, match found {
        Some(v) => UpdateEnd::Offered(v),
        None => UpdateEnd::UpToDate,
    });
}

enum UpdateEnd {
    UpToDate,
    Offered(String),
    Failed,
    Unknown,
}
fn ready_after(end: &UpdateEnd, before: Option<String>) -> Option<String> {
    match end {
        UpdateEnd::UpToDate | UpdateEnd::Failed => None,
        UpdateEnd::Offered(v) => Some(v.clone()),
        UpdateEnd::Unknown => before,
    }
}
fn set_update_ready(app: &AppHandle, end: UpdateEnd) {
    let mut g = UPDATE_READY.lock().unwrap_or_else(|e| e.into_inner());
    let now = ready_after(&end, g.take());
    *g = now.clone();
    drop(g);
    if let Some(p) = app.try_state::<TrayParts>() {
        let _ = p.update.set_text(update_item_label(now.as_deref()));
    }
}

fn check_for_updates(app: AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    use tauri_plugin_updater::UpdaterExt;
    static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if BUSY.swap(true, std::sync::atomic::Ordering::SeqCst) {
        app.dialog()
            .message(UPDATE_CHECK_BUSY)
            .title("Baoboo updates")
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::Ok)
            .show(|_| {});
        return;
    }
    tauri::async_runtime::spawn(async move {
        let say = |app: &AppHandle, kind: MessageDialogKind, msg: String| {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                app.dialog()
                    .message(msg)
                    .title("Baoboo updates")
                    .kind(kind)
                    .buttons(MessageDialogButtons::Ok)
                    .blocking_show();
            })
        };
        if !secret_file::has_stable_identity() {
            let base = app.state::<AppState>().host.install_base();
            let url = update::release_url(base.as_deref());
            let latest =
                update::fetch_mac_release_patient(&files::client(), &url, &update::release_keys(), &update::QUIET_RETRY_WAITS_MS).await;
            let current = app.package_info().version.to_string();
            let (msg, button) = update::unsigned_offer(&current, latest.as_ref(), base.as_deref());
            match button {
                None => {
                    let _ = say(&app, MessageDialogKind::Info, msg).await;
                }
                Some(b) => dista_offer(&app, msg, b).await,
            }
            BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
            return;
        }
        let cfg = app.config().plugins.0.get("updater").cloned();
        if let Some(why) = update::config_problem(cfg.as_ref()) {
            log::warn!("update check skipped: {why}");
            let base = app.state::<AppState>().host.install_base();
            if let Some(command) = update::install_command(base.as_deref()) {
                dista_offer(&app, update::MSG_UPDATES_UNAVAILABLE.to_string(), update::UpdateButton::CopyCommand(command)).await;
            } else {
                let _ = say(&app, MessageDialogKind::Info, update::VERIFIED_COMMAND_UNAVAILABLE.into()).await;
            }
            BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
            return;
        }
        let built = app.updater_builder();
        let built = match app
            .state::<AppState>()
            .host
            .update_endpoint_override()
            .and_then(|u| url::Url::parse(&u).ok())
        {
            Some(u) => built.endpoints(vec![u]),
            None => Ok(built),
        };
        let updater = match built.and_then(|b| b.build()) {
            Ok(u) => u,
            Err(e) => {
                log::warn!("updater unavailable: {e}");
                let _ = say(
                    &app,
                    MessageDialogKind::Error,
                    update::MSG_UPDATE_CANNOT_START.into(),
                )
                .await;
                BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
                return;
            }
        };
        match updater.check().await {
            Ok(Some(u)) if dista_refused(None).as_deref() == Some(u.version.as_str()) => {
                set_update_ready(&app, UpdateEnd::Failed);
                dista_refused_notice(&app, &u.version, true).await;
            }
            Ok(Some(u)) => {
                log::info!("update available: {}", u.version);
                let ask = app.clone();
                let version = u.version.clone();
                let yes = tauri::async_runtime::spawn_blocking(move || {
                    ask.dialog()
                        .message(update_offer_text(&version))
                        .title("Baoboo updates")
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            "Install and restart".into(),
                            "Later".into(),
                        ))
                        .blocking_show()
                })
                .await
                .unwrap_or(false);
                if !yes {
                    set_update_ready(&app, UpdateEnd::Offered(u.version.clone()));
                }
                if yes {
                    let updating = true;
                    announce_update_start(&app, &u.version);
                    tray_busy(&app, updating);
                    let outcome = dista_download_checked(&app, &u).await;
                    if outcome.is_err() {
                        set_update_ready(&app, UpdateEnd::Failed);
                        tray_busy(&app, false);
                        if let Some(t) = app.tray_by_id("main") {
                            let _ = t.set_tooltip(Some("Baoboo"));
                        }
                    }
                    match outcome {
                        Ok(()) => {
                            if let Some(st) = app.try_state::<AppState>() {
                                st.supervisor.stop();
                            }
                            release_instance();
                            app.restart();
                        }
                        Err(DistaUpdateError::NotChecked(e)) => {
                            log::warn!("update refused by the Apple check: {e}");
                            dista_refused(Some(u.version.clone()));
                            dista_refused_notice(&app, &u.version, false).await;
                        }
                        Err(DistaUpdateError::Download(e)) => {
                            log::warn!("update download failed: {e}");
                            let _ = say(&app, MessageDialogKind::Error, update::MSG_UPDATE_DOWNLOAD_FAILED.into()).await;
                        }
                        Err(DistaUpdateError::Install(e)) => {
                            log::warn!("update install failed: {e}");
                            let base = app.state::<AppState>().host.install_base();
                            if let Some(command) = update::install_command(base.as_deref()) {
                                dista_offer(&app, update::MSG_UPDATE_NOT_INSTALLED.to_string(), update::UpdateButton::CopyCommand(command)).await;
                            } else {
                                let _ = say(&app, MessageDialogKind::Error, update::VERIFIED_COMMAND_UNAVAILABLE.into()).await;
                            }
                        }
                    }
                }
            }
            Ok(None) => {
                log::info!("no update available");
                set_update_ready(&app, UpdateEnd::UpToDate);
                let _ = say(
                    &app,
                    MessageDialogKind::Info,
                    format!("Baoboo is up to date ({}).", app.package_info().version),
                )
                .await;
            }
            Err(e) => {
                log::warn!("update check failed: {e}");
                let _ = say(
                    &app,
                    MessageDialogKind::Error,
                    UPDATE_CHECK_FAILED.into(),
                )
                .await;
            }
        }
        BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
    });
}

enum DistaPlacement {
    Fine,
    Move {
        bundle: PathBuf,
        eject: Option<PathBuf>,
    },
    Twice {
        bundle: PathBuf,
        other: PathBuf,
    },
}

fn dista_placement(host: &HostContext, smoke: bool) -> DistaPlacement {
    if !cfg!(target_os = "macos") || cfg!(debug_assertions) || smoke || host.home().is_empty() {
        return DistaPlacement::Fine;
    }
    let Some(bundle) = host.bundle() else {
        return DistaPlacement::Fine;
    };
    let home = Path::new(host.home());
    let place = r#move::place_of(&bundle, home);
    if place.needs_move() {
        let eject = match place {
            r#move::Place::DiskImage(m) => Some(m),
            _ => None,
        };
        return DistaPlacement::Move { bundle, eject };
    }
    match r#move::other_copy(&bundle, home, &place) {
        Some(other) => DistaPlacement::Twice { bundle, other },
        None => DistaPlacement::Fine,
    }
}

fn dista_dialog(app: &AppHandle, title: &str, msg: String, buttons: Option<(&str, &str)>) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let d = app.dialog().message(msg).title(title);
    match buttons {
        Some((y, n)) => d
            .buttons(MessageDialogButtons::OkCancelCustom(y.into(), n.into()))
            .blocking_show(),
        None => d
            .kind(MessageDialogKind::Error)
            .buttons(MessageDialogButtons::Ok)
            .blocking_show(),
    }
}

fn dista_notice(app: &AppHandle, title: &str, msg: String) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    app.dialog()
        .message(msg)
        .title(title)
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::Ok)
        .show(|_| {});
}

fn dista_ask_move(app: AppHandle, bundle: PathBuf, eject: Option<PathBuf>, host: Arc<HostContext>) {
    std::thread::spawn(move || {
        if dista_dialog(
            &app,
            r#move::MOVE_TITLE,
            r#move::MOVE_MESSAGE.into(),
            Some((r#move::MOVE_BUTTON, r#move::MOVE_QUIT)),
        ) {
            let home = Path::new(host.home());
            let target = r#move::move_target(home);
            let copied = r#move::copy_app_into(&bundle, &target.dir, home);
            match copied {
                Err(e) => {
                    log::warn!("move to Applications failed: {}", r#move::plain_reason(&e));
                    dista_dialog(
                        &app,
                        r#move::MOVE_TITLE,
                        r#move::move_failed(&e, target.folder),
                        None,
                    );
                }
                Ok(dest) => {
                    if let Err(e) = r#move::open_after_quit(std::process::id(), &dest, eject.as_deref()) {
                        log::warn!("move to Applications: the reopen helper did not start: {:?}", e.kind());
                        dista_dialog(
                            &app,
                            r#move::MOVE_TITLE,
                            r#move::copied_not_reopened(target.folder),
                            None,
                        );
                    }
                }
            }
        }
        app.exit(0);
    });
}

fn dista_ask_keep(app: AppHandle, bundle: PathBuf, other: PathBuf) {
    std::thread::spawn(move || {
        if !dista_dialog(
            &app,
            r#move::TWICE_TITLE,
            r#move::twice_message(&bundle, &other),
            Some((r#move::TWICE_BUTTON, "Not now")),
        ) {
            return;
        }
        dista_notice(&app, r#move::TWICE_TITLE, r#move::keep_working());
        let outcome = match DistaKeep::new(&app, &other) {
            Ok(mut a) => r#move::keep_this_one(&a.keep(&bundle), &mut a),
            Err(e) => r#move::KeepOutcome::NotPointed(e),
        };
        let (msg, problem) = match &outcome {
            r#move::KeepOutcome::Done => (r#move::keep_done(&other), false),
            r#move::KeepOutcome::StillWorking => (r#move::keep_still_working(&other), true),
            r#move::KeepOutcome::NotReached => (r#move::keep_not_reached(&other), true),
            r#move::KeepOutcome::NotPointed(e) => {
                log::warn!("keeping this copy: not pointed here: {e}");
                (r#move::keep_not_pointed(&other, e), true)
            }
            r#move::KeepOutcome::LauncherRefused(recovery) => {
                if *recovery == r#move::LauncherRecovery::CheckTimedOut {
                    log::warn!("keeping this copy: Terminal launcher check timed out");
                } else {
                    log::warn!("keeping this copy: could not verify Terminal launcher");
                }
                (r#move::keep_launcher_refused(*recovery), true)
            }
            r#move::KeepOutcome::ToolsNotPointed(what) => {
                log::warn!("keeping this copy: a tool not pointed here: {what}");
                (r#move::keep_tools_not_pointed(&other, what), true)
            }
            r#move::KeepOutcome::ToolsNeedInstall(what) => {
                log::warn!("keeping this copy: a tool not pointed here, the install command is the fix: {what}");
                (r#move::keep_tools_not_pointed(&other, what), true)
            }
            r#move::KeepOutcome::NotBinned(e) => {
                log::warn!("keeping this copy: not moved to the Trash: {e}");
                (r#move::keep_not_binned(&other, e), true)
            }
            r#move::KeepOutcome::OthersCopy => (r#move::keep_others_copy(&other), false),
        };
        if let r#move::KeepOutcome::ToolsNeedInstall(_) = outcome {
            let base = app.state::<AppState>().host.install_base();
            if let Some(command) = update::install_command(base.as_deref()) {
                let button = update::UpdateButton::CopyCommand(command);
                tauri::async_runtime::block_on(dista_offer_titled(&app, r#move::TWICE_TITLE, msg, button));
            } else {
                dista_dialog(&app, r#move::TWICE_TITLE, r#move::keep_tools_not_pointed(&other, update::VERIFIED_COMMAND_UNAVAILABLE), None);
            }
        } else if problem {
            dista_dialog(&app, r#move::TWICE_TITLE, msg, None);
        } else {
            dista_notice(&app, r#move::TWICE_TITLE, msg);
        }
    });
}

struct DistaKeep<'a> {
    app: &'a AppHandle,
    other: &'a Path,
    home: PathBuf,
    spec: SidecarSpec,
    login_plist: PathBuf,
}

impl<'a> DistaKeep<'a> {
    fn new(app: &'a AppHandle, other: &'a Path) -> Result<Self, String> {
        let host = app.state::<AppState>().host.clone();
        Ok(DistaKeep {
            app,
            other,
            home: PathBuf::from(host.home()),
            spec: resolve_spec(app, &host)?,
            login_plist: host.launch_agent_plist(),
        })
    }

    fn keep(&self, this: &'a Path) -> r#move::Keep<'a> {
        let mut tool_files = vec![self.home.join(".claude.json"), self.home.join(".codex/config.toml")];
        let host = self.app.state::<AppState>().host.clone();
        if let Some(d) = host.var("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
            tool_files.push(Path::new(d).join(".claude.json"));
        }
        if let Some(d) = host.var("CODEX_HOME").filter(|d| !d.is_empty()) {
            tool_files.push(Path::new(d).join("config.toml"));
        }
        r#move::Keep {
            other: self.other,
            this,
            launchers: home::LauncherLocation::candidates(&self.home),
            record_dir: self.home.join("Library/Application Support/com.heybaoboo.install"),
            service_plist: self.home.join("Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist"),
            login_plist: self.login_plist.clone(),
            tool_files,
        }
    }

    fn cli(&self, args: &[&str], limit: Duration) -> Option<bool> {
        let c = home::command(&self.spec.node)
            .arg(&self.spec.script)
            .args(args)
            .envs(self.spec.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        let Ok(mut c) = c else {
            return Some(false);
        };
        let until = std::time::Instant::now() + limit;
        loop {
            match c.try_wait() {
                Ok(Some(st)) => return Some(st.success()),
                Ok(None) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(200)),
                _ => {
                    let _ = c.kill();
                    let _ = c.wait();
                    return None;
                }
            }
        }
    }
}

impl r#move::KeepActions for DistaKeep<'_> {
    fn authenticated_launcher_requirement(&mut self, selected: &Path) -> Result<String, home::ProbeFailure> {
        #[cfg(target_os = "macos")]
        {
            use home::ProbeFailure::Unverified;
            use security_framework::os::macos::code_signing::{Flags, SecCode, SecRequirement};
            if !selected.is_absolute()
                || !std::fs::symlink_metadata(selected).is_ok_and(|m| m.is_dir())
                || !std::fs::symlink_metadata(selected.join("Contents")).is_ok_and(|m| m.is_dir())
            {
                return Err(Unverified);
            }
            let deadline = std::time::Instant::now() + Duration::from_secs(15);
            let team = update::own_team_before(selected, deadline)?;
            let requirement = r#move::installer_launcher_requirement(&team).ok_or(Unverified)?;
            let expected = requirement.strip_prefix('=').ok_or(Unverified)?.parse::<SecRequirement>().map_err(|_| Unverified)?;
            SecCode::for_self(Flags::NONE)
                .and_then(|code| code.check_validity(Flags::NONE, &expected))
                .map_err(|_| Unverified)?;
            let status = home::command_before(
                home::command(Path::new("/usr/bin/codesign"))
                    .args(["--verify", "--deep", "--strict", "-R"])
                    .arg(&requirement)
                    .arg(selected)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null()),
                deadline,
            )?;
            status.success().then_some(requirement).ok_or(Unverified)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = selected;
            Err(home::ProbeFailure::Unverified)
        }
    }

    fn runs_from(&mut self, app: &Path) -> bool {
        r#move::runs_from(app)
    }
    fn others_use(&mut self, app: &Path) -> bool {
        r#move::others_use(app)
    }
    fn stop_background(&mut self) -> Result<(), r#move::StopError> {
        match self.cli(&["run", "--stop"], Duration::from_secs(r#move::KEEP_WAIT_SECS)) {
            Some(true) => Ok(()),
            None if r#move::runs_from(self.other) => Err(r#move::StopError::StillWorking),
            Some(false) if r#move::runs_from(self.other) => Err(r#move::StopError::NotReached),
            Some(false) => Err(r#move::StopError::Failed("run --stop did not succeed".into())),
            None => Err(r#move::StopError::Failed("run --stop did not end".into())),
        }
    }
    fn stop_processes(&mut self, app: &Path) {
        r#move::stop_processes_in(app, Duration::from_secs(10));
    }
    fn bin(&mut self, app: &Path) -> Result<PathBuf, r#move::BinError> {
        r#move::bin(app, &self.home)
    }
    fn bin_as_admin(&mut self, app: &Path) -> Result<PathBuf, String> {
        r#move::bin_as_admin(app, &self.home)
    }
    fn service_install(&mut self) -> Result<(), String> {
        match self.cli(&["service", "install"], Duration::from_secs(60)) {
            Some(true) => Ok(()),
            _ => Err("the login service could not be pointed at this copy".into()),
        }
    }
    fn login_item_again(&mut self) -> Result<(), String> {
        let al = self.app.autolaunch();
        let _ = al.disable();
        al.enable().map_err(|e| e.to_string())
    }
    fn connect_tools(&mut self) -> Result<(), r#move::ToolsFailed> {
        tools_answer(
            self.app
                .state::<AppState>()
                .supervisor
                .request("connect_tools", Value::Null, Duration::from_secs(20))
                .map_err(|e| e.message),
        )
    }
}

fn tools_answer(answer: Result<Value, String>) -> Result<(), r#move::ToolsFailed> {
    answer
        .map_err(|say| r#move::ToolsFailed { say, install: false })
        .and_then(|v| tools_all_ok(&v, shared_copy_blocked()))
}

fn tools_all_ok(v: &Value, blocked: bool) -> Result<(), r#move::ToolsFailed> {
    let results = v.get("results").and_then(Value::as_array).filter(|r| !r.is_empty());
    let Some(results) = results else {
        return Err(r#move::ToolsFailed {
            say: format!("Baoboo couldn't find Claude Code or Codex. 1. Install Claude Code from https://claude.com/claude-code. 2. Open Terminal, type claude, press Return and sign in. 3. Quit Baoboo and open it again. Still stuck? Email {SUPPORT_EMAIL}."),
            install: false,
        });
    };
    let name = |x: &Value| match x.get("app").and_then(Value::as_str) {
        Some("claude-code") => "Claude Code".to_string(),
        Some("codex") => "Codex".to_string(),
        Some(o) => o.to_string(),
        None => "a tool".to_string(),
    };
    let failures: Vec<&Value> = results.iter().filter(|x| x.get("ok").and_then(Value::as_bool) != Some(true)).collect();
    if failures.is_empty() {
        return Ok(());
    }
    let (inst, other): (Vec<&Value>, Vec<&Value>) =
        failures.iter().partition(|x| x.get("reason").and_then(Value::as_str) == Some("install"));
    let join = |v: &[&Value]| v.iter().map(|x| name(x)).collect::<Vec<_>>().join(" and ");
    let mut say = Vec::new();
    let mut install = false;
    if !inst.is_empty() {
        if blocked {
            say.push(format!("Baoboo couldn't set up {}. Ask whoever manages this Mac to check the copy in Applications.", join(&inst)));
        } else {
            install = true;
            say.push(format!("Baoboo couldn't set up {}. Choose Copy install command. Baoboo will quit. Open Terminal, paste the command and press Return. {INSTALL_REFUSED_HELP}", join(&inst)));
        }
    }
    if !other.is_empty() {
        say.push(format!("Baoboo couldn't set up {}. Quit Baoboo and open it again. Still stuck? Email {SUPPORT_EMAIL}.", join(&other)));
    }
    Err(r#move::ToolsFailed { say: say.join(" "), install })
}

const INSTALL_REFUSED_HELP: &str = "If Terminal says it can't replace Baoboo in Applications, ask whoever manages this Mac for help. Still stuck? Email info@heybaoboo.com.";

fn shared_copy_blocked() -> bool {
    use std::os::unix::fs::MetadataExt;
    let app = Path::new("/Applications/Baoboo.app");
    let me = crate::home::user_id();
    let Ok(m) = std::fs::symlink_metadata(app) else { return false };
    if m.file_type().is_symlink() || m.uid() != me {
        return true;
    }
    match std::fs::symlink_metadata(app.join("Contents")) {
        Ok(c) => c.file_type().is_symlink() || c.uid() != me,
        Err(_) => false,
    }
}

fn dista_refused(set: Option<String>) -> Option<String> {
    static REFUSED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    let mut g = REFUSED.lock().unwrap_or_else(|e| e.into_inner());
    if set.is_some() {
        *g = set;
    }
    g.clone()
}

async fn dista_refused_notice(app: &AppHandle, version: &str, earlier: bool) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let base = app.state::<AppState>().host.install_base();
    let url = update::release_url(base.as_deref());
    let latest = update::fetch_mac_release_patient(&files::client(), &url, &update::release_keys(), &update::QUIET_RETRY_WAITS_MS).await;
    let current = app.package_info().version.to_string();
    let (msg, button) = update::refused_offer(version, earlier, &current, latest.as_ref(), base.as_deref());
    match button {
        Some(b) => dista_offer(app, msg, b).await,
        None => {
            let tell = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                tell.dialog()
                    .message(msg)
                    .title("Baoboo updates")
                    .kind(MessageDialogKind::Error)
                    .buttons(MessageDialogButtons::Ok)
                    .blocking_show();
            })
            .await;
        }
    }
}

async fn dista_offer(app: &AppHandle, msg: String, button: update::UpdateButton) {
    dista_offer_titled(app, "Baoboo updates", msg, button).await
}

async fn dista_offer_titled(app: &AppHandle, title: &'static str, msg: String, button: update::UpdateButton) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let ask = app.clone();
    let label = button.label();
    let yes = tauri::async_runtime::spawn_blocking(move || {
        ask.dialog()
            .message(msg)
            .title(title)
            .buttons(MessageDialogButtons::OkCancelCustom(
                label.into(),
                "Later".into(),
            ))
            .blocking_show()
    })
    .await
    .unwrap_or(false);
    if !yes {
        return;
    }
    let host = app.state::<AppState>().host.clone();
    let done = update::press(
        &button,
        |url| open_in_browser(&host, url).map_err(|e| e.to_string()),
        |cmd| update::copy_with(Path::new("/usr/bin/pbcopy"), &[], cmd),
    );
    match done {
        Ok(()) => app.exit(0),
        Err(e) => {
            log::warn!("update button failed: {e}");
            let tell = app.clone();
            let msg = update::press_failed(&button);
            let _ = tauri::async_runtime::spawn_blocking(move || {
                tell.dialog()
                    .message(msg)
                    .title(title)
                    .kind(MessageDialogKind::Error)
                    .buttons(MessageDialogButtons::Ok)
                    .blocking_show();
            })
            .await;
        }
    }
}

enum DistaUpdateError {
    NotChecked(String),
    Download(String),
    Install(String),
}

fn announce_update_start(app: &AppHandle, version: &str) {
    if let Some(t) = app.tray_by_id("main") {
        let _ = t.set_tooltip(Some("Baoboo: updating…"));
    }
    if let Err(e) = show_notice(app, "Baoboo updates", Some(&update_start_text(version)), None, None) {
        log::warn!("update notice not shown: {}", e.message);
    }
}
fn update_offer_text(version: &str) -> String {
    format!("Baoboo {version} is available. Install it now? Baoboo will restart. The background helper can keep running.")
}
fn update_start_text(version: &str) -> String {
    format!("Downloading Baoboo {version}. It will restart on its own when it is ready.")
}

const DOWNLOAD_STALL_MS: u64 = 120_000;
fn download_stalled(last_progress_ms: u64, now_ms: u64) -> bool {
    now_ms.saturating_sub(last_progress_ms) >= DOWNLOAD_STALL_MS
}
async fn download_watched(u: &tauri_plugin_updater::Update) -> Result<Vec<u8>, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    let last = Arc::new(AtomicU64::new(now_ms()));
    let seen = last.clone();
    let dl = u.download(move |_, _| seen.store(now_ms(), Ordering::Relaxed), || {});
    tokio::pin!(dl);
    loop {
        tokio::select! {
            r = &mut dl => return r.map_err(|e| e.to_string()),
            _ = tokio::time::sleep(Duration::from_secs(5)) => {
                if download_stalled(last.load(Ordering::Relaxed), now_ms()) {
                    return Err("the download made no progress".into());
                }
            }
        }
    }
}

async fn dista_download_checked(
    app: &AppHandle,
    u: &tauri_plugin_updater::Update,
) -> Result<(), DistaUpdateError> {
    let bytes = download_watched(u).await.map_err(DistaUpdateError::Download)?;
    u.verify(&bytes)
        .map_err(|e| DistaUpdateError::NotChecked(e.to_string()))?;
    if cfg!(target_os = "macos") {
        let host = app.state::<AppState>().host.clone();
        let bytes = bytes.clone();
        let announced = u.version.clone();
        let current = app.package_info().version.to_string();
        tauri::async_runtime::spawn_blocking(move || {
            let bundle = host.bundle().ok_or("this copy is not an app bundle")?;
            let team = update::own_team(&bundle).ok_or("this copy has no Team ID")?;
            let work = Path::new(host.home())
                .join("Library/Caches")
                .join(home::BUNDLE_ID)
                .join(format!("update-check-{}-{}", std::process::id(), now_ms()));
            let _ = std::fs::create_dir_all(work.parent().unwrap_or(Path::new("/")));
            update::check_update_archive(&bytes, &work, &team, home::BUNDLE_ID, &announced, &current)
        })
        .await
        .map_err(|e| DistaUpdateError::NotChecked(e.to_string()))?
        .map_err(DistaUpdateError::NotChecked)?;
    }
    let host = app.state::<AppState>().host.clone();
    let bundle = host.bundle();
    let before = bundle.as_deref().and_then(update::folder_id);
    u.install(&bytes)
        .map_err(|e| DistaUpdateError::Install(e.to_string()))?;
    if let (Some(bundle), Some(before)) = (bundle, before) {
        match (host.install_record(), update::folder_id(&bundle), bundle.to_str()) {
            (Some(record), Some(after), Some(path)) => {
                if let Err(e) = update::follow_update(&record, path, &before, &after) {
                    log::warn!("the install record did not follow the update: {e}");
                }
            }
            _ => log::warn!("the install record did not follow the update: the new app folder could not be read"),
        }
    }
    Ok(())
}

fn title_for(state: &str) -> Option<&'static str> {
    match state {
        "starting" | "backoff" => Some("Baoboo (connecting\u{2026})"),
        "running" => Some("Baoboo"),
        _ => None,
    }
}

fn apply_title(app: &AppHandle, state: &str) {
    if let (Some(t), Some(w)) = (title_for(state), app.get_webview_window("main")) {
        let _ = w.set_title(t);
    }
}

#[tauri::command]
fn sidecar_state(state: State<'_, AppState>) -> Value {
    json!(state.supervisor.state())
}

#[tauri::command]
async fn file_save(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    filename: String,
    kind: files::DownloadKind,
) -> Result<String, CmdError> {
    let id = files::DownloadId::parse(&id)
        .map_err(|_| CmdError::new("invalid_args", "Expected a Baoboo file or export ID."))?;
    let token = keychain_call(&state, |secrets| secrets.get()).await?;
    let directory = app.path().download_dir().map_err(|_| {
        CmdError::new(
            "downloads_unavailable",
            "Baoboo couldn't find your Downloads folder.",
        )
    })?;
    files::save(
        &state.download_http,
        &state.api_origin,
        token.as_deref(),
        &id,
        kind,
        &filename,
        &directory,
        false,
    )
    .await
    .map_err(|e| CmdError::new(e.code(), "Baoboo couldn't save the download."))
}

fn serve_file(
    app: AppHandle,
    uri: String,
    range: Option<(u64, Option<u64>)>,
    responder: tauri::UriSchemeResponder,
) {
    use tauri::http::Response;
    tauri::async_runtime::spawn(async move {
        let reply = |status: u16, ct: &str, body: Vec<u8>| {
            Response::builder()
                .status(status)
                .header("Content-Type", ct)
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header("Cache-Control", files::CACHE_CONTROL)
                .body(body)
                .expect("response")
        };
        if let Some(range) = range {
            let result = async {
                let f = files::parse_request(&uri)?;
                let st = app.state::<AppState>();
                let secrets = st.secrets.clone();
                let token = tauri::async_runtime::spawn_blocking(move || secrets.get())
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .flatten();
                files::fetch_range(&st.http, &st.api_origin, token.as_deref(), &f, range, false).await
            }
            .await;
            match result {
                Ok(got) => {
                    let mut r = Response::builder()
                        .status(got.status)
                        .header("Content-Type", got.content_type)
                        .header("Accept-Ranges", "bytes")
                        .header("X-Content-Type-Options", "nosniff")
                        .header("Content-Security-Policy", "default-src 'none'; sandbox")
                        .header("Cache-Control", files::CACHE_CONTROL);
                    if let Some(cr) = got.content_range {
                        r = r.header("Content-Range", cr);
                    }
                    responder.respond(r.body(got.bytes).expect("response"));
                }
                Err(e) => responder.respond(reply(e.status(), "text/plain", Vec::new())),
            }
            return;
        }
        let result = async {
            let f = files::parse_request(&uri)?;
            let st = app.state::<AppState>();
            if let Some(hit) = st.previews.get(&f) {
                return Ok(hit);
            }
            let gen = st.previews.generation();
            let secrets = st.secrets.clone();
            let token = tauri::async_runtime::spawn_blocking(move || secrets.get())
                .await
                .ok()
                .and_then(|r| r.ok())
                .flatten();
            let got = files::fetch(&st.http, &st.api_origin, token.as_deref(), &f, false).await?;
            st.previews.put(gen, &f, got.clone());
            Ok::<_, files::FileError>(got)
        }
        .await;
        match result {
            Ok(f) => responder.respond(reply(200, f.content_type, f.bytes.to_vec())),
            Err(e) => responder.respond(reply(e.status(), "text/plain", Vec::new())),
        }
    });
}

const REMOVE_HOME_PATH: &str = "\"$HOME/Library/Application Support/com.heybaoboo.install/install-macos.sh\"";
fn remove_line(saved: &Path) -> Option<String> {
    saved.is_file().then(|| format!("To remove Baoboo, run this in Terminal: sh {REMOVE_HOME_PATH} --uninstall"))
}

fn build_app_menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::MenuItemKind;
    let menu = Menu::default(app)?;
    let item = MenuItem::with_id(
        app,
        "check-updates",
        "Check for Updates\u{2026}",
        true,
        None::<&str>,
    )?;
    if let Some(MenuItemKind::Submenu(first)) = menu.items()?.into_iter().next() {
        first.insert(&item, 1)?;
        if let Some(last) = first.items()?.pop() {
            if let MenuItemKind::Predefined(p) = &last {
                if p.text().map(|t| t.starts_with("Quit")).unwrap_or(false) {
                    first.remove(&last)?;
                }
            }
        }
        let quit_app = MenuItem::with_id(app, "quit-app", MENU_QUIT, true, Some("CmdOrCtrl+Q"))?;
        first.append(&quit_app)?;
        app.manage(AppMenuQuit(quit_app));
        if let Some(line) = app
            .try_state::<AppState>()
            .and_then(|st| remove_line(&st.host.saved_installer()))
        {
            first.insert(&MenuItem::with_id(app, "remove-howto", line, false, None::<&str>)?, 2)?;
        }
    }
    app.set_menu(menu)?;
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let launch_at_login = app.autolaunch().is_enabled().unwrap_or(false);
    let status = MenuItem::with_id(app, "status", STATUS_CONNECTING, false, None::<&str>)?;
    let retry = MenuItem::with_id(app, "retry", TRAY_TRY_AGAIN, false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Baoboo", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Take my AIs offline", true, None::<&str>) ?;
    let login = CheckMenuItem::with_id(
        app,
        "login",
        "Launch at login",
        true,
        launch_at_login,
        None::<&str>,
    )?;
    let update = MenuItem::with_id(app, "update", UPDATE_ITEM, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", QUIT_APP, true, None::<&str>)?;
    let quit_offline_item = MenuItem::with_id(app, "quit_offline", QUIT_OFFLINE, true, None::<&str>)?;
    let sep = |a: &AppHandle| PredefinedMenuItem::separator(a);
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &retry,
            &sep(app)?,
            &open,
            &pause,
            &sep(app)?,
            &login,
            &update,
            &sep(app)?,
            &quit,
            &quit_offline_item,
        ],
    )?;
    let login_item = login.clone();
    let login_item_for_page = login.clone();
    let icon = TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(include_bytes!("../icons/32x32.png"))?)
        .icon_as_template(false)
        .tooltip("Baoboo")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "pause" => toggle_pause(app.clone()),
            "retry" => app.state::<AppState>().supervisor.retry_now(),
            "login" => {
                let al = app.autolaunch();
                let r = if al.is_enabled().unwrap_or(false) {
                    al.disable()
                } else {
                    al.enable()
                };
                if let Err(e) = r {
                    log::warn!("launch-at-login toggle failed: {e}");
                    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                    app.dialog()
                        .message("Baoboo couldn't change Launch at login. macOS may have blocked it. Check System Settings > General > Login Items & Extensions.")
                        .title("Baoboo")
                        .kind(MessageDialogKind::Warning)
                        .show(|_| {});
                }
                let _ = login_item.set_checked(al.is_enabled().unwrap_or(false));
            }
            "update" => check_for_updates(app.clone()),
            "quit" => app.exit(0),
            "quit_offline" => quit_offline(app.clone()),
            _ => {}
        })
        .build(app)?;
    app.manage(TrayParts {
        icon,
        status,
        pause,
        retry,
        login: login_item_for_page,
        update,
        quit,
        quit_offline: quit_offline_item,
    });
    Ok(())
}

fn resolve_spec(app: &AppHandle, host: &HostContext) -> Result<SidecarSpec, String> {
    let (node, script, sqlite) = match (host.packaged_node(), app.path().resource_dir()) {
        (Some(node), Ok(res)) if res.join("sidecar/main.mjs").exists() => (
            node,
            res.join("sidecar/main.mjs"),
            res.join("sidecar/better_sqlite3.node"),
        ),
        #[cfg(not(any(debug_assertions, feature = "test-hooks")))]
        _ => return Err("the app's background program is missing from its bundle".into()),
        #[cfg(any(debug_assertions, feature = "test-hooks"))]
        _ => {
            let dist = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist");
            (
                host.dev_node(),
                dist.join("sidecar/main.mjs"),
                dist.join("sidecar/better_sqlite3.node"),
            )
        }
    };
    Ok(SidecarSpec {
        node,
        script,
        sqlite_native: sqlite,
        env: host.sidecar_env(),
        strip_code_env: host.sidecar_strips_code_env(),
    })
}

pub fn run() {
    startup::mark("main_start");
    let host = Arc::new(HostContext::from_process());
    let smoke = Smoke::from_out_path(host.var("BAOBOO_SMOKE_OUT")).map(Arc::new);
    let smoke_for_title = smoke.clone();

    let multi_instance =
        cfg!(feature = "test-hooks") && smoke.is_some() && host.has_var("BAOBOO_MULTI_INSTANCE");
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let first: Option<std::os::unix::net::UnixListener> = if multi_instance {
        None
    } else {
        match instance::socket_under(Path::new(host.home())).and_then(|s| Ok((instance::claim(&s)?, s))) {
            Ok((instance::Claim::Handed, _)) => std::process::exit(0),
            Ok((instance::Claim::First(l), s)) => {
                let _ = INSTANCE_SOCKET.set(s);
                Some(l)
            }
            Err(e) => {
                log::warn!("single instance unavailable, starting anyway: {e}");
                None
            }
        }
    };
    #[cfg(not(target_os = "macos"))]
    let builder = if multi_instance {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
    };
    let app = home::with_system_plugins(builder)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .append_invoke_initialization_script("globalThis.__BAOBOO_FILE_SAVE__ = true;")
        .register_asynchronous_uri_scheme_protocol(files::SCHEME, |ctx, request, responder| {
            serve_file(
                ctx.app_handle().clone(),
                request.uri().to_string(),
                request
                    .headers()
                    .get("range")
                    .and_then(|v| v.to_str().ok())
                    .and_then(files::parse_range),
                responder,
            )
        })
        .invoke_handler(tauri::generate_handler![
            daemon_status,
            daemon_list_agents,
            daemon_replace_older,
            daemon_ack_update,
            daemon_stop_others,
            daemon_remove_ended,
            daemon_start_pairing,
            daemon_connect_tools,
            daemon_disconnect_tools,
            daemon_pause,
            daemon_resume,
            sidecar_state,
            auth_begin_system_browser,
            auth_cancel,
            auth_interrupted,
            auth_take_callback,
            auth_token_get,
            auth_token_set,
            auth_token_clear,
            owner_device_info,
            owner_device_retire,
            owner_sign_turn,
            owner_sign_register,
            owner_sign_permission,
            desktop_notify,
            desktop_launch_at_login,
            desktop_notify_permission,
            desktop_open_notification_settings,
            file_save,
            auth_test_sign_in
        ])
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "check-updates" {
                check_for_updates(app.clone());
            }
            if event.id().as_ref() == "quit-app" {
                quit_with_notice(app);
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                let app = window.app_handle();
                let flag = app.state::<AppState>().host.first_close_flag(app.state::<AppState>().smoke.is_some());
                if !told_before(&flag) {
                    let h = app.clone();
                    std::thread::spawn(move || {
                        if tell(&h, closed_notice(ais_are_paused_now()), false, true) {
                            mark_told(&flag);
                        }
                    });
                }
            }
        })
        .on_page_load(|_w, payload| match payload.event() {
            tauri::webview::PageLoadEvent::Started => startup::mark("page_load_started"),
            tauri::webview::PageLoadEvent::Finished => startup::mark("page_load_finished"),
        })
        .setup(move |app| {
            startup::logger_ready();
            startup::mark("setup_begin");
            let handle = app.handle().clone();
            {
                use tauri_plugin_notification::NotificationExt;
                let h = handle.clone();
                if let Err(e) = app.notification().on_action(move |a| on_notice_action(&h, a)) {
                    log::warn!("notification click handler: {e}");
                }
            }
            #[cfg(target_os = "macos")]
            if let Some(l) = first {
                let h = handle.clone();
                instance::serve(l, move || show_main(&h));
            }
            let dista_other = match dista_placement(&host, smoke.is_some()) {
                DistaPlacement::Move { bundle, eject } => {
                    dista_ask_move(handle.clone(), bundle, eject, host.clone());
                    return Ok(());
                }
                DistaPlacement::Twice { bundle, other } => Some((bundle, other)),
                DistaPlacement::Fine => None,
            };
            let spec = resolve_spec(&handle, &host)?;
            log::info!("sidecar: {} {}", spec.node.display(), spec.script.display());
            let ev_handle = handle.clone();
            let supervisor = Arc::new(Supervisor::start(
                spec,
                BackoffPolicy::default(),
                move |name, data| {
                    if supervisor::is_stopping() {
                        return;
                    }
                    if name == "ready" {
                        startup::mark("sidecar_ready");
                    }
                    let h = ev_handle.clone();
                    let name = name.to_string();
                    std::thread::spawn(move || match name.as_str() {
                        "sidecar_state" => {
                            if let Some(s) = data.as_str() {
                                apply_title(&h, s);
                            }
                            let _ = h.emit("baoboo:sidecar-state", data);
                        }
                        "status" => {
                            refresh_tray(&h, Some(&data));
                            let st = h.state::<AppState>();
                            if let Ok(v) = tauri::async_runtime::block_on(page_viewer(&st)) {
                                let sup = st.supervisor.clone();
                                if let Ok(s) = sup.request("status", v.args(false), Duration::from_secs(5)) {
                                    let _ = h.emit("baoboo:status", s);
                                }
                            }
                        }
                        "pair_progress" => {
                            let _ = h.emit("baoboo:pair-progress", data);
                        }
                        "ready" => {
                            let sup = h.state::<AppState>().supervisor.clone();
                            if let Ok(s) =
                                sup.request("status", Value::Null, Duration::from_secs(5))
                            {
                                refresh_tray(&h, Some(&s));
                            }
                        }
                        _ => {}
                    });
                },
            ));
            startup::mark("sidecar_spawn_requested");
            app.manage(AppState {
                host: host.clone(),
                pairing: confirm::PairGate::default(),
                supervisor,
                auth: AuthState::with_marker(host.signin_marker(smoke.is_some())),
                secrets: session_store(&host, smoke.is_some()),
                owner_key: owner_key_store(&host, smoke.is_some()),
                previews: files::PreviewCache::default(),
                http: files::client(),
                download_http: files::download_client(),
                api_origin: api_origin(&host),
                smoke: smoke.clone(),
                viewer: viewer::ViewerCache::default(),
            });

            let hidden = host.has_arg("--hidden");
            let mut wb = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Baoboo (connecting\u{2026})")
                .inner_size(1100.0, 760.0)
                .min_inner_size(720.0, 520.0)
                .center()
                .disable_drag_drop_handler()
                .visible(!hidden);
            {
                let host_nav = host.clone();
                let host_new = host.clone();
                wb = wb
                    .on_navigation(move |u| {
                        if links::may_navigate(u) {
                            return true;
                        }
                        open_link(&host_nav, u);
                        false
                    })
                    .on_new_window(move |u, _features| {
                        open_link(&host_new, &u);
                        tauri::webview::NewWindowResponse::Deny
                    });
            }
            if multi_instance {
                use sha2::{Digest, Sha256};
                let tag = host.var("BAOBOO_MULTI_INSTANCE").unwrap_or_default();
                let mut id = [0u8; 16];
                id.copy_from_slice(&Sha256::digest(tag.as_bytes())[..16]);
                wb = wb.data_store_identifier(id);
            }
            if let Some(s) = smoke_for_title.clone() {
                wb = wb
                    .initialization_script(smoke::INIT_SCRIPT)
                    .on_document_title_changed(move |_w, title| {
                        s.set("title", json!(title));
                    });
            }
            wb.build()?;
            startup::mark("window_built");
            {
                let st = handle.state::<AppState>().supervisor.state();
                apply_title(
                    &handle,
                    &serde_json::to_value(st)
                        .ok()
                        .and_then(|v| v.as_str().map(String::from))
                        .unwrap_or_default(),
                );
            }
            build_app_menu(&handle)?;
            build_tray(&handle)?;
            startup::mark("tray_built");
            if smoke.is_none() {
                start_quiet_update_checks(handle.clone());
            }
            if let Some((bundle, other)) = dista_other {
                dista_ask_keep(handle.clone(), bundle, other);
            }

            use tauri_plugin_deep_link::DeepLinkExt;
            let dl_handle = handle.clone();
            app.deep_link().on_open_url(move |event| {
                for u in event.urls() {
                    handle_deep_link(&dl_handle, u.as_str());
                }
            });

            let poll = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(3));
                let sup = poll.state::<AppState>().supervisor.clone();
                let status = sup
                    .request("status", Value::Null, Duration::from_secs(3))
                    .ok();
                refresh_tray(&poll, status.as_ref());
            });

            if let Some(s) = app.state::<AppState>().smoke.clone() {
                let h = handle.clone();
                std::thread::spawn(move || {
                    let sup = h.state::<AppState>().supervisor.clone();
                    let mut recorded = false;
                    loop {
                        std::thread::sleep(Duration::from_millis(250));
                        s.set("timeline", startup::marks_json());
                        if !recorded && sup.state() == SidecarState::Running {
                            if let Ok(st) =
                                sup.request("status", Value::Null, Duration::from_secs(5))
                            {
                                s.set("sidecar_status", st);
                                recorded = true;
                            }
                        }
                        if s.quit_requested() {
                            h.exit(0);
                            return;
                        }
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Baoboo");

    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        RunEvent::ExitRequested { api, code, .. } => {
            let already = code.is_none() && quit_begin();
            if exit_plan(code, already) == ExitPlan::TellThenGo {
                api.prevent_exit();
                quit_from_system(app);
            }
        }
        RunEvent::Exit => {
            if let Some(state) = app.try_state::<AppState>() {
                state.supervisor.stop();
            }
            release_instance();
        }
        _ => {}
    });
}

static INSTANCE_SOCKET: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

fn release_instance() {
    #[cfg(unix)]
    if let Some(s) = INSTANCE_SOCKET.get() {
        instance::release(s);
    }
}

#[cfg(test)]
mod test_file_cache {
    #[test]
    fn file_answers_are_never_cached() {
        assert_eq!(crate::files::CACHE_CONTROL, "no-store");
        let src = include_str!("lib.rs");
        let sent: Vec<&str> = src.lines().filter(|l| l.contains(".header(\"Cache-Control\"")).collect();
        assert_eq!(sent.len(), 2, "{sent:?}");
        assert!(sent.iter().all(|l| l.contains("files::CACHE_CONTROL")), "{sent:?}");
        assert!(!src.contains(&["max", "-age"].concat()));
    }
}

#[cfg(test)]
mod test_status_words {
    use super::*;

    #[test]
    fn tray_reports_connecting_until_the_helper_knows_the_ais_are_offline() {
        use SidecarState::*;
        for s in [Starting, Backoff] {
            assert_eq!(tray_status(s, None).0, STATUS_CONNECTING);
        }
        let connecting = json!({"state": "offline", "agents": [{"state": "connecting"}]});
        assert_eq!(tray_status(Running, Some(&connecting)).0, STATUS_CONNECTING);
        let offline = json!({"state": "offline", "agents": [{"state": "offline"}]});
        assert_eq!(tray_status(Running, Some(&offline)).0, "Status: Offline. Open Baoboo to check your AIs.");
        let older = json!({"state":"offline","paused":false,"agents":[],"older_program":true});
        assert_eq!(tray_status(Running, Some(&older)).0, STATUS_OLDER_PROGRAM);
        let older_paused = json!({"state":"paused","paused":true,"agents":[],"older_program":true});
        assert_eq!(tray_status(Running, Some(&older_paused)).0, STATUS_PAUSED);
        for s in [Stopped, Running] {
            assert_eq!(tray_status(s, None).0, "Status: Can't check your AIs. Quit Baoboo and open it again.");
        }
        let not_started = json!({"state": "offline", "background_start_failed": true, "agents": [{"state": "connecting"}]});
        assert_eq!(tray_status(Running, Some(&not_started)).0, STATUS_NOT_STARTED);
        let refused = json!({"state": "offline", "background_refused": "protocol", "agents": [{"state": "connecting"}]});
        assert_eq!(tray_status(Running, Some(&refused)).0, "Status: Can't check your AIs. Restart this computer, then open Baoboo. Still stuck? Turn Baoboo on in System Settings > General > Login Items & Extensions.");
        let other = json!({"state": "offline", "background_refused": "protocol", "background_refused_other_copy": true, "agents": [{"state": "connecting"}]});
        assert_eq!(
            tray_status(Running, Some(&other)).0,
            "Status: Another copy of Baoboo is running in the background. Open that copy to check your AIs."
        );
        let paused_refused = json!({"state": "paused", "background_refused": "protocol", "agents": [{"state": "paused"}]});
        assert_eq!(tray_status(Running, Some(&paused_refused)).0, STATUS_PAUSED);
        assert_eq!(title_for("starting"), Some("Baoboo (connecting…)"));
        assert_eq!(title_for("failed"), None);
        assert!(!keeps_trying(SidecarState::Backoff, 2));
        assert!(keeps_trying(SidecarState::Backoff, 3));
        assert!(keeps_trying(SidecarState::Backoff, u32::MAX));
        for s in [SidecarState::Starting, SidecarState::Running, SidecarState::Stopped] {
            assert!(!keeps_trying(s, 10));
        }
        assert!(STATUS_RETRYING.chars().count() <= 120);
        assert!(STATUS_RETRYING.contains("Try again") && !STATUS_RETRYING.contains("Quit"));
    }

    #[test]
    fn tray_names_pause_resume_and_both_ways_to_quit() {
        let paused = json!({"state": "paused", "paused": true});
        assert_eq!(tray_status(SidecarState::Running, Some(&paused)).0, STATUS_PAUSED);
        assert!(ais_paused(&paused));
        let st = tray_status(SidecarState::Running, Some(&paused)).0.to_lowercase();
        assert!(!st.contains("paus") && !st.contains("resume"), "{st}");
        assert_eq!(PAUSE_AIS, "Take my AIs offline");
        assert_eq!(RESUME_AIS, "Bring my AIs back online");
        assert_eq!(QUIT_APP, "Quit Baoboo (leave background AIs running)");
        assert!(QUIT_OFFLINE_FAILED.contains(QUIT_OFFLINE));
    }

    #[test]
    fn connect_tools_counts_only_when_every_tool_is_ok() {
        assert!(tools_all_ok(&json!({"results": [{"ok": true}, {"ok": true}]}), false).is_ok());
        assert!(tools_all_ok(&json!({"results": [{"ok": true}, {"ok": false}]}), false).is_err());
        assert!(tools_all_ok(&json!({"results": []}), false).is_err());
        assert!(tools_all_ok(&json!({}), false).is_err());
        let e = tools_all_ok(&json!({"results": [{"app": "codex", "ok": false}]}), false).unwrap_err();
        assert_eq!(e.say, "Baoboo couldn't set up Codex. Quit Baoboo and open it again. Still stuck? Email info@heybaoboo.com.");
        assert!(!e.install);
        let e = tools_all_ok(&json!({"results": [{"app": "codex", "ok": false, "reason": "install"}]}), false).unwrap_err();
        assert_eq!(e.say, "Baoboo couldn't set up Codex. Choose Copy install command. Baoboo will quit. Open Terminal, paste the command and press Return. If Terminal says it can't replace Baoboo in Applications, ask whoever manages this Mac for help. Still stuck? Email info@heybaoboo.com.");
        assert!(e.install);
        let e = tools_all_ok(&json!({"results": [{"app": "claude-code", "ok": false, "reason": "settings"}]}), false).unwrap_err();
        assert!(!e.install && !e.say.contains("change them") && !e.say.contains("Terminal"));
        let e = tools_all_ok(&json!({"results": [{"app": "codex", "ok": false, "reason": "settings"}, {"app": "claude-code", "ok": false, "reason": "install"}]}), false).unwrap_err();
        assert!(e.install);
        assert!(e.say.starts_with("Baoboo couldn't set up Claude Code. Choose Copy install command."));
        assert!(e.say.contains("Baoboo couldn't set up Codex. Quit Baoboo and open it again. Still stuck? Email info@heybaoboo.com."));
        let e = tools_all_ok(&json!({"results": [{"app": "codex", "ok": false, "reason": "install"}]}), true).unwrap_err();
        assert_eq!(e.say, "Baoboo couldn't set up Codex. Ask whoever manages this Mac to check the copy in Applications.");
        assert!(!e.install);
        let e = tools_all_ok(&json!({"results": [{"app": "codex", "ok": false, "reason": "settings"}, {"app": "claude-code", "ok": false, "reason": "install"}]}), true).unwrap_err();
        assert_eq!(e.say, "Baoboo couldn't set up Claude Code. Ask whoever manages this Mac to check the copy in Applications. Baoboo couldn't set up Codex. Quit Baoboo and open it again. Still stuck? Email info@heybaoboo.com.");
        assert!(!e.install);
        let e = tools_all_ok(&json!({}), false).unwrap_err();
        assert!(e.say.contains("Quit Baoboo and open it again.") && !e.install);
        assert!(e.say.contains("claude.com/claude-code") && e.say.contains("type claude") && e.say.contains("sign in"));
        assert!(tools_answer(Err("timeout".into())).is_err());
        assert!(tools_answer(Ok(json!({"results": [{"ok": false}]}))).is_err());
        assert!(tools_answer(Ok(json!({"results": []}))).is_err());
        assert!(tools_answer(Ok(json!({"results": [{"ok": true}]}))).is_ok());
    }

    #[test]
    fn the_update_check_answers_a_second_click_while_work_is_in_progress() {
        assert_eq!(UPDATE_CHECK_BUSY, "Baoboo is still working on your last update check.");
        assert!(UPDATE_CHECK_FAILED.contains("Choose Check for Updates… again"));
    }

    #[test]
    fn a_stop_is_pushed_once_and_only_for_a_stop() {
        use SidecarState::*;
        let updated = json!({"state":"offline","agents":[{"state":"offline","update_needed":"client_too_old"}]});
        assert_eq!(stopped_notice(Running, Some(&updated), 0), Some(STATUS_UPDATE_NEEDED));
        let not_started = json!({"state":"offline","background_start_failed":true,"agents":[]});
        assert_eq!(stopped_notice(Running, Some(&not_started), 0), Some(STATUS_NOT_STARTED));
        let refused = json!({"state":"offline","background_refused":"other","agents":[]});
        assert_eq!(stopped_notice(Running, Some(&refused), 0), Some(STATUS_REFUSED));
        let other = json!({"state":"offline","background_refused":"other","background_refused_other_copy":true,"agents":[]});
        assert_eq!(stopped_notice(Running, Some(&other), 0), Some(STATUS_REFUSED_OTHER_COPY));
        assert_eq!(stopped_notice(Stopped, None, 0), None);
        assert_eq!(stopped_notice(Backoff, None, 0), None);
        assert_eq!(stopped_notice(Running, None, 1), None);
        assert_eq!(stopped_notice(Running, None, 2), None);
        assert_eq!(stopped_notice(Running, None, 3), Some(STATUS_UNREACHABLE));
        assert_eq!(stopped_notice(Starting, None, 0), None);
        assert_eq!(stopped_notice(Backoff, None, 0), None);
        assert_eq!(stopped_notice(Stopped, None, 0), None);
        for st in [
            json!({"state":"online","agents":[]}),
            json!({"state":"paused","agents":[]}),
            json!({"state":"unpaired","agents":[]}),
            json!({"state":"offline","agents":[{"state":"connecting"}]}),
        ] {
            assert_eq!(stopped_notice(Running, Some(&st), 0), None, "{st}");
        }
    }

    #[test]
    fn texts_say_what_is_true() {
        assert_eq!(STATUS_PAUSED, "Status: Your AIs are offline. Choose Bring my AIs back online.");
        assert!(!STATUS_PAUSED.contains("Bring online"));
        assert!(QUIT_APP.contains("leave background AIs running"));
        assert!(QUIT_OFFLINE.starts_with("Quit Baoboo and take my AIs offline"));
        assert!(QUIT_OFFLINE.contains("restart at login"));
        assert!(QUIT_OFFLINE_FAILED.contains(QUIT_OFFLINE));
        assert!(CLOSED_NOTICE.contains("leaves Baoboo in the menu bar"));
    }

    #[test]
    fn keysrel_quit_and_close_lines_are_short_and_true() {
        assert!(QUIT_NOTICE.contains("Baoboo quit.") && QUIT_NOTICE.contains("take your AIs offline"));
        assert!(CLOSED_NOTICE.contains("leaves Baoboo in the menu bar") && CLOSED_NOTICE.contains("manage your AIs"));
        assert!(QUIT_NOTICE.chars().count() <= 120 && CLOSED_NOTICE.chars().count() <= 120);
        let src = include_str!("lib.rs");
        assert!(src.contains("\"quit-app\", MENU_QUIT, true, Some(\"CmdOrCtrl+Q\")"));
        assert!(src.contains("quit_with_notice(app); // KEYSREL"));
    }

    #[test]
    fn notices_follow_the_pause() {
        assert_eq!(closed_notice(false), CLOSED_NOTICE);
        assert_eq!(quit_notice(false), QUIT_NOTICE);
        for t in [CLOSED_NOTICE_PAUSED, QUIT_NOTICE_PAUSED, MENU_QUIT_PAUSED, QUIT_APP_PAUSED] {
            assert!(t.contains("offline") && !t.contains("stay online"), "{t}");
        }
        assert_eq!(closed_notice(true), CLOSED_NOTICE_PAUSED);
        assert_eq!(quit_notice(true), QUIT_NOTICE_PAUSED);
        assert!(QUIT_NOTICE_PAUSED.chars().count() <= 120 && CLOSED_NOTICE_PAUSED.chars().count() <= 120);
        assert_eq!(quit_app_label(true), QUIT_APP_PAUSED);
        assert_eq!(menu_quit_label(false), MENU_QUIT);
        for t in [STATUS_PAUSING, STATUS_FINISHING, CLOSED_NOTICE_PAUSED, QUIT_NOTICE_PAUSED] {
            for rev in ["dnib", "retsor", "nomead", "ekaw"] {
                let w: String = rev.chars().rev().collect();
                assert!(!t.to_lowercase().contains(&w), "{t}");
            }
        }
    }

    #[test]
    fn a_deep_link_focuses_only_for_an_accepted_sign_in() {
        assert!(deep_link_may_focus(true, true));
        assert!(!deep_link_may_focus(true, false));
        assert!(!deep_link_may_focus(false, true));
        assert!(!deep_link_may_focus(false, false));
    }

    #[test]
    fn the_exit_plan_tells_only_a_user_quit() {
        assert_eq!(exit_plan(None, false), ExitPlan::TellThenGo);
        assert_eq!(exit_plan(None, true), ExitPlan::Go);
        assert_eq!(exit_plan(Some(0), false), ExitPlan::Go);
        assert_eq!(exit_plan(Some(1), false), ExitPlan::Go);
        let src = include_str!("lib.rs");
        let f = src.find("fn quit_from_system").unwrap();
        let body = &src[f..f + 500];
        assert!(body.contains("false, false)"), "no wait, no dialog");
    }

    #[test]
    fn app_menu_quit_never_opens_or_waits_for_a_dialog() {
        let src = include_str!("lib.rs");
        let body = src
            .split_once("fn quit_with_notice(")
            .unwrap()
            .1
            .split("\n}")
            .next()
            .unwrap();
        assert!(body.contains("tell(&h, quit_notice(ais_are_paused_now()), false, false)"));
        assert!(body.contains("h.exit(0)"));
        assert!(MENU_QUIT.contains("leave background AIs running"));
    }

    #[test]
    fn ready_after_every_outcome() {
        let before = Some("1.2.3".to_string());
        assert_eq!(ready_after(&UpdateEnd::UpToDate, before.clone()), None);
        assert_eq!(ready_after(&UpdateEnd::Failed, before.clone()), None, "refused, failed download or install");
        assert_eq!(ready_after(&UpdateEnd::Offered("1.3.0".into()), None), Some("1.3.0".to_string()));
        assert_eq!(ready_after(&UpdateEnd::Unknown, before.clone()), before, "an offline check changes nothing");
    }

    #[test]
    fn tray_jobs_count() {
        let c = std::sync::atomic::AtomicUsize::new(0);
        assert!(jobs_change(&c, true));
        assert!(jobs_change(&c, true));
        assert!(jobs_change(&c, false), "one job is still running");
        assert!(!jobs_change(&c, false));
        assert!(!jobs_change(&c, false), "never below zero");
        assert!(jobs_change(&c, true), "and still counts from zero");
    }

    #[test]
    fn quit_mark_is_cleared() {
        use std::sync::atomic::Ordering::SeqCst;
        QUITTING.store(false, SeqCst);
        assert!(!quit_begin());
        assert!(quit_begin(), "a second request sees the first");
        drop(QuitEnd);
        assert!(!QUITTING.load(SeqCst));
        assert!(!quit_begin());
        QUITTING.store(false, SeqCst);
        let src = include_str!("lib.rs");
        assert!(src.contains("let already = code.is_none() && quit_begin();"));
    }

    #[test]
    fn update_offer_text_is_true() {
        let t = update_offer_text("1.2.3");
        assert!(t.contains("1.2.3") && t.contains("restart") && t.contains("background helper can keep running"));
        assert!(!t.contains("running answers finish"));
    }

    #[test]
    fn handlers_call_their_helpers() {
        let src = include_str!("lib.rs");
        let h = src.find("fn handle_deep_link").unwrap();
        let body = &src[h..];
        let focus = body.find("deep_link_may_focus(").expect("handler decides focus by the helper");
        let show = body.find("show_main(").expect("handler shows the window");
        assert!(focus < show, "the decision comes before the window is shown");
        assert!(body.contains("tell_page()"), "a refused callback is told to the page only by its own outcome");
        let run = src.find("app.run(|app, event|").unwrap();
        let arm = &src[run..];
        assert!(arm.contains("exit_plan(code, already)"));
        assert!(arm.contains("quit_from_system(app)"));
    }

    #[test]
    fn update_line_and_download_watch() {
        assert_eq!(update_item_label(None), "Check for Updates…");
        assert_eq!(update_item_label(Some("1.2.3")), "Update ready (1.2.3): Check for Updates…");
        assert!(update_start_text("1.2.3").contains("Downloading Baoboo 1.2.3"));
        assert!(!download_stalled(1_000, 1_000 + DOWNLOAD_STALL_MS - 1));
        assert!(download_stalled(1_000, 1_000 + DOWNLOAD_STALL_MS));
        assert!(!download_stalled(5_000, 1_000), "a clock step back is not a stall");
        assert!(update::MSG_UPDATE_DOWNLOAD_FAILED.contains("internet") && !update::MSG_UPDATE_DOWNLOAD_FAILED.contains("Terminal"));
    }

    #[test]
    fn the_close_notice_is_told_once() {
        let dir = crate::home::guard::temp_dir("desktop-session");
        let flag = dir.join("window-close-told");
        assert!(!told_before(&flag));
        assert!(!told_before(&flag), "asking does not write it");
        mark_told(&flag);
        assert!(told_before(&flag));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn notice_url_is_an_in_app_path_and_bounded() {
        assert_eq!(notice_url(" /chat/abc "), Some("/chat/abc".into()));
        assert_eq!(notice_url("/"), Some("/".into()));
        for bad in ["", "chat/x", "//evil.com", "https://x", "/a\\b", "/a\nb"] {
            assert_eq!(notice_url(bad), None, "{bad:?}");
        }
        assert!(notice_url(&format!("/{}", "a".repeat(NOTIFY_URL_MAX))).is_none());
        assert!(notice_url(&format!("/{}", "a".repeat(NOTIFY_URL_MAX - 1))).is_some());
        assert_eq!(notice_tag("owner-wait\n"), Some("owner-wait".into()));
        assert_eq!(notice_tag("  "), None);
    }

    #[test]
    fn permission_word_maps_the_system_state() {
        assert_eq!(permission_word(Some("denied")), "denied");
        assert_eq!(permission_word(Some("not_determined")), "default");
        assert_eq!(permission_word(Some("authorized")), "granted");
        assert_eq!(permission_word(None), "unknown", "a state that cannot be read is never called granted");
        assert_eq!(permission_word(Some("something new")), "unknown");
        assert_eq!(permission_word(Some("provisional")), "granted");
    }

    #[test]
    fn click_handler_exists_before_any_notice_and_the_flag_follows_the_notice() {
        let src = include_str!("lib.rs");
        let setup = src.find(".setup(move |app|").expect("setup");
        let handler = src[setup..].find(".on_action(").expect("on_action in setup") + setup;
        let first_show = src[setup..].find("show_notice(").expect("a notice in setup") + setup;
        assert!(handler < first_show, "the click handler must exist before the first notice");
        let close = src.find("tell(&h, closed_notice(ais_are_paused_now()), false, true)").expect("close notice (through tell, KEYSREL)");
        assert!(src[close..].find("mark_told(&flag)").is_some_and(|d| d < 200), "flag only after the notice");
    }

    #[test]
    fn the_removal_line_needs_the_saved_installer() {
        let dir = crate::home::guard::temp_dir("desktop-session");
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("install-macos.sh");
        assert_eq!(remove_line(&f), None);
        std::fs::write(&f, "#!/bin/sh\n").unwrap();
        let l = remove_line(&f).unwrap();
        assert!(l.ends_with("install-macos.sh\" --uninstall"), "{l}");
        assert!(l.contains("\"$HOME/Library/Application Support/com.heybaoboo.install/"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_tray_toggle_says_to_check_first() {
        assert!(TRAY_UNSURE.starts_with("Baoboo couldn't confirm the change."));
        assert!(TRAY_UNSURE.contains("check your AIs before using the tray menu again"));
        assert!(!TRAY_UNSURE.contains("Try again") && !TRAY_UNSURE.contains("Choose Take"));
    }

    #[test]
    fn sign_in_and_pairing_failures_point_back_to_the_app() {
        assert!(OPEN_SIGN_IN_FAILED.contains("Continue with Google or Continue with GitHub again in Baoboo"));
        assert!(!OPEN_SIGN_IN_FAILED.contains("heybaoboo.com"));
        assert!(INVALID_PAIRING_LINK.ends_with("choose Add your AI to try again."));
        assert!(!INVALID_PAIRING_LINK.contains("paste"));
    }

    #[test]
    fn only_an_unauthorized_account_lookup_asks_for_sign_in() {
        use reqwest::StatusCode;
        assert!(signed_in_response_error(StatusCode::OK).is_none());
        assert_eq!(signed_in_response_error(StatusCode::UNAUTHORIZED).unwrap().code, "not_signed_in");
        for status in [StatusCode::INTERNAL_SERVER_ERROR, StatusCode::FORBIDDEN] {
            let error = signed_in_response_error(status).unwrap();
            assert_eq!(error.code, "bad_response");
            assert!(error.message.contains("Try again"));
        }
    }
}

#[cfg(test)]
mod test_hook_gate {
    #[test]
    fn test_hooks_are_off_in_the_default_build() {
        assert!(!cfg!(feature = "test-hooks"));
    }
}

#[cfg(test)]
mod test_hintfix2_keychain {
    use super::*;
    #[test]
    fn keychain_and_token_errors_say_what_to_do() {
        let a = keychain_err(KeychainError::InvalidToken);
        assert_eq!(a.message, "Your sign-in could not be read. Sign in again.");
        let b = keychain_err(KeychainError::Unavailable("OSStatus -25308".into()));
        assert!(b.message.contains("Quit Baoboo") && b.message.contains("sign in") && b.message.contains("Restart your Mac") && b.message.contains("info@heybaoboo.com") && !b.message.contains("Keychain"), "{}", b.message);
        assert!(!b.message.contains("25308") && !b.message.to_lowercase().contains("token"));
    }

    #[test]
    fn login_item_lines_name_system_settings() {
        for m in [MSG_LAUNCH_AT_LOGIN_FAILED, STATUS_REFUSED] {
            assert!(m.contains("System Settings > General > Login Items & Extensions"), "{m}");
        }
        assert!(!MSG_LAUNCH_AT_LOGIN_FAILED.contains("Quit and reopen"));
    }

    #[test]
    fn denied_text_names_the_keychain_and_the_button() {
        let d = keychain_err(KeychainError::Denied("OSStatus -128".into()));
        assert_eq!(d.code, "keychain_denied");
        assert!(d.message.contains("Keychain") && d.message.contains("Always Allow"), "{}", d.message);
        assert!(!d.message.contains("answer") && d.message.contains("Unlock"), "{}", d.message);
        assert!(!d.message.contains("Quit Baoboo") && !d.message.contains("128"), "{}", d.message);
        assert!(d.message.split(". ").all(|s| s.len() <= 120), "{}", d.message);
        let k = owner_key::OwnerKeyError::from(KeychainError::Denied("x".into()));
        assert_eq!(k.code(), "keychain_denied");
        assert_eq!(k.message(), MSG_KEYCHAIN_DENIED);
        let o = owner_key::OwnerKeyError::from(KeychainError::Unavailable("x".into()));
        assert_eq!(o.code(), "keychain_unavailable");
    }
}

#[cfg(test)]
mod test_hintfix2_no_raw_errors {
    #[test]
    fn no_command_error_carries_a_raw_reason() {
        let src = include_str!("lib.rs");
        let mut in_tests = false;
        let bad: Vec<_> = src
            .lines()
            .enumerate()
            .filter(|(_, l)| {
                if l.starts_with("#[cfg(test)]") {
                    in_tests = true;
                } else if in_tests && *l == "}" {
                    in_tests = false;
                    return false;
                }
                !in_tests
            })
            .filter(|(_, l)| l.contains("CmdError::new(") && (l.contains("e.to_string()") || l.contains("{e}")))
            .map(|(i, l)| format!("lib.rs:{}: {}", i + 1, l.trim()))
            .collect();
        assert!(bad.is_empty(), "{bad:?}");
        for m in [super::MSG_TRY_AGAIN, super::MSG_SIGN_IN_AGAIN_LATER] {
            assert!(m.ends_with('.') && m.contains("Try again"), "{m}");
        }
    }
}
