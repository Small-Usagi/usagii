//! `preview_*` commands: the single preview browser.

use tauri::Manager;

use crate::commands::engine::wait_for_open_profile;
use crate::commands::require_main_window;
use crate::preview_ipc::{build_preview_status_dto, PreviewBrokerStatusDto};
use crate::preview_runtime::{evaluate_runtime_isolation, PreviewRuntimeState};
use crate::supervisor::Supervisor;
use crate::{open_profile, preview, preview_broker, preview_stack, user, webview2_bridge};

fn apply_preview_bounds(
    preview_wv: &tauri::Webview,
    bounds: &preview::PreviewBounds,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let app = preview_wv.app_handle();
        let (px, py, pw, ph) = match (
            bounds.physical_x,
            bounds.physical_y,
            bounds.physical_width,
            bounds.physical_height,
        ) {
            (Some(px), Some(py), Some(pw), Some(ph)) if pw > 0 && ph > 0 => {
                (px, py, pw as i32, ph as i32)
            }
            _ => {
                let scale = app
                    .get_window("main")
                    .and_then(|win| win.scale_factor().ok())
                    .unwrap_or(1.0);
                (
                    (bounds.x.max(0.0) * scale).round() as i32,
                    (bounds.y.max(0.0) * scale).round() as i32,
                    (bounds.width.max(1.0) * scale).round().max(1.0) as i32,
                    (bounds.height.max(1.0) * scale).round().max(1.0) as i32,
                )
            }
        };
        let radii = match (bounds.bottom_left_radius, bounds.bottom_right_radius) {
            (None, None) => (0.0, 0.0),
            (bl, br) => (bl.unwrap_or(23.0), br.unwrap_or(23.0)),
        };
        if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
            bridge.set_target_bounds(preview_wv.label(), px, py, pw, ph);
            bridge.set_target_corner_radii(preview_wv.label(), radii);
            if bridge.is_target_swapped(preview_wv.label()) {
                let _ = webview2_bridge::resize_parked_webview(preview_wv, app);
                return Ok(());
            }
        }
        webview2_bridge::move_webview_with_region(app, preview_wv, (px, py, pw, ph), radii)
    }
    #[cfg(not(target_os = "windows"))]
    {
        preview_wv
            .set_bounds(tauri::Rect {
                position: tauri::LogicalPosition::new(bounds.x.max(0.0), bounds.y.max(0.0)).into(),
                size: tauri::LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)).into(),
            })
            .map_err(|err| format!("preview set_bounds failed: {err}"))
    }
}

