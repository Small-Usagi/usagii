//! Secondary Tauri v2 window host for explicitly detached workspace panes/tabs.
//!
//! Invariants:
//! - Detaching never happens implicitly from pointer drags; only explicit UI commands invoke `pane_detach_spawn`.
//! - Re-attaching follows an ack-before-close handshake: the detached window sends `pane_reattach_request` to `main`,
//!   waits for `pane:reattach-ack` (`ok: true`), and only then closes itself via `pane_detach_close`.
//! - Closing a detached window via the OS close button cleans up its stored payload without re-attaching.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub const DETACHED_WINDOW_PREFIX: &str = "detached-pane-";
pub const MAX_DETACHED_TABS: usize = 32;
pub const REATTACH_REQUEST_EVENT: &str = "pane:reattach-request";
pub const REATTACH_ACK_EVENT: &str = "pane:reattach-ack";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DetachedTabPayload {
    pub id: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DetachedWindowPayload {
    pub window_label: String,
    pub tabs: Vec<DetachedTabPayload>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_tab_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReattachRequestPayload {
    pub request_id: String,
    pub window_label: String,
    pub tabs: Vec<DetachedTabPayload>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_tab_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReattachAckPayload {
    pub request_id: String,
    pub window_label: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_pane_id: Option<String>,
}

pub struct DetachedPaneState {
    next_id: AtomicU64,
    payloads: Mutex<HashMap<String, DetachedWindowPayload>>,
}

impl Default for DetachedPaneState {
    fn default() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            payloads: Mutex::new(HashMap::new()),
        }
    }
}

impl DetachedPaneState {
    pub fn allocate_label(&self) -> String {
        let seq = self.next_id.fetch_add(1, Ordering::Relaxed);
        format!("{DETACHED_WINDOW_PREFIX}{seq}")
    }

    pub fn validate_tabs(tabs: &[DetachedTabPayload]) -> Result<(), String> {
        if tabs.is_empty() {
            return Err("cannot detach empty tab list".to_string());
        }
        if tabs.len() > MAX_DETACHED_TABS {
            return Err(format!("detached tab count exceeds limit ({MAX_DETACHED_TABS})"));
        }
        for tab in tabs {
            if tab.id.trim().is_empty() || tab.kind.trim().is_empty() {
                return Err("detached tab requires non-empty id and kind".to_string());
            }
        }
        Ok(())
    }

    pub fn insert(&self, payload: DetachedWindowPayload) {
        if let Ok(mut guard) = self.payloads.lock() {
            guard.insert(payload.window_label.clone(), payload);
        }
    }

    pub fn get(&self, label: &str) -> Option<DetachedWindowPayload> {
        self.payloads
            .lock()
            .ok()
            .and_then(|guard| guard.get(label).cloned())
    }

    pub fn remove(&self, label: &str) -> Option<DetachedWindowPayload> {
        self.payloads
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(label))
    }
}

pub fn is_detached_window_label(label: &str) -> bool {
    label.starts_with(DETACHED_WINDOW_PREFIX)
}

pub const MAIN_WINDOW_LABEL: &str = "main";

/// Which webview may call a command. Checked against the label Tauri reports for the caller, never a
/// label the caller passes in, so one detached window cannot act as `main` or as another detached window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallerRule<'a> {
    Main,
    Window(&'a str),
    MainOrWindow(&'a str),
}

pub fn check_caller(caller_label: &str, rule: CallerRule<'_>) -> Result<(), String> {
    let allowed = match rule {
        CallerRule::Main => caller_label == MAIN_WINDOW_LABEL,
        CallerRule::Window(label) => caller_label == label,
        CallerRule::MainOrWindow(label) => caller_label == MAIN_WINDOW_LABEL || caller_label == label,
    };
    if allowed {
        Ok(())
    } else {
        Err(format!("webview '{caller_label}' may not call this pane command"))
    }
}

#[tauri::command]
pub fn pane_detach_spawn(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, DetachedPaneState>,
    tabs: Vec<DetachedTabPayload>,
    active_tab_id: Option<String>,
    title: Option<String>,
) -> Result<String, String> {
    check_caller(webview.label(), CallerRule::Main)?;
    DetachedPaneState::validate_tabs(&tabs)?;
    let window_label = state.allocate_label();
    let payload = DetachedWindowPayload {
        window_label: window_label.clone(),
        tabs,
        active_tab_id,
    };
    state.insert(payload);

    let url = WebviewUrl::App(PathBuf::from(format!("index.html?detached={window_label}")));
    let win_title = title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| "Usagii Pane".to_string());

    let built = WebviewWindowBuilder::new(&app, &window_label, url)
        .title(win_title)
        .inner_size(760.0, 600.0)
        .min_inner_size(420.0, 320.0)
        .decorations(false)
        .resizable(true)
        .visible(true)
        .build();

    if let Err(err) = built {
        state.remove(&window_label);
        return Err(format!("failed to spawn detached pane window: {err}"));
    }

    Ok(window_label)
}

