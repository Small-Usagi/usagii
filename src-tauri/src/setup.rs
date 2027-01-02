//! The Tauri setup hook: managed state, tray, engine event sinks, the stop keys and engine start.

use tauri::Manager;

use crate::ahp_relay::AhpRelay;
use crate::engine_boot::spawn_engine_lifecycle;
#[cfg(windows)]
use crate::preview_agent;
use crate::preview_runtime::{TabRuntimeState, TAB_CAP};
use crate::supervisor::Supervisor;
use crate::tray::build_tray;
use crate::{
    attention, desktop_settings, detached_pane, host_bridge, hotkey, preview_com, preview_events,
    preview_tabs, secrets, supervisor, window_backdrop, window_state,
};

/// What the setup hook needs from `run()`.
pub(crate) struct SetupContext {
    pub(crate) dev_instance: Option<String>,
    pub(crate) supervisor: Supervisor,
    pub(crate) tray_supervisor: Supervisor,
    pub(crate) abort_relay: AhpRelay,
}

/// Creates `main` from its `tauri.conf.json` entry (`"create": false`): only a window built in code can answer the
/// page's `window.open`, which is how a pane moves to a window of its own.
fn create_main_window(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == detached_pane::MAIN_WINDOW_LABEL)
        .cloned()
        .ok_or("tauri.conf.json has no main window")?;
    let handle = app.handle().clone();
    tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
        .on_new_window(move |url, features| {
            detached_pane::handle_new_window(&handle, &url, features)
        })
        .build()?;
    Ok(())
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
        abort_relay,
    } = context;
    create_main_window(app)?;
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
    let desktop = desktop_settings::DesktopSettings::new(&state_dir);
    let translucent_window = desktop.translucent_window();
    app.manage(desktop);
    let win_state = std::sync::Arc::new(window_state::WindowStateManager::new(state_dir));
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(false);
        window_backdrop::apply(&window, translucent_window);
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
    let abort_supervisor = setup_supervisor.clone();
    hotkey::set_up(
        Box::new(hotkey::PluginRegistrar(app.handle().clone())),
        Box::new(move || {
            let (sup, relay) = (abort_supervisor.clone(), abort_relay.clone());
            tauri::async_runtime::spawn(async move {
                // Fast path: AHP aborts never queue behind the v1 supervisor mutex.
                if relay.is_connected().await {
                    relay.abort_running().await;
                }
                // Backstop: v1 abort.all covers turns AHP has not observed. On a connection of
                // its own, so stopping neither waits for nor holds up the window's requests.
                let _ = sup.request_side_frame(hotkey::ABORT_ALL_FRAME).await;
            });
        }),
    );
    // The window stays hidden until the engine is attached and UI paints (see ShellGate).
    // Preview environment pre-warm runs ~1000ms after first paint inside ShellGate.
    spawn_engine_lifecycle(app.handle().clone(), setup_supervisor.clone());
    Ok(())
}
