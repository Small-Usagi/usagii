//! Window close and desktop settings commands.

use tauri::State;

use crate::commands::{require_main_caller, require_main_window};
use crate::{desktop_settings, window_state};

/// Signals that the UI finished flushing pending drafts/layout in response to `app:before-close`.
#[tauri::command]
pub(crate) fn app_close_flush_ack(
    webview: tauri::Webview,
    window_state: State<'_, std::sync::Arc<window_state::WindowStateManager>>,
) -> Result<(), String> {
    require_main_window(&webview)?;
    window_state.notify_close_flush_ack();
    Ok(())
}

/// Reads the settings the host itself obeys (startup entry, close to tray).
#[tauri::command]
pub(crate) fn desktop_settings_get(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    settings: State<'_, desktop_settings::DesktopSettings>,
) -> Result<desktop_settings::DesktopSettingsSnapshot, String> {
    require_main_caller(&webview)?;
    Ok(desktop_settings::DesktopSettingsSnapshot {
        open_at_startup: desktop_settings::open_at_startup(&app.package_info().name)?,
        close_to_tray: settings.close_to_tray(),
    })
}

/// Changes one or both host settings and returns what is really in effect afterwards.
#[tauri::command]
pub(crate) fn desktop_settings_set(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    settings: State<'_, desktop_settings::DesktopSettings>,
    patch: desktop_settings::DesktopSettingsPatch,
) -> Result<desktop_settings::DesktopSettingsSnapshot, String> {
    require_main_caller(&webview)?;
    if let Some(on) = patch.open_at_startup {
        desktop_settings::set_open_at_startup(&app.package_info().name, on)?;
    }
    if let Some(on) = patch.close_to_tray {
        settings.set_close_to_tray(on)?;
    }
    desktop_settings_get(app, webview, settings)
}
