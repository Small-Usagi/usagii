//! Usagii desktop shell (Tauri v2 host).

pub mod ahp_relay;
pub mod attachment_picker;
pub mod attention;
pub mod clipboard_guard;
mod commands;
pub mod computer;
pub mod desktop_settings;
pub mod detached_pane;
mod engine_boot;
pub mod engine_link;
pub mod env_compat;
pub mod fonts;
pub mod host_bridge;
pub mod hotkey;
pub mod legacy_migration;
pub mod memory_governance;
pub mod native_key_prompt;
pub mod open_profile;
pub mod pipe;
pub mod platform;
pub mod preview;
#[cfg(windows)]
pub mod preview_agent;
pub mod preview_broker;
pub mod preview_com;
pub mod preview_device;
pub mod preview_devtools_dock;
pub mod preview_events;
pub mod preview_ipc;
mod preview_runtime;
pub mod preview_tabs;
pub mod private_key;
pub mod profile_switch;
pub mod protocol;
pub mod provider_keys;
pub mod secrets;
mod setup;
pub mod supervisor;
mod tray;
mod updater;
pub mod user;
pub mod webview2_bridge;
mod window_events;
pub mod window_state;

use tauri::Manager;

use crate::engine_boot::{resolve_engine_spawn, EngineStatusState, ShellGate};
use crate::preview_runtime::{
    close_preview_tab, close_single_preview, evaluate_runtime_isolation, PreviewRuntimeState,
    TabRuntimeState,
};
use crate::supervisor::Supervisor;
use crate::window_events::show_main_window;

pub use crate::engine_boot::ENGINE_STATUS_EVENT;
pub use crate::window_events::{MainWindowMinimizedState, WINDOW_MINIMIZED_EVENT};

