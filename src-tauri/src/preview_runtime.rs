//! State shared by the preview and browser tab commands, and closing both from outside a command.

use tauri::Manager;

use crate::{preview, preview_broker, preview_com, preview_ipc, preview_tabs, webview2_bridge};

/// What the preview's address is before anything is opened.
const FIRST_PREVIEW_URL: &str = "http://127.0.0.1:4173/";

pub(crate) struct PreviewRuntimeState {
    pub(crate) attach_nonce: std::sync::Mutex<String>,
    pub(crate) active_target: std::sync::Mutex<Option<String>>,
    pub(crate) current_url: std::sync::Mutex<String>,
    pub(crate) navigation_generation: std::sync::atomic::AtomicU64,
    #[cfg(windows)]
    pub(crate) broker_pipe: std::sync::Mutex<Option<String>>,
    #[cfg(windows)]
    pub(crate) broker_server: tokio::sync::Mutex<Option<preview_broker::Win32PipeBrokerServer>>,
}

/// M11 per-tab registry state. Kept separate from the single-preview state so
/// existing `preview_*` commands keep their exact behavior.
pub(crate) struct TabRuntimeState {
    pub(crate) registry: std::sync::Mutex<preview_tabs::TabRegistry>,
    pub(crate) suspend_locks:
        std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>,
}

impl Default for TabRuntimeState {
    fn default() -> Self {
        Self {
            registry: std::sync::Mutex::new(preview_tabs::TabRegistry::new()),
            suspend_locks: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }
}

impl TabRuntimeState {
    pub(crate) fn fresh_nonce(&self) -> Result<String, String> {
        preview_tabs::random_nonce("tab-nonce-").map_err(|_| "operation_failed".to_string())
    }

    pub(crate) fn suspend_lock_for(&self, tab_id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
        let mut guard = self.suspend_locks.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .entry(tab_id.to_string())
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub(crate) fn remove_suspend_lock(&self, tab_id: &str) {
        if let Ok(mut guard) = self.suspend_locks.lock() {
            guard.remove(tab_id);
        }
    }
}

impl Default for PreviewRuntimeState {
    fn default() -> Self {
        Self::new()
    }
}

impl PreviewRuntimeState {
    pub(crate) fn new() -> Self {
        Self {
            // An entropy failure leaves the nonce empty, which `PreviewBroker::attach` refuses
            // (fail closed) until the next tab rebind installs a fresh one.
            attach_nonce: std::sync::Mutex::new(
                preview_tabs::random_nonce("nonce-").unwrap_or_default(),
            ),
            active_target: std::sync::Mutex::new(None),
            current_url: std::sync::Mutex::new(FIRST_PREVIEW_URL.to_string()),
            navigation_generation: std::sync::atomic::AtomicU64::new(1),
            #[cfg(windows)]
            broker_pipe: std::sync::Mutex::new(None),
            #[cfg(windows)]
            broker_server: tokio::sync::Mutex::new(None),
        }
    }

    /// Rebinds the broker target and nonce to the active tab without changing
    /// existing single-preview commands when no tab is active yet.
    pub(crate) fn rebind_active_tab(&self, tab_id: &str, nonce: String) {
        if let Ok(mut guard) = self.active_target.lock() {
            *guard = Some(tab_id.to_string());
        }
        if let Ok(mut guard) = self.attach_nonce.lock() {
            *guard = nonce;
        }
    }

    pub(crate) fn current_url_snapshot(&self) -> String {
        self.current_url
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "http://127.0.0.1:4173/".to_string())
    }

    pub(crate) fn record_navigation(&self, url: &str) -> u64 {
        if let Ok(mut guard) = self.current_url.lock() {
            *guard = url.to_string();
        }
        self.navigation_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1
    }