/// Opens or reuses the isolated `"preview"` WebView2 child webview inside `"main"` (main webview only).
#[tauri::command]
pub(crate) async fn preview_open(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    url: String,
    bounds: Option<preview::PreviewBounds>,
) -> Result<PreviewBrokerStatusDto, String> {
    require_main_window(&webview)?;
    if !preview::is_allowed_preview_url(&url) {
        return Err("forbidden_target".to_string());
    }
    #[cfg(windows)]
    {
        let parsed = tauri::Url::parse(&url).map_err(|_| "forbidden_target".to_string())?;
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let main_dir = base_dir.join("main-webview2");
        let preview_dir = open_profile::open_browser_dir(&base_dir)?;
        let (proof, verdict) = evaluate_runtime_isolation(&main_dir, &preview_dir);
        if verdict != preview::IsolationVerdict::Proven {
            return Err("automation_blocked".to_string());
        }

        let existed = app.get_webview(preview::PREVIEW_WINDOW_LABEL).is_some();
        let preview_wv = preview::ensure_isolated_preview_window(
            &app,
            &url,
            &main_dir,
            &base_dir,
            bounds.clone(),
        )?;
        if existed {
            preview::note_explicit_preview_navigation(preview::PREVIEW_WINDOW_LABEL, &url);
            if let Err(err) = preview_wv.navigate(parsed) {
                preview::clear_explicit_preview_navigation(preview::PREVIEW_WINDOW_LABEL);
                return Err(format!("preview navigate failed: {err}"));
            }
        }
        if let Some(ref next_bounds) = bounds {
            let _ = apply_preview_bounds(&preview_wv, next_bounds);
        }
        let _ = preview_stack::show(&preview_wv);
        let sid = user::current_user_sid().map_err(|_| "unauthorized_peer".to_string())?;
        let session_id = preview_broker::current_process_session_id()
            .map_err(|_| "unauthorized_peer".to_string())?;
        let pipe_name = format!(r"\\.\pipe\usagii-preview-{sid}-{}", std::process::id());

        let state = app
            .try_state::<PreviewRuntimeState>()
            .ok_or_else(|| "automation_blocked".to_string())?;
        let attach_nonce = state
            .attach_nonce
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        {
            let mut server_guard = state.broker_server.lock().await;
            if server_guard.is_none() {
                let broker = std::sync::Arc::new(preview_broker::PreviewCdpBroker::new(
                    preview_broker::SameUserPeerVerifier {
                        expected_sid: sid,
                        expected_session_id: session_id,
                        expected_pid: None,
                    },
                    preview::WebView2CdpBackend::new(preview_wv),
                    preview::PREVIEW_WINDOW_LABEL.to_string(),
                    attach_nonce.clone(),
                    proof,
                ));
                let bound = preview_broker::Win32PipeBrokerServer::bind(&pipe_name, broker)
                    .await
                    .map_err(|err| err.code.as_str().to_string())?;
                *server_guard = Some(bound);
            }
        }
        if let Ok(mut guard) = state.broker_pipe.lock() {
            *guard = Some(pipe_name.clone());
        }
        let generation = state.record_navigation(&url);
        Ok(build_preview_status_dto(
            &verdict,
            url,
            generation,
            pipe_name,
            attach_nonce,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("automation_blocked".to_string())
    }
}

/// Navigates the isolated `"preview"` child webview to an allowed URL (main webview only),
/// lazily opening the isolated child webview first if it has not been created yet.
#[tauri::command]
pub(crate) async fn preview_navigate(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    url: String,
    bounds: Option<preview::PreviewBounds>,
) -> Result<PreviewBrokerStatusDto, String> {
    require_main_window(&webview)?;
    if !preview::is_allowed_preview_url(&url) {
        return Err("forbidden_target".to_string());
    }
    let parsed = tauri::Url::parse(&url).map_err(|_| "forbidden_target".to_string())?;
    let Some(preview_wv) = app.get_webview(preview::PREVIEW_WINDOW_LABEL) else {
        return preview_open(app, webview, url, bounds).await;
    };
    preview::note_explicit_preview_navigation(preview::PREVIEW_WINDOW_LABEL, &url);
    if let Err(err) = preview_wv.navigate(parsed) {
        preview::clear_explicit_preview_navigation(preview::PREVIEW_WINDOW_LABEL);
        return Err(format!("preview navigate failed: {err}"));
    }
    if let Some(ref next_bounds) = bounds {
        let _ = apply_preview_bounds(&preview_wv, next_bounds);
    }
    let _ = preview_stack::show(&preview_wv);

    #[cfg(windows)]
    {
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let main_dir = base_dir.join("main-webview2");
        let preview_dir = open_profile::open_browser_dir(&base_dir)?;
        let (_, verdict) = evaluate_runtime_isolation(&main_dir, &preview_dir);
        let state = app
            .try_state::<PreviewRuntimeState>()
            .ok_or_else(|| "automation_blocked".to_string())?;
        let sid = user::current_user_sid().unwrap_or_else(|_| "local".to_string());
        let pipe_name = state
            .broker_pipe
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| format!(r"\\.\pipe\usagii-preview-{sid}-{}", std::process::id()));
        let attach_nonce = state
            .attach_nonce
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let generation = state.record_navigation(&url);
        Ok(build_preview_status_dto(
            &verdict,
            url,
            generation,
            pipe_name,
            attach_nonce,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("automation_blocked".to_string())
    }
}

/// Updates the embedded `"preview"` child webview bounds to match its viewport slot (main webview only).
#[tauri::command]
pub(crate) async fn preview_set_bounds(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    bounds: preview::PreviewBounds,
) -> Result<(), String> {
    require_main_window(&webview)?;
    if let Some(preview_wv) = app.get_webview(preview::PREVIEW_WINDOW_LABEL) {
        apply_preview_bounds(&preview_wv, &bounds)?;
    }
    Ok(())
}

/// Hides or shows the isolated `"preview"` child webview when shell sheets cover the viewport (R13).
#[tauri::command]
pub(crate) async fn preview_set_visibility(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    visible: bool,
) -> Result<(), String> {
    require_main_window(&webview)?;
    if let Some(preview_wv) = app.get_webview(preview::PREVIEW_WINDOW_LABEL) {
        if visible {
            preview_stack::show(&preview_wv).map_err(|err| format!("{err}"))?;
        } else {
            preview_wv.hide().map_err(|err| format!("{err}"))?;
        }
    }
    Ok(())
}

/// Transfers explicit keyboard focus between the trusted shell and the `"preview"` child webview or a
/// browser tab's view (R13).
#[tauri::command]
pub(crate) async fn preview_focus(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target: Option<String>,
) -> Result<(), String> {
    require_main_window(&webview)?;
    let resolved_target = target.unwrap_or_else(|| preview::PREVIEW_WINDOW_LABEL.to_string());
    let focus_label = match resolved_target.as_str() {
        "preview" => preview::PREVIEW_WINDOW_LABEL,
        "main" => "main",
        tab if crate::preview_tabs::is_preview_tab_label(tab) => tab,
        _ => return Err("forbidden_target".to_string()),
    };
    if let Some(target_wv) = app.get_webview(focus_label) {
        target_wv.set_focus().map_err(|err| format!("{err}"))?;
    }
    Ok(())
}

/// Reports the current isolation verdict and broker status without enabling global flags.
#[tauri::command]
pub(crate) async fn preview_broker_status(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    supervisor: tauri::State<'_, Supervisor>,
) -> Result<PreviewBrokerStatusDto, String> {
    require_main_window(&webview)?;
    // The browser's folder belongs to the open profile, and the shell asks before the engine has named it. It asks
    // only once, so failing here would leave the browser blocked until a reload.
    wait_for_open_profile(&supervisor).await?;
    let state = app.try_state::<PreviewRuntimeState>();
    let attach_nonce = state
        .as_ref()
        .map(|s| s.attach_nonce.lock().map(|g| g.clone()).unwrap_or_default())
        .unwrap_or_default();
    let current_url = state
        .as_ref()
        .map(|s| s.current_url_snapshot())
        .unwrap_or_else(|| "http://127.0.0.1:4173/".to_string());
    let generation = state.as_ref().map(|s| s.generation_snapshot()).unwrap_or(1);
    #[cfg(windows)]
    {
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let main_dir = base_dir.join("main-webview2");
        let preview_dir = open_profile::open_browser_dir(&base_dir)?;
        let (_, verdict) = evaluate_runtime_isolation(&main_dir, &preview_dir);
        let sid = user::current_user_sid().unwrap_or_else(|_| "local".to_string());
        let pipe_name = state
            .and_then(|s| s.broker_pipe.lock().ok().and_then(|g| g.clone()))
            .unwrap_or_else(|| format!(r"\\.\pipe\usagii-preview-{sid}-{}", std::process::id()));
        Ok(build_preview_status_dto(
            &verdict,
            current_url,
            generation,
            pipe_name,
            attach_nonce,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(build_preview_status_dto(
            &preview::IsolationVerdict::Blocked(vec!["brokered_pipe_only"]),
            current_url,
            generation,
            String::new(),
            attach_nonce,
        ))
    }
}
