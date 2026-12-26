//! Starting the engine, watching it for the app's lifetime, and revealing the window once it is ready.

use std::path::PathBuf;
use tauri::Manager;

use crate::commands::secrets::push_stored_keys;
use crate::supervisor::{resolve_bun_program, AttachedInfo, EngineSpawnConfig, Supervisor};
use crate::window_events::show_main_window;
use crate::{engine_link, preview, profile_switch, provider_keys};

fn dev_profile_db_args() -> Vec<String> {
    if !cfg!(debug_assertions) {
        return Vec::new();
    }
    match std::env::var("USAGII_PROFILE_DB") {
        Ok(path) if !path.trim().is_empty() => vec!["--profile-db".to_string(), path],
        _ => Vec::new(),
    }
}

/// Resolves how to launch the engine and whether startup should force-restart any existing
/// engine (`true` in debug builds running live workspace TypeScript via Bun).
pub(crate) fn resolve_engine_spawn() -> (EngineSpawnConfig, bool) {
    let extra_args = dev_profile_db_args();
    let expected_build_stamp = option_env!("USAGII_ENGINE_BUILD_STAMP");
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));

    // In debug builds (`tauri dev`), prefer running live workspace TypeScript directly via Bun
    // so every launch runs the up-to-date engine source (never a stale precompiled sidecar).
    // Set `USAGII_USE_COMPILED_ENGINE=1` to opt into testing a compiled sidecar in debug mode.
    let use_compiled_in_dev = std::env::var("USAGII_USE_COMPILED_ENGINE")
        .ok()
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    if cfg!(debug_assertions) && !use_compiled_in_dev {
        let entry = manifest_dir
            .parent()
            .unwrap_or(&manifest_dir)
            .join("packages")
            .join("engine")
            .join("src")
            .join("main.ts");
        if entry.is_file() {
            let mut base_args = vec![entry.to_string_lossy().into_owned()];
            base_args.extend(extra_args);
            let cfg = match resolve_bun_program(|key| std::env::var_os(key), |path| path.is_file())
            {
                Ok(program) => EngineSpawnConfig {
                    program,
                    base_args,
                    expected_build_stamp: None,
                    resolve_error: None,
                },
                Err(missing) => EngineSpawnConfig {
                    program: PathBuf::new(),
                    base_args,
                    expected_build_stamp: None,
                    resolve_error: Some(missing.to_string()),
                },
            };
            return (cfg, true);
        }
    }

    // Tauri externalBin places `usagii-engine.exe` next to the packaged app.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("usagii-engine.exe");
            if sibling.exists() {
                return (
                    EngineSpawnConfig {
                        program: sibling,
                        base_args: extra_args,
                        expected_build_stamp,
                        resolve_error: None,
                    },
                    false,
                );
            }
            let sidecar_dev = dir
                .join("binaries")
                .join("usagii-engine-x86_64-pc-windows-msvc.exe");
            if sidecar_dev.exists() {
                return (
                    EngineSpawnConfig {
                        program: sidecar_dev,
                        base_args: extra_args,
                        expected_build_stamp,
                        resolve_error: None,
                    },
                    false,
                );
            }
        }
    }
    let compiled = manifest_dir
        .join("binaries")
        .join("usagii-engine-x86_64-pc-windows-msvc.exe");
    if compiled.exists() {
        return (
            EngineSpawnConfig {
                program: compiled,
                base_args: extra_args,
                expected_build_stamp,
                resolve_error: None,
            },
            false,
        );
    }
    let entry = manifest_dir
        .parent()
        .unwrap_or(&manifest_dir)
        .join("packages")
        .join("engine")
        .join("src")
        .join("main.ts");
    let mut base_args = vec![entry.to_string_lossy().into_owned()];
    base_args.extend(extra_args);
    let cfg = match resolve_bun_program(|key| std::env::var_os(key), |path| path.is_file()) {
        Ok(program) => EngineSpawnConfig {
            program,
            base_args,
            expected_build_stamp: None,
            resolve_error: None,
        },
        Err(missing) => EngineSpawnConfig {
            program: PathBuf::new(),
            base_args,
            expected_build_stamp: None,
            resolve_error: Some(missing.to_string()),
        },
    };
    (cfg, cfg!(debug_assertions))
}

/// Tauri event emitted to `"main"` with the engine link state: `"reconnecting"`, `"switching"` or `"online"`.
pub const ENGINE_STATUS_EVENT: &str = "usagii:engine-status";

