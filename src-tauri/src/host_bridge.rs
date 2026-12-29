//! Work the engine asks the desktop host to do (`host.request` events on the app channel).
//!
//! @primitive HostBridge
//! @invariants
//! - `host.request` pushes stop here: they are never forwarded to the webview.
//! - Each request id runs once, although both supervisor sockets may deliver the push.
//! - Every request is answered with `host.reply` over the supervisor's host-only path. The webview can't send
//!   `host.*` methods (`is_webview_forbidden_app_call`), so it can't fake an answer.
//! - Handlers return a stable error code, never a path, a title or a value that belongs to the user.
//!
//! @consumers `lib.rs` (push sink), `packages/engine/src/app/host.ts`

use std::collections::VecDeque;
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::Manager;

use crate::supervisor::Supervisor;

const SEEN_LIMIT: usize = 256;

/// Request ids that were already taken, oldest first.
#[derive(Default)]
pub struct HostBridgeState {
    seen: Mutex<VecDeque<String>>,
}

impl HostBridgeState {
    fn first_time(&self, id: &str) -> bool {
        let Ok(mut seen) = self.seen.lock() else {
            return false;
        };
        if seen.iter().any(|known| known == id) {
            return false;
        }
        seen.push_back(id.to_owned());
        if seen.len() > SEEN_LIMIT {
            seen.pop_front();
        }
        true
    }
}

struct HostRequest {
    id: String,
    kind: String,
    args: Value,
}

/// Parses a push line; `None` when it is not a `host.request`.
fn parse_request(line: &str) -> Option<HostRequest> {
    if !line.contains("\"host.request\"") {
        return None;
    }
    let env = crate::protocol::parse_envelope(line).ok()?;
    if env.kind != "app.event" || env.payload.get("topic")?.as_str()? != "host.request" {
        return None;
    }
    let data = env.payload.get("data")?;
    Some(HostRequest {
        id: data.get("requestId")?.as_str()?.to_owned(),
        kind: data.get("kind")?.as_str()?.to_owned(),
        args: data.get("args").cloned().unwrap_or(Value::Null),
    })
}

/// Handles one engine push. Returns `true` when it was host work and must not reach the webview.
pub fn intercept(app: &tauri::AppHandle, line: &str) -> bool {
    let Some(request) = parse_request(line) else {
        return false;
    };
    let fresh = app
        .try_state::<HostBridgeState>()
        .is_some_and(|state| state.first_time(&request.id));
    if fresh {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let outcome = run(&app, &request.kind, request.args).await;
            let params = match outcome {
                Ok(value) => json!({ "requestId": request.id, "ok": true, "value": value }),
                Err(code) => json!({ "requestId": request.id, "ok": false, "code": code }),
            };
            send(&app, "host.reply", params).await;
        });
    }
    true
}

/// Reports something the host noticed by itself, such as a clicked notification.
pub fn notify_engine(app: &tauri::AppHandle, kind: &str, data: Value) {
    let app = app.clone();
    let params = json!({ "kind": kind, "data": data });
    tauri::async_runtime::spawn(async move { send(&app, "host.notice", params).await });
}

async fn send(app: &tauri::AppHandle, method: &str, params: Value) {
    let Some(supervisor) = app.try_state::<Supervisor>() else {
        return;
    };
    let supervisor = supervisor.inner().clone();
    let id = format!("host-{}", next_id());
    let frame = json!({
        "v": crate::protocol::PROTOCOL_VERSION,
        "id": id,
        "type": "app.call",
        "payload": { "method": method, "params": params },
    });
    if let Err(err) = supervisor.request_side_frame(&frame.to_string()).await {
        eprintln!("usagii: {method} not delivered: {err}");
    }
}