    pub(crate) fn generation_snapshot(&self) -> u64 {
        self.navigation_generation
            .load(std::sync::atomic::Ordering::SeqCst)
    }
}

pub(crate) fn evaluate_runtime_isolation(
    main_dir: &std::path::Path,
    preview_dir: &std::path::Path,
) -> (preview::IsolationProof, preview::IsolationVerdict) {
    let args = preview::production_preview_browser_args();
    let proof = preview::IsolationProof {
        separate_user_data_dir: preview::validate_preview_data_directory(main_dir, preview_dir)
            .is_ok(),
        zero_capabilities: preview::assert_capability_excludes_preview(include_str!(
            "../capabilities/default.json"
        ))
        .is_ok(),
        no_debug_port: !args.contains("--remote-debugging-port"),
        no_app_global_debug_flag: true,
        brokered_pipe_only: cfg!(windows),
    };
    let verdict = preview::evaluate_isolation_verdict(&proof);
    (proof, verdict)
}

// ---- M11 tab commands (S11.13) ------------------------------------------
// Thin wrappers: authenticate the caller, delegate to the testable core, and
// drive real child webviews on Windows. No navigation/tool handlers here.

pub(crate) const TAB_CAP: usize = 16;

/// Closes the single `"preview"` browser and the automation pipe that holds on to it, so neither its page nor its
/// cookies reach the next profile. The next `preview_open` makes both again.
pub(crate) async fn close_single_preview(app: &tauri::AppHandle) {
    let label = preview::PREVIEW_WINDOW_LABEL;
    #[cfg(windows)]
    {
        if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
            bridge.stop_for_target(app, label);
        }
        if let Some(state) = app.try_state::<PreviewRuntimeState>() {
            let server = state.broker_server.lock().await.take();
            if let Some(server) = server {
                let limit = std::time::Duration::from_secs(1);
                let _ = tokio::time::timeout(limit, server.shutdown()).await;
            }
            if let Ok(mut pipe) = state.broker_pipe.lock() {
                *pipe = None;
            }
        }
    }
    if let Some(state) = app.try_state::<PreviewRuntimeState>() {
        if let Ok(mut target) = state.active_target.lock() {
            *target = None;
        }
        if let Ok(mut url) = state.current_url.lock() {
            *url = FIRST_PREVIEW_URL.to_string();
        }
    }
    if let Some(webview) = app.get_webview(label) {
        if let Err(err) = webview.close() {
            eprintln!("usagii: the preview stayed open after a profile switch: {err}");
        }
    }
}

pub(crate) fn close_preview_tab(
    app: &tauri::AppHandle,
    state: &TabRuntimeState,
    tab_id: &str,
) -> Result<(), String> {
    if !preview_tabs::is_preview_tab_label(tab_id) {
        return Err("forbidden_target".to_string());
    }
    #[cfg(windows)]
    {
        if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
            bridge.stop_for_target(app, tab_id);
        }
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let manager = preview_tabs::TabWindowManager::new(app.clone(), base_dir);
        // Drop the per-tab suspend lock whatever the close outcome, so no entry leaks.
        let closed = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())
            .and_then(|mut registry| manager.close_tab(&mut registry, tab_id));
        state.remove_suspend_lock(tab_id);
        closed?;
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        let closed = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())
            .and_then(|mut registry| preview_tabs::tab_close(&mut registry, tab_id));
        state.remove_suspend_lock(tab_id);
        closed?;
    }
    Ok(())
}

pub(crate) fn active_tab_id(state: &TabRuntimeState) -> Result<String, String> {
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    registry
        .active()
        .map(str::to_string)
        .ok_or_else(|| "unknown_target".to_string())
}

#[cfg(windows)]
pub(crate) fn tab_com_port(
    app: &tauri::AppHandle,
    tab_id: &str,
    state: &TabRuntimeState,
) -> Option<preview_com::WebView2PreviewCom> {
    use tauri::Manager;
    let registered = state
        .registry
        .lock()
        .ok()
        .and_then(|registry| registry.get(tab_id).cloned());
    registered?;
    let webview = app.get_webview(tab_id)?;
    Some(preview_com::WebView2PreviewCom::new(webview))
}

// ---- M11 overflow-tool command wrappers (S11.15) -------------------------

pub(crate) fn resolve_target_tab_id(
    state: &TabRuntimeState,
    requested: Option<String>,
) -> Result<String, String> {
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    preview_ipc::resolve_requested_tab(&registry, requested)
}
