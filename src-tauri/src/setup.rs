//! The Tauri setup hook: managed state, tray, engine event sinks, abort hotkey and engine start.

use tauri::Manager;

use crate::engine_boot::spawn_engine_lifecycle;
#[cfg(windows)]
use crate::preview_agent;
use crate::preview_runtime::{TabRuntimeState, TAB_CAP};
use crate::supervisor::Supervisor;
use crate::tray::build_tray;
use crate::{
    attention, desktop_settings, host_bridge, hotkey, preview_com, preview_events, preview_tabs,
    secrets, supervisor, window_state,
};

/// What the setup hook needs from `run()`.
pub(crate) struct SetupContext {
    pub(crate) dev_instance: Option<String>,
    pub(crate) supervisor: Supervisor,
    pub(crate) tray_supervisor: Supervisor,
}

/// Runs once before the window is shown. A new boot step that must come before anything else, such as a
/// safe-mode check, goes first here.
pub(crate) fn run(
    app: &mut tauri::App,
    context: SetupContext,
) -> Result<(), Box<dyn std::error::Error>> {
    let SetupContext {
        dev_instance: setup_dev_instance,
        supervisor: setup_supervisor,
        tray_supervisor,
    } = context;
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let identifier = app.config().identifier.clone();
    let vault_root = secrets::resolve_data_root(
        &identifier,
        app.path().local_data_dir().ok(),
        app.path().app_local_data_dir().ok(),
    );
    if vault_root.is_none() {
        eprintln!("usagii: no local data directory; the profile secret vault is disabled");
    }
    app.manage(secrets::SystemProfileSecretVault::new(
        vault_root,
        secrets::OsKeychainMasterKeyBackend::new(identifier),
    ));
    if let Some(ref inst) = setup_dev_instance {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_title(&format!("Usagii [dev:{inst}]"));
        }
    }
    let state_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("usagii"));
    app.manage(desktop_settings::DesktopSettings::new(&state_dir));
    let win_state = std::sync::Arc::new(window_state::WindowStateManager::new(state_dir));
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(false);
        win_state.restore_bounds(&window);
    }
    app.manage(win_state);
    build_tray(app, tray_supervisor.clone())?;
    attention::setup(app.handle());
    let genui_app = app.handle().clone();
    setup_supervisor.set_push_sink(std::sync::Arc::new(move |line: String| {
        if host_bridge::intercept(&genui_app, &line) {
            return;
        }
        let _ = tauri::Emitter::emit_to(&genui_app, "main", supervisor::GENUI_FRAME_EVENT, line);
    }));
    let reconnect_app = app.handle().clone();
    setup_supervisor.set_reconnect_sink(std::sync::Arc::new(move || {
        let _ = tauri::Emitter::emit_to(
            &reconnect_app,
            "main",
            supervisor::ENGINE_RECONNECTED_EVENT,
            (),
        );
        #[cfg(windows)]
        preview_agent::announce_all_tabs(&reconnect_app);
    }));
    app.manage(preview_events::TabEventState::new(std::sync::Arc::new(
        preview_events::TauriEventSink::new(app.handle().clone()),
    )));
    #[cfg(windows)]
    {
        let opener_app = app.handle().clone();
        app.manage(preview_com::NewTabOpener::new(move |opener, url| {
            let state = opener_app
                .try_state::<TabRuntimeState>()
                .ok_or_else(|| "operation_failed".to_string())?;
            // try_lock: this runs on the UI thread, and tab_open holds the
            // registry lock while add_child waits on that same thread.
            let mut registry = state
                .registry
                .try_lock()
                .map_err(|_| "operation_failed".to_string())?;
            let base_dir = opener_app
                .path()
                .app_local_data_dir()
                .map_err(|_| "operation_failed".to_string())?;
            let manager = preview_tabs::TabWindowManager::new(opener_app.clone(), base_dir);
            preview_tabs::tab_open_from_page(
                &mut registry,
                opener,
                url,
                TAB_CAP,
                |label, url| manager.open_tab(label, url),
                opener_app
                    .try_state::<preview_events::TabEventState>()
                    .as_deref(),
            )
        }));
    }
    if let Err(err) = app
        .global_shortcut()
        .register(hotkey::DEFAULT_ABORT_SHORTCUT)
    {
        eprintln!(
            "usagii: abort hotkey registration conflict ({}): {err}",
            hotkey::DEFAULT_ABORT_SHORTCUT
        );
    }
    // The window stays hidden until the engine is attached and UI paints (see ShellGate).
    // Preview environment pre-warm runs ~1000ms after first paint inside ShellGate.
    spawn_engine_lifecycle(app.handle().clone(), setup_supervisor.clone());
    Ok(())
}
