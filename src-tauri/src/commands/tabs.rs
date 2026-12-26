//! `tab_*` commands that open, close, place and suspend browser tabs.

use tauri::Manager;

use crate::commands::require_main_caller;
#[cfg(windows)]
use crate::preview_agent;
use crate::preview_runtime::{close_preview_tab, PreviewRuntimeState, TabRuntimeState, TAB_CAP};
use crate::{preview, preview_com, preview_device, preview_ipc, preview_tabs, webview2_bridge};

#[tauri::command]
pub(crate) async fn tab_list(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
) -> Result<preview_tabs::TabList, String> {
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    preview_tabs::tab_list(&registry, webview.label())
}

#[tauri::command]
pub(crate) async fn tab_open(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    url: Option<String>,
) -> Result<preview_tabs::PreviewTabSnapshot, String> {
    require_main_caller(&webview)?;
    let url = preview_ipc::tab_open_url(url);
    let mut registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    #[cfg(windows)]
    let build = |label: &str, url: &str| {
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        preview_tabs::TabWindowManager::new(app, base_dir).open_tab(label, url)
    };
    #[cfg(not(windows))]
    let build = |_: &str, _: &str| {
        let _ = app;
        Ok(())
    };
    preview_tabs::tab_open_snapshot_with_builder(&mut registry, &url, TAB_CAP, build)
}

#[tauri::command]
pub(crate) async fn tab_close(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    close_preview_tab(&app, &state, &tab_id)
}

#[tauri::command]
pub(crate) async fn tab_switch(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    // Draw the published nonce before switching, so an entropy failure changes nothing.
    let fresh = state.fresh_nonce()?;
    // Rebind the active tab and a fresh nonce through the core callback.
    {
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_tabs::tab_switch(&mut registry, &tab_id, &mut |active, nonce| {
            let _ = (active, nonce); // nonce is tracked by TabRuntimeState below
        })?;
    }
    // Publish the fresh nonce on the single-preview state so the existing
    // broker commands bind to the active tab without changing their behavior.
    if let Some(preview_state) = app.try_state::<PreviewRuntimeState>() {
        preview_state.rebind_active_tab(&tab_id, fresh);
    }
    #[cfg(windows)]
    {
        preview_agent::tab_activated(&app, &tab_id);
        use tauri::Manager;
        if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
            bridge.stop_all(&app);
        }
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        let active_clip = registry
            .get(&tab_id)
            .map(|record| (record.bounds, record.corner_radii));
        let others: Vec<String> = registry
            .order()
            .iter()
            .filter(|label| label.as_str() != tab_id)
            .cloned()
            .collect();
        drop(registry);
        if let Some(preview_wv) = app.get_webview(&tab_id) {
            let _ = preview_wv.show();
            preview_tabs::notify_webview_visible(&preview_wv);
            if let Some((bounds, radii)) = active_clip {
                preview_tabs::apply_preview_corner_clip(&app, &preview_wv, bounds, radii);
            }
            preview_device::native::reassert(&preview_wv);
        }
        for label in others {
            if let Some(other) = app.get_webview(&label) {
                let _ = other.hide();
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn tab_set_bounds(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    bounds: preview::PreviewBounds,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let radii = match (bounds.bottom_left_radius, bounds.bottom_right_radius) {
        (None, None) => None,
        (bl, br) => Some((bl.unwrap_or(23.0), br.unwrap_or(23.0))),
    };
    {
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_tabs::tab_bounds_with_radii(
            &mut registry,
            &tab_id,
            (bounds.x, bounds.y, bounds.width, bounds.height),
            radii,
        )?;
    }
    #[cfg(windows)]
    {
        let physical = match (
            bounds.physical_x,
            bounds.physical_y,
            bounds.physical_width,
            bounds.physical_height,
        ) {
            (Some(px), Some(py), Some(pw), Some(ph)) if pw > 0 && ph > 0 => Some((px, py, pw, ph)),
            _ => None,
        };
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let manager = preview_tabs::TabWindowManager::new(app.clone(), base_dir);
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        let _ = registry.set_physical_bounds(&tab_id, physical);
        manager.set_bounds(&mut registry, &tab_id)?;
        drop(registry);
        preview_device::native::pane_changed(&app, &tab_id, bounds.width, bounds.height);
    }
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub(crate) async fn tab_set_visibility(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    visible: bool,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let clip_info = {
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_tabs::tab_visibility(&mut registry, &tab_id, visible)?;
        registry
            .get(&tab_id)
            .map(|record| (record.bounds, record.corner_radii))
    };
    #[cfg(windows)]
    {
        use tauri::Manager;
        let is_swapped = app
            .try_state::<webview2_bridge::WebView2BridgeState>()
            .is_some_and(|bridge| bridge.is_target_swapped(&tab_id));
        if !visible && is_swapped {
            if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
                bridge.stop_for_target(&app, &tab_id);
            }
        }
        if let Some(preview_wv) = app.get_webview(&tab_id) {
            if visible {
                if !is_swapped {
                    let _ = preview_wv.show();
                    preview_tabs::notify_webview_visible(&preview_wv);
                    if let Some((bounds, radii)) = clip_info {
                        preview_tabs::apply_preview_corner_clip(&app, &preview_wv, bounds, radii);
                    }
                }
                preview_device::native::reassert(&preview_wv);
            } else {
                // The shell holds popover glides back until this hide is confirmed, so report a failed hide.
                preview_wv.hide().map_err(|err| format!("{err}"))?;
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (&app, clip_info);
    Ok(())
}

#[tauri::command]
pub(crate) async fn tab_set_suspended(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    preview_state: tauri::State<'_, PreviewRuntimeState>,
    tab_id: String,
    suspended: bool,
) -> Result<(), String> {
    preview_tabs::validate_command_caller(webview.label(), &tab_id)?;
    {
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        if registry.get(&tab_id).is_none() {
            return Err("unknown_target".to_string());
        }
    }
    let suspend_lock = state.suspend_lock_for(&tab_id);
    let _guard = suspend_lock.lock().await;
    // Checked under the per-tab suspend lock, right before suspending, so the check is as fresh
    // as it can be. The broker's attach path cannot take this lock, so it is re-checked below too.
    #[cfg(windows)]
    if suspended && broker_target_attached(&preview_state, &tab_id).await {
        return Ok(());
    }
    #[cfg(not(windows))]
    let _ = &preview_state;
    let Some(preview_wv) = app.get_webview(&tab_id) else {
        return Ok(());
    };
    preview_com::set_tab_suspended_async(preview_wv.clone(), suspended).await?;
    // An automation client that attached while TrySuspend was in flight must not be left talking
    // to a frozen renderer: undo the suspend. Limits: this runs only if TrySuspend completed in
    // time.
    #[cfg(windows)]
    if suspended && broker_target_attached(&preview_state, &tab_id).await {
        preview_com::set_tab_suspended_async(preview_wv, false).await?;
    }
    Ok(())
}

/// True while `tab_id` must keep running: an agent session holds its control lease, or a CDP
/// automation peer is attached to it through the preview broker.
#[cfg(windows)]
async fn broker_target_attached(preview_state: &PreviewRuntimeState, tab_id: &str) -> bool {
    preview::agent_control_mode(tab_id) != preview::AgentControlMode::Idle
        || preview_state
            .broker_server
            .lock()
            .await
            .as_ref()
            .is_some_and(|server| server.is_target_attached(tab_id))
}