/// Builds and runs the Tauri application; exits with code 1 if it cannot start.
pub fn run() {
    let sid = user::current_user_sid().unwrap_or_else(|_| "local".to_string());
    // In debug builds, `USAGII_DEV_INSTANCE` scopes the engine pipe/mutex so a worktree
    // `tauri dev` can run side-by-side with another Usagii instance without attaching to
    // or terminating its engine. Ignored in release builds.
    let dev_instance = if cfg!(debug_assertions) {
        let raw = std::env::var("USAGII_DEV_INSTANCE").ok();
        user::sanitize_dev_instance(raw.as_deref())
    } else {
        None
    };
    let pipe_name = user::pipe_name_for_sid_with_instance(&sid, dev_instance.as_deref());
    let lock_name = user::lock_name_for_sid_with_instance(&sid, dev_instance.as_deref());

    // Before the Builder: config windows create their WebView2 profile during app setup.
    // Skip legacy user-data migrations for isolated dev instances.
    if dev_instance.is_none() {
        legacy_migration::run_startup_migrations(&user::legacy_lock_name_for_sid(&sid));
    }
    let (spawn_cfg, force_fresh_on_start) = resolve_engine_spawn();
    let mut supervisor = Supervisor::new(pipe_name.clone(), lock_name, spawn_cfg)
        .with_force_fresh_on_start(force_fresh_on_start);
    if dev_instance.is_none() {
        supervisor = supervisor.with_legacy_lock_name(user::legacy_lock_name_for_sid(&sid));
    }
    let close_supervisor = supervisor.clone();
    let abort_supervisor = supervisor.clone();
    let tray_supervisor = supervisor.clone();
    let setup_supervisor = supervisor.clone();
    let setup_dev_instance = dev_instance.clone();
    let relay = ahp_relay::AhpRelay::new(&pipe_name);
    let abort_relay = relay.clone();
    let close_relay = relay.clone();

    // Tauri requires the single-instance plugin to be registered first.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |_app, _shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        // First, and without waiting for the engine: an agent may be typing in another app.
                        computer::stop_everything();
                        let sup = abort_supervisor.clone();
                        let relay = abort_relay.clone();
                        tauri::async_runtime::spawn(async move {
                            // Fast path: AHP aborts never queue behind the v1 supervisor mutex.
                            if relay.is_connected().await {
                                relay.abort_running().await;
                            }
                            // Backstop: v1 abort.all covers turns AHP has not observed. On a connection of
                            // its own, so stopping neither waits for nor holds up the window's requests.
                            let _ = sup.request_side_frame(hotkey::ABORT_ALL_FRAME).await;
                        });
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            setup::run(
                app,
                setup::SetupContext {
                    dev_instance: setup_dev_instance,
                    supervisor: setup_supervisor,
                    tray_supervisor,
                },
            )
        })
        .manage(supervisor)
        .manage(ShellGate {
            start_in_background: desktop_settings::started_in_background(
                std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()),
            ),
            ..ShellGate::default()
        })
        .manage(EngineStatusState::default())
        .manage(host_bridge::HostBridgeState::default())
        .manage(updater::UpdaterState::default())
        .manage(relay)
        .manage(provider_keys::SystemKeyVault::default())
        .manage(PreviewRuntimeState::new())
        .manage(TabRuntimeState::default());
    #[cfg(windows)]
    let builder = builder.manage(preview_agent::AgentTabBrokers::default());
    let result = builder
        .manage(webview2_bridge::WebView2BridgeState::default())
        .manage(attachment_picker::AttachmentPickState::default())
        .manage(preview_com::PreviewWindowLifecycleState::new())
        .manage(MainWindowMinimizedState::default())
        .manage(detached_pane::DetachedPaneState::default())
        .manage(memory_governance::MemoryGovernanceState::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                if let Some(bridge) = webview.try_state::<webview2_bridge::WebView2BridgeState>() {
                    bridge.stop_all(webview.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::engine::shell_ready,
            commands::engine::bootstrap_snapshot,
            commands::engine::engine_link_status,
            commands::engine::engine_attach,
            commands::engine::open_profile_id,
            commands::engine::engine_detach,
            commands::engine::engine_send,
            commands::engine::engine_stream,
            commands::engine::engine_quit,
            commands::engine::ahp_connect,
            commands::engine::ahp_send,
            commands::engine::ahp_disconnect,
            commands::secrets::open_openrouter_key_input,
            commands::secrets::provider_key_set,
            commands::secrets::genui_secret_prompt,
            commands::secrets::provider_key_store,
            commands::secrets::provider_key_remove,
            commands::secrets::provider_key_has,
            commands::secrets::secret_set,
            commands::secrets::secret_delete,
            commands::window::app_close_flush_ack,
            commands::window::desktop_settings_get,
            commands::window::desktop_settings_set,
            commands::preview::preview_open,
            commands::preview::preview_navigate,
            commands::preview::preview_set_bounds,
            commands::preview::preview_set_visibility,
            commands::preview::preview_focus,
            commands::preview::preview_broker_status,
            commands::tabs::tab_list,
            commands::tabs::tab_open,
            commands::tabs::tab_close,
            commands::tabs::tab_switch,
            commands::tabs::tab_set_bounds,
            commands::tabs::tab_set_visibility,
            commands::tabs::tab_set_suspended,
            commands::tab_nav::tab_navigate,
            commands::tab_nav::tab_back,
            commands::tab_nav::tab_forward,
            commands::tab_nav::tab_reload,
            commands::tab_nav::tab_stop,
            commands::tab_nav::tab_hard_reload,
            commands::tab_tools::tab_open_devtools,
            commands::tab_tools::tab_set_zoom,
            commands::tab_tools::tab_clear_data,
            commands::tab_tools::tab_find,
            commands::tab_tools::tab_runtime_capabilities,
            commands::tab_tools::tab_set_color_scheme,
            commands::tab_tools::tab_set_device,
            commands::tab_tools::tab_get_device,
            commands::tab_tools::tab_capture_preview,
            commands::system::perf_binary_probe,
            commands::system::open_external,
            attachment_picker::pick_attachment_file,
            attachment_picker::read_picked_file,
            clipboard_guard::clipboard_read_safe,
            webview2_bridge::webview2_bridge_capture_frame,
            webview2_bridge::webview2_bridge_set_visible,
            webview2_bridge::webview2_bridge_set_cutouts,
            webview2_bridge::webview2_bridge_start_screencast,
            webview2_bridge::webview2_bridge_stop_screencast,
            webview2_bridge::webview2_bridge_set_background_color,
            webview2_bridge::webview2_bridge_dispatch_wheel,
            webview2_bridge::webview2_bridge_dispatch_click,
            detached_pane::pane_detach_spawn,
            detached_pane::pane_detach_get_payload,
            detached_pane::pane_reattach_request,
            detached_pane::pane_reattach_ack,
            detached_pane::pane_detach_close
        ])
        // Dropped files reach the page as `tauri://drag-drop` paths; their images become readable here.
        .on_webview_event(|webview, event| {
            if webview.label() != "main" {
                return;
            }
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if let Some(picks) = webview.try_state::<attachment_picker::AttachmentPickState>() {
                    picks.record_drop(paths);
                }
            }
        })
        .on_window_event(move |window, event| {
            window_events::handle(window, event, &close_supervisor, &close_relay);
        })
        .run(tauri::generate_context!());

    if let Err(err) = result {
        eprintln!("usagii: failed to start: {err}");
        std::process::exit(1);
    }
}
