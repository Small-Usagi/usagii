//! Tray icon and quitting from it.

use tauri::Manager;

use crate::supervisor::Supervisor;
use crate::window_events::show_main_window;
use crate::window_state;

pub(crate) const MAIN_TRAY_ID: &str = "main-tray";

/// Quits for real (tray menu). Takes the same way out as closing the window, so pending UI work is
/// flushed first; asking again while that is running, or with no window, stops the app directly.
fn quit_app(app: &tauri::AppHandle, supervisor: &Supervisor) {
    if let (Some(win_state), Some(window)) = (
        app.try_state::<std::sync::Arc<window_state::WindowStateManager>>(),
        app.get_webview_window("main"),
    ) {
        if win_state.handle_close_requested(&window) {
            return;
        }
    }
    let sup = supervisor.clone();
    tauri::async_runtime::block_on(async move {
        let _ = sup.quit_engine(2_000).await;
    });
    app.exit(0);
}

/// Tray icon: left click shows the window; the menu offers Stop everything while an agent controls the
/// computer (`control_pill.rs` turns it on and off), Show and Quit. Quit stops the
/// engine (drain briefly, then force-kill) before the app exits, so nothing is left running.
/// With close to tray on, this Quit is how the app is closed for real.
pub(crate) fn build_tray(app: &tauri::App, supervisor: Supervisor) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let stop = MenuItem::with_id(app, "tray-stop", crate::control_pill::STOP_TEXT, false, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let show = MenuItem::with_id(app, "tray-show", "Show Usagii", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Quit Usagii", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&stop, &line, &show, &quit])?;
    let mut tray = TrayIconBuilder::with_id(MAIN_TRAY_ID)
        .tooltip("Usagii")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "tray-stop" => crate::hotkey::stop_now(),
            "tray-show" => show_main_window(app),
            "tray-quit" => quit_app(app, &supervisor),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    // Also without a tray icon: the pill doesn't need one.
    crate::control_pill::set_up(app.handle().clone(), stop);
    tray.build(app)?;
    Ok(())
}
