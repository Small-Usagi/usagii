//! `tab_*` commands for the browser toolbar: devtools, zoom, find, device emulation and capture.

use tauri::Manager;

use crate::commands::require_main_caller;
use crate::preview_ipc::TabFindOpts;
use crate::preview_runtime::{active_tab_id, resolve_target_tab_id, tab_com_port, TabRuntimeState};
use crate::{preview, preview_com, preview_device, preview_tabs};

#[tauri::command]
pub(crate) async fn tab_open_devtools(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    user_initiated: Option<bool>,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    if !preview_tabs::is_preview_tab_label(&tab_id) {
        return Err("forbidden_target".to_string());
    }
    let id = active_tab_id(&state)?;
    if id != tab_id {
        return Err("unknown_target".to_string());
    }
    preview_com::open_devtools(&tab_id, user_initiated.unwrap_or(true), |label| {
        #[cfg(windows)]
        {
            use tauri::Manager;
            let target = webview
                .app_handle()
                .get_webview(label)
                .ok_or_else(|| "unknown_target".to_string())?;
            // Separate in-process DevTools window only; never main, no debug port.
            target.open_devtools();
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = label;
            Err("operation_failed".to_string())
        }
    })
}

#[tauri::command]
pub(crate) async fn tab_set_zoom(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
    factor: f64,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let target = resolve_target_tab_id(&state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::set_zoom(&port, &target, factor)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, factor);
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
pub(crate) async fn tab_clear_data(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let active = active_tab_id(&state)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &active, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::clear_data(&port, &active)
    }
    #[cfg(not(windows))]
    {
        let _ = active;
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
pub(crate) async fn tab_find(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
    text: String,
    opts: Option<TabFindOpts>,
) -> Result<String, String> {
    require_main_caller(&webview)?;
    let _ = opts;
    let target = resolve_target_tab_id(&state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::find_in_page(&port, &target, &text)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, text);
        Err("find_unsupported".to_string())
    }
}

#[tauri::command]
pub(crate) async fn tab_runtime_capabilities(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
) -> Result<preview_com::PreviewFeatureSupport, String> {
    require_main_caller(&webview)?;
    if !preview_tabs::is_preview_tab_label(&tab_id) {
        return Err("forbidden_target".to_string());
    }
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &tab_id, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::probe_runtime_features(&port, &tab_id)
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        Ok(preview_com::detect_preview_features(
            preview_com::RuntimeFeatureFlags {
                has_webview2_13: false,
                has_webview2_15: false,
                has_webview2_28: false,
            },
        ))
    }
}

#[tauri::command]
pub(crate) async fn tab_set_color_scheme(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    scheme: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let active = active_tab_id(&state)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &active, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::set_color_scheme(&port, &active, &scheme)
    }
    #[cfg(not(windows))]
    {
        let _ = (active, scheme);
        Err("operation_failed".to_string())
    }
}

/// Emulates `device` in a tab, or nothing for `null`. The toolbar's side of the device store.
#[tauri::command]
pub(crate) async fn tab_set_device(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    device: Option<preview_device::DeviceState>,
) -> Result<preview_device::DeviceSnapshot, String> {
    require_main_caller(&webview)?;
    let target = resolve_target_tab_id(&state, Some(tab_id))?;
    #[cfg(windows)]
    {
        let child = webview
            .app_handle()
            .get_webview(&target)
            .ok_or_else(|| "unknown_target".to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            let user = preview_device::DeviceWriter::User;
            preview_device::native::set(&child, device, user, None)
        })
        .await
        .map_err(|_| "operation_failed".to_string())?
        .map_err(|error| error.code().to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (target, device);
        Err("unsupported".to_string())
    }
}

/// The device a tab emulates now, e.g. for a toolbar that just mounted.
#[tauri::command]
pub(crate) async fn tab_get_device(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
) -> Result<preview_device::DeviceSnapshot, String> {
    require_main_caller(&webview)?;
    let target = resolve_target_tab_id(&state, Some(tab_id))?;
    Ok(preview_device::device_store().snapshot(&target))
}

/// Minimal RFC 4648 base64 decoder used to convert CDP screenshot payloads into raw binary
/// `tauri::ipc::Response` frames without Serde JSON byte-array serialization.
pub(crate) fn decode_base64_bytes(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() / 4).saturating_mul(3));
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            break;
        }
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("invalid_base64".to_string()),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

#[tauri::command]
pub(crate) async fn tab_capture_preview(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    require_main_caller(&webview)?;
    let target = resolve_target_tab_id(&state, tab_id)?;
    #[cfg(windows)]
    {
        let child = webview
            .app_handle()
            .get_webview(&target)
            .ok_or_else(|| "unknown_target".to_string())?;
        let raw = preview::WebView2CdpBackend::new(child).call_devtools_protocol_method(
            "Page.captureScreenshot",
            r#"{"format":"jpeg","quality":85}"#,
        )?;
        let parsed: serde_json::Value =
            serde_json::from_str(&raw).map_err(|err| format!("operation_failed: {err}"))?;
        let data = parsed
            .get("data")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "operation_failed".to_string())?;
        let jpeg_bytes =
            decode_base64_bytes(data).map_err(|err| format!("operation_failed: {err}"))?;
        Ok(tauri::ipc::Response::new(jpeg_bytes))
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("operation_failed".to_string())
    }
}
