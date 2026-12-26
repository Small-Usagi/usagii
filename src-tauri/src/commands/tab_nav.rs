//! `tab_*` commands that navigate a browser tab.

use tauri::Manager;

use crate::commands::require_main_caller;
#[cfg(windows)]
use crate::preview_agent;
use crate::preview_runtime::{resolve_target_tab_id, tab_com_port, TabRuntimeState};
use crate::{preview, preview_broker, preview_ipc, preview_tabs};

// ---- M11 navigation command wrappers (S11.14) ----------------------------

#[tauri::command]
pub(crate) async fn tab_navigate(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    url: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    // The address bar is the user's: an agent driving this tab loses it before the page changes.
    #[cfg(windows)]
    if registry.get(&tab_id).is_some() && tauri::Url::parse(&url).is_ok() {
        preview_agent::note_human_input(
            webview.app_handle(),
            &tab_id,
            preview_broker::HumanInputKind::Navigation,
        );
    }
    #[cfg(windows)]
    let navigate = |label: &str, url: &str| {
        let target = webview.app_handle().get_webview(label)?;
        Some(
            tauri::Url::parse(url)
                .map_err(|err| err.to_string())
                .and_then(|url| target.navigate(url).map_err(|err| err.to_string())),
        )
    };
    #[cfg(not(windows))]
    let navigate = |_: &str, _: &str| Some(Err("operation_failed".to_string()));
    preview::note_explicit_preview_navigation(&tab_id, &url);
    let result = preview_tabs::tab_navigate(&registry, &tab_id, &url, navigate);
    if result.is_err() {
        preview::clear_explicit_preview_navigation(&tab_id);
    }
    result
}

#[tauri::command]
pub(crate) async fn tab_back(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_history_command(
        &webview,
        &state,
        tab_id,
        preview_ipc::HistoryDirection::Back,
    )
}

fn tab_history_command(
    webview: &tauri::Webview,
    state: &TabRuntimeState,
    tab_id: Option<String>,
    direction: preview_ipc::HistoryDirection,
) -> Result<(), String> {
    require_main_caller(webview)?;
    let target = resolve_target_tab_id(state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, state)
            .ok_or_else(|| "unknown_target".to_string())?;
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_agent::note_human_input(
            webview.app_handle(),
            &target,
            preview_broker::HumanInputKind::Navigation,
        );
        preview::allow_next_preview_navigation(&target);
        let result = preview_ipc::tab_history_move(&registry, &target, direction, &port);
        if result.is_err() {
            preview::clear_next_preview_navigation(&target);
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (target, direction);
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
pub(crate) async fn tab_forward(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_history_command(
        &webview,
        &state,
        tab_id,
        preview_ipc::HistoryDirection::Forward,
    )
}

#[tauri::command]
pub(crate) async fn tab_reload(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_page_command(&webview, &state, tab_id, preview_ipc::PageAction::Reload)
}

fn tab_page_command(
    webview: &tauri::Webview,
    state: &TabRuntimeState,
    tab_id: Option<String>,
    action: preview_ipc::PageAction,
) -> Result<(), String> {
    require_main_caller(webview)?;
    let target = resolve_target_tab_id(state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, state)
            .ok_or_else(|| "unknown_target".to_string())?;
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_ipc::tab_page_action(&registry, &target, action, &port)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, action);
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
pub(crate) async fn tab_stop(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_page_command(&webview, &state, tab_id, preview_ipc::PageAction::Stop)
}

#[tauri::command]
pub(crate) async fn tab_hard_reload(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let active = {
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_ipc::hard_reload_target(&registry, tab_id)?
    };
    #[cfg(windows)]
    {
        use tauri::Manager;
        let webview = webview
            .app_handle()
            .get_webview(&active)
            .ok_or_else(|| "unknown_target".to_string())?;
        let backend = preview::WebView2CdpBackend::new(webview);
        let _reply =
            backend.call_devtools_protocol_method("Page.reload", r#"{"ignoreCache":true}"#)?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = active;
        Err("operation_failed".to_string())
    }
}
