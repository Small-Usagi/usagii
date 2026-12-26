//! Tauri commands the main window can call, grouped by area, and their caller checks.
//!
//! Every command is registered in `run()` (`src/lib.rs`).

pub(crate) mod engine;
pub(crate) mod preview;
pub(crate) mod secrets;
pub(crate) mod system;
pub(crate) mod tab_nav;
pub(crate) mod tab_tools;
pub(crate) mod tabs;
pub(crate) mod window;

/// Refuses any webview but the main window. The AHP commands and `shell_ready` answer differently, so
/// they check the label themselves.
pub(crate) fn require_main_window(webview: &tauri::Webview) -> Result<(), String> {
    if webview.label() == "main" {
        Ok(())
    } else {
        Err("unauthorized_window".to_string())
    }
}
