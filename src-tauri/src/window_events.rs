//! Showing, minimizing and closing the main window, and the app's window event handler.

use tauri::{Manager, WindowEvent};

use crate::supervisor::Supervisor;
use crate::tray::MAIN_TRAY_ID;
use crate::{
    ahp_relay, attachment_picker, attention, desktop_settings, detached_pane, memory_governance,
    preview_com, webview2_bridge, window_state,
};

pub(crate) fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_window("main") {
        // Never leave the main window pinned above other applications (WS_EX_TOPMOST).
        let _ = window.set_always_on_top(false);
        let _ = window.unminimize();
        // Reveal before maximizing so Windows DWM computes work-area bounds on a visible
        // undecorated window rather than treating it as borderless fullscreen/topmost.
        let _ = window.show();
        if let Some(win_state) = app.try_state::<std::sync::Arc<window_state::WindowStateManager>>()
        {
            win_state.apply_pending_maximize(&window);
        }
        // Closing to the tray counted as minimizing; undo that before the window is used again.
        note_main_minimized(app, false);
        let _ = window.set_focus();
    }
}

/// Closes the main window to the tray when the user asked for that. Returns `false` when the window
/// should close for real, also when there is no tray icon to bring it back.
pub(crate) fn close_to_tray(window: &tauri::WebviewWindow) -> bool {
    let app = window.app_handle();
    let wanted = app
        .try_state::<desktop_settings::DesktopSettings>()
        .is_some_and(|settings| settings.close_to_tray());
    if !wanted || app.tray_by_id(MAIN_TRAY_ID).is_none() {
        return false;
    }
    if let Some(win_state) = app.try_state::<std::sync::Arc<window_state::WindowStateManager>>() {
        if win_state.is_closing() {
            return false;
        }
        let _ = win_state.capture_from_window(window);
        let _ = win_state.flush_sync();
    }
    if window.hide().is_err() {
        return false;
    }
    // Closing the main window closes its separate pane windows too; their tabs wait in the tray with it.
    detached_pane::request_close_all(app);
    note_main_minimized(app, true);
    true
}

/// Tells memory governance, the UI and the preview panes that the main window went out of sight or came
/// back. Minimizing and closing to the tray both count.
pub(crate) fn note_main_minimized(app: &tauri::AppHandle, minimized: bool) {
    if let Some(gov) = app.try_state::<memory_governance::MemoryGovernanceState>() {
        let action = gov.on_minimized_change(minimized);
        memory_governance::handle_governance_action(app, gov.inner(), action);
    }
    if let Some(min_state) = app.try_state::<MainWindowMinimizedState>() {
        if let Some(next_minimized) = min_state.update(minimized) {
            let _ = tauri::Emitter::emit_to(
                app,
                "main",
                WINDOW_MINIMIZED_EVENT,
                serde_json::json!({ "minimized": next_minimized }),
            );
        }
    }
    if let Some(lifecycle) = app.try_state::<preview_com::PreviewWindowLifecycleState>() {
        if lifecycle.record_minimized(minimized) {
            preview_com::nudge_rasterization_scale_and_resync(app);
        }
    }
}

/// Event emitted to `"main"` whenever the main window's minimized state transitions.
pub const WINDOW_MINIMIZED_EVENT: &str = "ura:window-minimized";

/// Tracks `"main"` window minimized state so `WINDOW_MINIMIZED_EVENT` emits strictly on transitions.
#[derive(Default)]
pub struct MainWindowMinimizedState(std::sync::atomic::AtomicBool);

impl MainWindowMinimizedState {
    pub fn update(&self, minimized: bool) -> Option<bool> {
        let prev = self.0.swap(minimized, std::sync::atomic::Ordering::AcqRel);
        if prev != minimized {
            Some(minimized)
        } else {
            None
        }
    }
}