#[tauri::command]
pub fn pane_detach_get_payload(
    webview: tauri::Webview,
    state: State<'_, DetachedPaneState>,
    window_label: String,
) -> Option<DetachedWindowPayload> {
    if !is_detached_window_label(&window_label)
        || check_caller(webview.label(), CallerRule::Window(&window_label)).is_err()
    {
        return None;
    }
    state.get(&window_label)
}

#[tauri::command]
pub fn pane_reattach_request(
    app: AppHandle,
    webview: tauri::Webview,
    request_id: String,
    window_label: String,
    tabs: Vec<DetachedTabPayload>,
    active_tab_id: Option<String>,
) -> Result<(), String> {
    if !is_detached_window_label(&window_label) {
        return Err("reattach request must originate from a detached pane window".to_string());
    }
    check_caller(webview.label(), CallerRule::Window(&window_label))?;
    if request_id.trim().is_empty() {
        return Err("reattach request requires non-empty requestId".to_string());
    }
    DetachedPaneState::validate_tabs(&tabs)?;
    let payload = ReattachRequestPayload {
        request_id,
        window_label,
        tabs,
        active_tab_id,
    };
    app.emit_to("main", REATTACH_REQUEST_EVENT, payload)
        .map_err(|err| format!("failed to forward reattach request to main window: {err}"))
}

#[tauri::command]
pub fn pane_reattach_ack(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, DetachedPaneState>,
    request_id: String,
    window_label: String,
    ok: bool,
    target_pane_id: Option<String>,
) -> Result<(), String> {
    check_caller(webview.label(), CallerRule::Main)?;
    if !is_detached_window_label(&window_label) {
        return Err("reattach ack targets invalid detached window label".to_string());
    }
    if ok {
        state.remove(&window_label);
    }
    let ack = ReattachAckPayload {
        request_id,
        window_label: window_label.clone(),
        ok,
        target_pane_id,
    };
    app.emit_to(&window_label, REATTACH_ACK_EVENT, ack)
        .map_err(|err| format!("failed to send reattach ack to detached window: {err}"))
}

#[tauri::command]
pub fn pane_detach_close(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, DetachedPaneState>,
    window_label: String,
) -> Result<(), String> {
    if !is_detached_window_label(&window_label) {
        return Err("cannot close non-detached window via pane_detach_close".to_string());
    }
    check_caller(webview.label(), CallerRule::MainOrWindow(&window_label))?;
    state.remove(&window_label);
    if let Some(win) = app.get_webview_window(&window_label) {
        let _ = win.close();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_stores_detached_payloads() {
        let state = DetachedPaneState::default();
        assert!(DetachedPaneState::validate_tabs(&[]).is_err());

        let tabs = vec![DetachedTabPayload {
            id: "tab-1".to_string(),
            kind: "terminal".to_string(),
            title: Some("PowerShell".to_string()),
            meta: Some(serde_json::json!({ "ptyId": "pty-42" })),
        }];
        assert!(DetachedPaneState::validate_tabs(&tabs).is_ok());

        let label = state.allocate_label();
        assert!(is_detached_window_label(&label));
        state.insert(DetachedWindowPayload {
            window_label: label.clone(),
            tabs: tabs.clone(),
            active_tab_id: Some("tab-1".to_string()),
        });

        let loaded = state.get(&label).expect("stored payload");
        assert_eq!(loaded.tabs, tabs);
        assert_eq!(loaded.active_tab_id.as_deref(), Some("tab-1"));

        let removed = state.remove(&label);
        assert!(removed.is_some());
        assert!(state.get(&label).is_none());
    }

    #[test]
    fn checks_the_real_caller_label() {
        assert!(check_caller("main", CallerRule::Main).is_ok());
        assert!(check_caller("detached-pane-1", CallerRule::Main).is_err());
        assert!(check_caller("detached-pane-1", CallerRule::Window("detached-pane-1")).is_ok());
        // One detached window cannot speak for another, nor can main for a window-only command.
        assert!(check_caller("detached-pane-2", CallerRule::Window("detached-pane-1")).is_err());
        assert!(check_caller("main", CallerRule::Window("detached-pane-1")).is_err());
        assert!(check_caller("main", CallerRule::MainOrWindow("detached-pane-1")).is_ok());
        assert!(check_caller("detached-pane-1", CallerRule::MainOrWindow("detached-pane-1")).is_ok());
        assert!(check_caller("detached-pane-2", CallerRule::MainOrWindow("detached-pane-1")).is_err());
    }

    #[test]
    fn rejects_empty_ids_and_non_detached_labels() {
        let bad = vec![DetachedTabPayload {
            id: " ".to_string(),
            kind: "chat".to_string(),
            title: None,
            meta: None,
        }];
        assert!(DetachedPaneState::validate_tabs(&bad).is_err());
        assert!(!is_detached_window_label("main"));
        assert!(is_detached_window_label("detached-pane-1"));
    }
}