/// Engine (re)start attempts before the shell gives up and quits ("no engine = no shell").
const ENGINE_START_ATTEMPTS: u32 = 3;

/// Maximum unexpected engine restarts allowed within `WATCHDOG_RESTART_WINDOW` before quitting.
const WATCHDOG_MAX_RESTARTS: usize = 5;

const WATCHDOG_RESTART_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

/// Tracks the current engine link state so a newly mounted or reloaded UI can query it and never
/// remain stuck behind a missed `"online"` event.
#[derive(Default)]
pub(crate) struct EngineStatusState {
    pub(crate) reconnecting: std::sync::atomic::AtomicBool,
    /// The user opened another profile: the engine stops on purpose and comes back with that one.
    pub(crate) switching: std::sync::atomic::AtomicBool,
}

impl EngineStatusState {
    pub(crate) fn set_reconnecting(&self, reconnecting: bool) {
        self.reconnecting
            .store(reconnecting, std::sync::atomic::Ordering::SeqCst);
    }

    /// `false` when a switch is already under way.
    pub(crate) fn begin_switch(&self) -> bool {
        !self
            .switching
            .swap(true, std::sync::atomic::Ordering::SeqCst)
    }

    pub(crate) fn end_switch(&self) -> bool {
        self.switching
            .swap(false, std::sync::atomic::Ordering::SeqCst)
    }

    pub(crate) fn is_switching(&self) -> bool {
        self.switching.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub(crate) fn as_str(&self) -> &'static str {
        if self.is_switching() {
            "switching"
        } else if self.reconnecting.load(std::sync::atomic::Ordering::SeqCst) {
            "reconnecting"
        } else {
            "online"
        }
    }
}

/// Delay after first paint before pre-warming the idle preview WebView2 environment directory.
const PREVIEW_PREWARM_DELAY_MS: u64 = 1_000;

/// Window reveal gate: the shell is shown only once the engine is attached AND the UI painted.
#[derive(Default)]
pub(crate) struct ShellGate {
    pub(crate) engine_ready: std::sync::atomic::AtomicBool,
    pub(crate) ui_ready: std::sync::atomic::AtomicBool,
    pub(crate) revealed: std::sync::atomic::AtomicBool,
    pub(crate) prewarm_scheduled: std::sync::atomic::AtomicBool,
    /// Started by the startup entry: get ready, but stay in the tray until the user opens the window.
    pub(crate) start_in_background: bool,
}

impl ShellGate {
    pub(crate) fn reveal_if_ready(&self, app: &tauri::AppHandle) {
        use std::sync::atomic::Ordering;
        if self.engine_ready.load(Ordering::SeqCst)
            && self.ui_ready.load(Ordering::SeqCst)
            && !self.revealed.swap(true, Ordering::SeqCst)
        {
            if !self.start_in_background {
                show_main_window(app);
            }
            if !self.prewarm_scheduled.swap(true, Ordering::SeqCst) {
                let prewarm_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(PREVIEW_PREWARM_DELAY_MS))
                        .await;
                    if let Ok(base_dir) = prewarm_handle.path().app_local_data_dir() {
                        let _ = preview::prewarm_preview_environment_dir(&base_dir);
                        preview::spawn_async_ephemeral_orphan_sweep(base_dir);
                    }
                });
            }
        }
    }
}

/// Attaches to (or starts) the engine, retrying with backoff.
async fn start_engine_with_retries(sup: &Supervisor) -> Result<AttachedInfo, String> {
    let mut last_err = String::new();
    for attempt in 0..ENGINE_START_ATTEMPTS {
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(1 << (attempt - 1))).await;
        }
        match sup.attach_or_start().await {
            Ok(info) => return Ok(info),
            Err(err) => {
                eprintln!("usagii: engine start attempt {} failed: {err}", attempt + 1);
                last_err = err.to_string();
            }
        }
    }
    Err(last_err)
}

/// "No engine = no shell": tells the user why, then exits. Never returns.
fn engine_fatal(app: &tauri::AppHandle, detail: &str) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    eprintln!("usagii: engine unavailable, quitting: {detail}");
    let message = format!(
        "Usagii can't run without its engine, and the engine couldn't be started.\n\n{detail}\n\nUsagii will now close."
    );
    let _ = app
        .dialog()
        .message(message)
        .title("Usagii engine unavailable")
        .kind(MessageDialogKind::Error)
        .blocking_show();
    app.exit(1);
}

