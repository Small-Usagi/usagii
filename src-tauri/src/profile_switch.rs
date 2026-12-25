//! Opening another profile: the engine restarts with it and the window reloads.
//!
//! @primitive ProfileSwitch
//! @invariants
//! - The engine decides which profile opens (`ProfileCatalog`); the host only restarts it. When the new profile
//!   can't start, the engine itself goes back to the one before, so the host needs no name or path.
//! - The engine's stop is not a crash: it isn't counted by the watchdog, which does start the next engine.
//! - Nothing of the old profile stays open: browsers close before the engine stops, because they would cover the
//!   dialog; detached windows and the taskbar badge are cleared before the page reloads. The page reloads even when the engine could not be stopped, so it never stays blocked.
//!
//! @consumers `host_bridge.rs` (`engine.switch`), `lib.rs` (`spawn_engine_lifecycle`)

use std::time::Duration;

use serde_json::{json, Value};
use tauri::Manager;

use crate::supervisor::Supervisor;
use crate::{detached_pane, window_state, EngineStatusState, TabRuntimeState, ENGINE_STATUS_EVENT};

/// Lets the engine's own answers reach the window before the engine stops.
const ANSWER_MS: u64 = 150;
const FLUSH_LIMIT_MS: u64 = 1_000;
const DRAIN_MS: u64 = 4_000;

/// Accepts the switch and does it in the background, so the engine gets its answer first.
pub fn request(app: &tauri::AppHandle) -> Result<Value, String> {
    let status = app.state::<EngineStatusState>();
    let supervisor = app.state::<Supervisor>().inner().clone();
    if !status.begin_switch() {
        return Err("already_switching".to_string());
    }
    let old_pid = supervisor.engine_pid();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ANSWER_MS)).await;
        let _ = tauri::Emitter::emit_to(&app, "main", ENGINE_STATUS_EVENT, "switching");
        let windows = app
            .try_state::<std::sync::Arc<window_state::WindowStateManager>>()
            .map(|state| state.inner().clone());
        if let Some(windows) = windows {
            windows
                .flush_ui(&app, Duration::from_millis(FLUSH_LIMIT_MS))
                .await;
        }
        // Browsers are drawn above the page, so an open one would cover the "Switching profile" dialog.
        close_browsers(&app).await;
        // The watchdog sees the engine stop, starts the next one and calls `finish`.
        let quit_result = match old_pid {
            Some(pid) => supervisor.quit_engine_if_pid(pid, DRAIN_MS).await,
            None => supervisor.quit_engine(DRAIN_MS).await.map(|()| true),
        };
        match quit_result {
            Ok(true) => {}
            // The replacement engine is already running; complete the switch if the watchdog didn't.
            Ok(false) => finish(&app).await,
            Err(err) => {
                if old_pid.is_none() || supervisor.engine_pid() == old_pid {
                    eprintln!("usagii: could not stop the engine to switch profiles: {err}");
                    supervisor.keep_watching();
                }
                finish(&app).await;
            }
        }
    });
    Ok(json!({}))
}

/// Clears what belongs to the old profile and loads the window again.
/// Idempotent: only the first caller that clears `switching` performs the reload.
pub async fn finish(app: &tauri::AppHandle) {
    if let Some(status) = app.try_state::<EngineStatusState>() {
        if !status.end_switch() {
            return;
        }
    }
    // Again, for one that was opened while the engine stopped.
    close_browsers(app).await;
    for (label, window) in app.webview_windows() {
        if detached_pane::is_detached_window_label(&label) {
            let _ = window.close();
        }
    }
    let _ = crate::attention::badge(app, &json!({ "count": 0 }));
    let reloaded = app
        .get_webview("main")
        .is_some_and(|webview| webview.reload().is_ok());
    if !reloaded {
        let _ = tauri::Emitter::emit_to(app, "main", ENGINE_STATUS_EVENT, "online");
    }
}

async fn close_browsers(app: &tauri::AppHandle) {
    close_browser_tabs(app);
    crate::close_single_preview(app).await;
}

fn close_browser_tabs(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<TabRuntimeState>() else {
        return;
    };
    let labels = state
        .registry
        .lock()
        .map(|registry| registry.order().to_vec())
        .unwrap_or_default();
    for label in labels {
        if let Err(err) = crate::close_preview_tab(app, &state, &label) {
            eprintln!("usagii: a browser tab stayed open after a profile switch: {err}");
        }
    }
}