fn next_id() -> u64 {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// Runs one request. A feature adds its kinds here and keeps the work in its own module.
async fn run(app: &tauri::AppHandle, kind: &str, args: Value) -> Result<Value, String> {
    match kind {
        "host.ping" => Ok(json!({ "pong": true })),
        "fonts.list" => tauri::async_runtime::spawn_blocking(|| json!(crate::fonts::installed_families()))
            .await
            .map_err(|_| "failed".to_string()),
        "folder.open" => tauri::async_runtime::spawn_blocking(move || open_folder(&args))
            .await
            .map_err(|_| "failed".to_string())?,
        "windows.list" => tauri::async_runtime::spawn_blocking(|| json!(list_open_windows()))
            .await
            .map_err(|_| "failed".to_string()),
        kind if kind.starts_with("computer.") => {
            let kind = kind.to_string();
            tauri::async_runtime::spawn_blocking(move || crate::computer::run(&kind, &args))
                .await
                .map_err(|_| "failed".to_string())?
        }
        "url.open" => tauri::async_runtime::spawn_blocking(move || open_url(&args))
            .await
            .map_err(|_| "failed".to_string())?,
        "app.restart" => {
            if let Some(supervisor) = app.try_state::<Supervisor>().map(|s| s.inner().clone()) {
                let _ = supervisor.quit_engine(2_000).await;
            }
            app.restart()
        }
        "engine.switch" => crate::profile_switch::request(app),
        "profile.forget" => {
            let base_dir = tauri::Manager::path(app)
                .app_local_data_dir()
                .map_err(|_| "failed".to_string())?;
            tauri::async_runtime::spawn_blocking(move || crate::open_profile::forget(&base_dir, &args))
                .await
                .map_err(|_| "failed".to_string())?
        }
        kind if kind.starts_with("update.") => crate::updater::run(app, kind, &args).await,
        "attention.state" => Ok(crate::attention::state(app)),
        "notify.show" => {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || crate::attention::show(&app, &args))
                .await
                .map_err(|_| "failed".to_string())?
        }
        "notify.clear" => {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || crate::attention::clear(&app, &args))
                .await
                .map_err(|_| "failed".to_string())?
        }
        "taskbar.flash" => crate::attention::flash(app, &args),
        "taskbar.badge" => crate::attention::badge(app, &args),
        _ => Err("unknown_request".to_string()),
    }
}

/// Shows an existing folder in Explorer. The engine picks the folder; this never creates one.
fn open_folder(args: &Value) -> Result<Value, String> {
    let path = args
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_args".to_string())?;
    let dir = std::path::Path::new(path);
    if !dir.is_dir() {
        return Err("not_found".to_string());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(dir)
            .spawn()
            .map_err(|_| "open_failed".to_string())?;
        Ok(json!({}))
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        Err("unsupported".to_string())
    }
}

/// Visible programs with an open window, one entry per executable, for computer use app rules.
#[cfg(windows)]
fn list_open_windows() -> Vec<Value> {
    crate::computer::open_programs()
        .into_iter()
        .map(|(id, name, path)| json!({ "id": id, "name": name, "path": path }))
        .collect()
}

#[cfg(not(windows))]
fn list_open_windows() -> Vec<Value> {
    Vec::new()
}

/// Opens an http(s) URL in the user's default browser without mangling OAuth query strings.
pub(crate) fn shell_open_url(url: &str) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("invalid_url".to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let wide = |text: &str| -> Vec<u16> {
            std::ffi::OsStr::new(text)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        };
        let operation = wide("open");
        let target = wide(url);
        // SAFETY: both wide strings are NUL-terminated and outlive the call.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            return Err("open_failed".to_string());
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|_| "open_failed".to_string())
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|_| "open_failed".to_string())
    }
}

/// Opens an https link in the user's browser. Only http(s) URLs are accepted.
fn open_url(args: &Value) -> Result<Value, String> {
    let url = args
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_args".to_string())?;
    shell_open_url(url)?;
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_host_requests_are_taken_from_the_push_stream() {
        let request = r#"{"v":1,"id":"app-1","type":"app.event","payload":{"topic":"host.request","data":{"requestId":"r1","kind":"host.ping","args":{"a":1}}}}"#;
        let parsed = parse_request(request).expect("host request");
        assert_eq!(parsed.id, "r1");
        assert_eq!(parsed.kind, "host.ping");
        assert_eq!(parsed.args["a"], 1);
        let other = r#"{"v":1,"id":"app-2","type":"app.event","payload":{"topic":"settings.changed","data":{"key":"x","text":"\"host.request\""}}}"#;
        assert!(parse_request(other).is_none());
        assert!(parse_request("not json \"host.request\"").is_none());
    }

    #[test]
    fn a_request_delivered_by_both_sockets_runs_once() {
        let state = HostBridgeState::default();
        assert!(state.first_time("r1"));
        assert!(!state.first_time("r1"));
        for n in 0..SEEN_LIMIT {
            assert!(state.first_time(&format!("x{n}")));
        }
        assert_eq!(state.seen.lock().expect("lock").len(), SEEN_LIMIT);
    }
}