/// Handles every window's events. Stopping the engine when the main window is destroyed blocks here.
pub(crate) fn handle(
    window: &tauri::Window,
    event: &WindowEvent,
    close_supervisor: &Supervisor,
    close_relay: &ahp_relay::AhpRelay,
) {
    if detached_pane::is_detached_window_label(window.label()) {
        // Focus moving from the main window to a detached pane keeps the app in the
        // foreground: feed it to memory governance so the trim scheduled by the main
        // window's blur is cancelled (and a blur here schedules one, as for main).
        if let WindowEvent::Focused(focused) = event {
            if let Some(gov) = window
                .app_handle()
                .try_state::<memory_governance::MemoryGovernanceState>()
            {
                let action = gov.on_focus_change(*focused);
                memory_governance::handle_governance_action(
                    window.app_handle(),
                    gov.inner(),
                    action,
                );
            }
        }
        // The main page still draws this window: it takes the tabs back before the window goes.
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            detached_pane::request_close(window.app_handle(), window.label());
        }
        return;
    }
    if window.label() != "main" {
        return;
    }
    match event {
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            if let Some(picks) = window.try_state::<attachment_picker::AttachmentPickState>() {
                picks.record_drop(paths);
            }
        }
        WindowEvent::Focused(focused) => {
            attention::note_focus(window.app_handle(), *focused);
            if let Some(gov) = window
                .app_handle()
                .try_state::<memory_governance::MemoryGovernanceState>()
            {
                let action = gov.on_focus_change(*focused);
                memory_governance::handle_governance_action(
                    window.app_handle(),
                    gov.inner(),
                    action,
                );
            }
            if *focused && !window.is_minimized().unwrap_or(false) {
                if let Some(min_state) = window.app_handle().try_state::<MainWindowMinimizedState>()
                {
                    if let Some(next_minimized) = min_state.update(false) {
                        let _ = tauri::Emitter::emit_to(
                            window.app_handle(),
                            "main",
                            WINDOW_MINIMIZED_EVENT,
                            serde_json::json!({ "minimized": next_minimized }),
                        );
                    }
                }
            }
        }
        WindowEvent::Moved(_) => {
            webview2_bridge::notify_parent_window_moved(window.app_handle());
            if let (Some(win_state), Some(main_win)) = (
                window
                    .app_handle()
                    .try_state::<std::sync::Arc<window_state::WindowStateManager>>(),
                window.app_handle().get_webview_window("main"),
            ) {
                if win_state.capture_from_window(&main_win) {
                    win_state.schedule_debounced_save();
                }
            }
        }
        WindowEvent::Resized(size) => {
            let minimized =
                size.width == 0 || size.height == 0 || window.is_minimized().unwrap_or(false);
            note_main_minimized(window.app_handle(), minimized);
            if !minimized {
                if let (Some(win_state), Some(main_win)) = (
                    window
                        .app_handle()
                        .try_state::<std::sync::Arc<window_state::WindowStateManager>>(),
                    window.app_handle().get_webview_window("main"),
                ) {
                    if win_state.capture_from_window(&main_win) {
                        win_state.schedule_debounced_save();
                    }
                }
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            if window
                .app_handle()
                .get_webview_window("main")
                .is_some_and(|main_win| close_to_tray(&main_win))
            {
                api.prevent_close();
                return;
            }
            if let (Some(win_state), Some(main_win)) = (
                window
                    .app_handle()
                    .try_state::<std::sync::Arc<window_state::WindowStateManager>>(),
                window.app_handle().get_webview_window("main"),
            ) {
                if win_state.handle_close_requested(&main_win) {
                    api.prevent_close();
                }
            }
        }
        WindowEvent::ScaleFactorChanged { .. } => {
            preview_com::nudge_rasterization_scale_and_resync(window.app_handle());
        }
        WindowEvent::Destroyed => {
            // Their views died with the main page, and an open window would keep the app running.
            detached_pane::destroy_all(window.app_handle());
            crate::control_pill::close(window.app_handle());
            if let Some(bridge) = window
                .app_handle()
                .try_state::<webview2_bridge::WebView2BridgeState>()
            {
                bridge.stop_all(window.app_handle());
            }
            // Closing the app stops the engine too (drain open turns briefly, then
            // force-kill). Blocking here keeps the process alive until the engine is gone.
            let sup = close_supervisor.clone();
            let relay = close_relay.clone();
            tauri::async_runtime::block_on(async move {
                relay.disconnect().await;
                let _ = sup.quit_engine(2_000).await;
            });
        }
        _ => {}
    }
}

#[cfg(test)]
mod main_window_minimized_tests {
    use super::MainWindowMinimizedState;

    #[test]
    fn emits_only_on_minimize_and_restore_transitions() {
        let state = MainWindowMinimizedState::default();
        assert_eq!(state.update(false), None);
        assert_eq!(state.update(true), Some(true));
        assert_eq!(state.update(true), None);
        assert_eq!(state.update(false), Some(false));
        assert_eq!(state.update(false), None);
    }
}
