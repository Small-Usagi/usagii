//! Startup, engine and AHP relay commands.

use tauri::State;

use crate::commands::require_main_window;
use crate::commands::secrets::push_stored_keys;
use crate::engine_boot::{EngineStatusState, ShellGate};
use crate::preview_runtime::TabRuntimeState;
use crate::supervisor::{AttachedInfo, Supervisor};
use crate::{ahp_relay, open_profile, preview_tabs, provider_keys};

#[tauri::command]
pub(crate) fn engine_link_status(state: State<'_, EngineStatusState>) -> &'static str {
    state.as_str()
}

/// Single-round-trip boot snapshot hydrated by the renderer on cold start (Pillar 4).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BootstrapSnapshot {
    engine_link_status: &'static str,
    preview_tabs: Vec<preview_tabs::PreviewTabSnapshot>,
    active_preview_tab_id: Option<String>,
    eager_pty_count: usize,
    max_boot_preview_webviews: usize,
}

/// Hydrates initial shell state in a single IPC call; enforces 0 eager PTYs and <=1 active preview.
#[tauri::command]
pub(crate) fn bootstrap_snapshot(
    webview: tauri::Webview,
    engine_status: State<'_, EngineStatusState>,
    tab_state: State<'_, TabRuntimeState>,
) -> Result<BootstrapSnapshot, String> {
    require_main_window(&webview)?;
    let (preview_tabs, active_preview_tab_id) = match tab_state.registry.lock() {
        Ok(reg) => (reg.snapshots(), reg.active().map(str::to_string)),
        Err(_) => (Vec::new(), None),
    };
    Ok(BootstrapSnapshot {
        engine_link_status: engine_status.as_str(),
        preview_tabs,
        active_preview_tab_id,
        eager_pty_count: 0,
        max_boot_preview_webviews: 1,
    })
}

/// Called by the UI after its first paint (replaces a direct `window.show()`).
#[tauri::command]
pub(crate) fn shell_ready(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    gate: State<'_, ShellGate>,
) {
    if webview.label() != "main" {
        return;
    }
    gate.ui_ready
        .store(true, std::sync::atomic::Ordering::SeqCst);
    gate.reveal_if_ready(&app);
}

#[tauri::command]
pub(crate) async fn engine_attach(
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
) -> Result<AttachedInfo, String> {
    let info = supervisor
        .attach_or_start()
        .await
        .map_err(|e| e.to_string())?;
    push_stored_keys(&info.pipe_name, &vault).await;
    supervisor.start_genui_listener();
    Ok(info)
}

/// The open profile. `wait` starts the engine first when that hasn't happened; without it the answer is `None` then.
#[tauri::command]
pub(crate) async fn open_profile_id(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    wait: bool,
) -> Result<Option<String>, String> {
    require_main_window(&webview)?;
    if wait {
        wait_for_open_profile(&supervisor).await?;
    }
    Ok(open_profile::get())
}

/// Returns once the engine has said which profile is open, starting it when that hasn't happened.
pub(crate) async fn wait_for_open_profile(supervisor: &Supervisor) -> Result<(), String> {
    if open_profile::get().is_none() {
        supervisor
            .attach_or_start()
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn engine_detach(
    supervisor: State<'_, Supervisor>,
    relay: State<'_, ahp_relay::AhpRelay>,
) -> Result<(), String> {
    relay.disconnect().await;
    supervisor.detach().await;
    Ok(())
}

/// Opens the persistent AHP relay; frames arrive as `ahp://frames` events on `main` only.
#[tauri::command]
pub(crate) async fn ahp_connect(
    webview: tauri::Webview,
    app: tauri::AppHandle,
    relay: State<'_, ahp_relay::AhpRelay>,
) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("forbidden".to_string());
    }
    relay
        .connect(std::sync::Arc::new(ahp_relay::TauriAhpSink::new(app)))
        .await
        .map_err(|e| e.code().to_string())
}

/// Writes one AHP frame (handshake or action) to the engine.
#[tauri::command]
pub(crate) async fn ahp_send(
    webview: tauri::Webview,
    relay: State<'_, ahp_relay::AhpRelay>,
    line: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("forbidden".to_string());
    }
    relay.send(&line).await.map_err(|e| e.code().to_string())
}

#[tauri::command]
pub(crate) async fn ahp_disconnect(
    webview: tauri::Webview,
    relay: State<'_, ahp_relay::AhpRelay>,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("forbidden".to_string());
    }
    relay.disconnect().await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn engine_send(
    supervisor: State<'_, Supervisor>,
    raw_json: String,
) -> Result<String, String> {
    crate::read_lane::send(&supervisor, &raw_json)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn engine_stream(
    supervisor: State<'_, Supervisor>,
    raw_json: String,
) -> Result<Vec<String>, String> {
    supervisor
        .run_stream_frames(&raw_json)
        .await
        .map_err(|e| e.to_string())
}

/// Quitting the engine quits the shell too ("no engine = no shell").
#[tauri::command]
pub(crate) async fn engine_quit(
    app: tauri::AppHandle,
    supervisor: State<'_, Supervisor>,
    drain_timeout_ms: Option<u64>,
) -> Result<(), String> {
    let result = supervisor
        .quit_engine(drain_timeout_ms.unwrap_or(2_000))
        .await
        .map_err(|e| e.to_string());
    app.exit(0);
    result
}