/// Boots the engine before the shell is shown, then watches it for the app's whole lifetime.
pub(crate) fn spawn_engine_lifecycle(app: tauri::AppHandle, sup: Supervisor) {
    tauri::async_runtime::spawn(async move {
        match start_engine_with_retries(&sup).await {
            Ok(_) => {
                if let Some(gate) = app.try_state::<ShellGate>() {
                    gate.engine_ready
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    gate.reveal_if_ready(&app);
                }
                // Backstop: reveal even if the UI never signals readiness (e.g. a JS boot error).
                // A background start or a window closed to the tray meanwhile stays hidden.
                let fallback = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    let stay_hidden = fallback.try_state::<ShellGate>().is_some_and(|gate| {
                        gate.start_in_background
                            || gate.revealed.load(std::sync::atomic::Ordering::SeqCst)
                    });
                    if let Some(window) = fallback.get_window("main") {
                        if !stay_hidden && window.is_visible().ok() == Some(false) {
                            show_main_window(&fallback);
                        }
                    }
                });
            }
            Err(err) => {
                let app = app.clone();
                let _ = tokio::task::spawn_blocking(move || engine_fatal(&app, &err)).await;
                return;
            }
        }

        // Watchdog: restart a crashed engine with a crash-loop budget; if it keeps dying or can't
        // come back, the shell exits too ("no engine = no shell").
        let mut recent_restarts: std::collections::VecDeque<std::time::Instant> =
            std::collections::VecDeque::new();
        loop {
            let Some(pid) = sup.engine_pid() else { return };
            match tokio::task::spawn_blocking(move || engine_link::wait_for_exit(pid)).await {
                Ok(Ok(())) => {}
                Ok(Err(err)) => {
                    eprintln!("usagii: wait_for_exit({pid}) failed ({err}); retrying monitor");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
                Err(err) => {
                    eprintln!("usagii: wait_for_exit({pid}) task error: {err}");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            }
            let switching = app
                .try_state::<EngineStatusState>()
                .is_some_and(|status| status.is_switching());
            if !switching && sup.engine_pid() != Some(pid) {
                continue; // replaced by a newer engine (stale restart): watch that one
            }
            if !switching && sup.exit_was_expected() {
                return; // the shell is quitting the engine itself
            }

            let now = std::time::Instant::now();
            while recent_restarts
                .front()
                .is_some_and(|t| now.duration_since(*t) > WATCHDOG_RESTART_WINDOW)
            {
                recent_restarts.pop_front();
            }
            if !switching && recent_restarts.len() >= WATCHDOG_MAX_RESTARTS {
                let app = app.clone();
                let detail = format!(
                    "The engine crashed {WATCHDOG_MAX_RESTARTS} times within {} seconds.",
                    WATCHDOG_RESTART_WINDOW.as_secs()
                );
                let _ = tokio::task::spawn_blocking(move || engine_fatal(&app, &detail)).await;
                return;
            }
            if !switching {
                recent_restarts.push_back(now);
                eprintln!("usagii: engine {pid} exited unexpectedly; restarting");
                if let Some(status) = app.try_state::<EngineStatusState>() {
                    status.set_reconnecting(true);
                }
                let _ = tauri::Emitter::emit_to(&app, "main", ENGINE_STATUS_EVENT, "reconnecting");
            }
            match start_engine_with_retries(&sup).await {
                Ok(info) => {
                    if let Some(vault) = app.try_state::<provider_keys::SystemKeyVault>() {
                        push_stored_keys(&info.pipe_name, &vault).await;
                    }
                    if let Some(status) = app.try_state::<EngineStatusState>() {
                        status.set_reconnecting(false);
                    }
                    let switching_now = switching
                        || app
                            .try_state::<EngineStatusState>()
                            .is_some_and(|status| status.is_switching());
                    if switching_now {
                        profile_switch::finish(&app).await;
                    } else {
                        let _ =
                            tauri::Emitter::emit_to(&app, "main", ENGINE_STATUS_EVENT, "online");
                    }
                }
                Err(err) => {
                    let app = app.clone();
                    let _ = tokio::task::spawn_blocking(move || engine_fatal(&app, &err)).await;
                    return;
                }
            }
        }
    });
}
