//! Multi-monitor-safe OS window bounds persistence (`<app_data_dir>/window-state.json`).
//!
//! @primitive WindowStateManager
//! @invariants
//! - Persists geometry strictly for the `main` window (`label == "main"`). Detached windows
//!   (`role: 'detached'` / `detached_pane::is_detached_window_label`) are ignored and can never
//!   overwrite `main` bounds.
//! - Tracks `normalBounds: { x, y, width, height }` ONLY when `!maximized && !minimized` and never
//!   persists Win32 iconic `-32000` coordinates (prefers Win32 `GetWindowPlacement` `rcNormalPosition`
//!   + `showCmd` on Windows when available).
//! - On restore, validates `normalBounds` against `available_monitors()` work areas, clamps to
//!   `>= min_width x min_height`, falls back to centered on primary monitor if completely off-screen,
//!   and re-applies `maximize()` just before the `ShellGate` reveal shows the window
//!   (`restore_bounds` never calls `show()` itself).
//! - Writes atomically via `window-state.json.tmp` -> `window-state.json` (debounced 300 ms on
//!   move/resize) and flushes synchronously on `WindowEvent::CloseRequested` after emitting
//!   `app:before-close` with a hard `150 ms` timeout.
//!
//! @consumers `lib.rs` (`setup`, `on_window_event`, `app_close_flush_ack`)

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

/// Event emitted to `"main"` on `WindowEvent::CloseRequested` so UI/engine can flush pending state.
pub const APP_BEFORE_CLOSE_EVENT: &str = "app:before-close";
/// Debounce interval for move/resize writes.
pub const WINDOW_STATE_DEBOUNCE_MS: u64 = 300;
/// Hard timeout waiting for UI flush acknowledgement during close.
pub const CLOSE_FLUSH_TIMEOUT_MS: u64 = 150;
/// Win32 iconic window sentinel coordinate threshold (`-32000`).
pub const WIN32_ICONIC_COORD_THRESHOLD: i32 = -16_000;

pub const DEFAULT_WINDOW_WIDTH: u32 = 1200;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 800;
pub const MIN_WINDOW_WIDTH: u32 = 900;
pub const MIN_WINDOW_HEIGHT: u32 = 600;

/// Physical pixel rectangle for normal (non-maximized, non-minimized) window bounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Monitor work area rectangle in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorWorkArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

/// Persisted `<app_data_dir>/window-state.json` schema.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWindowState {
    pub version: u32,
    pub normal_bounds: WindowBounds,
    pub maximized: bool,
    pub monitor_scale: f64,
}

impl Default for PersistedWindowState {
    fn default() -> Self {
        Self {
            version: 1,
            normal_bounds: WindowBounds {
                x: 100,
                y: 100,
                width: DEFAULT_WINDOW_WIDTH,
                height: DEFAULT_WINDOW_HEIGHT,
            },
            maximized: false,
            monitor_scale: 1.0,
        }
    }
}

/// Returns `true` when `bounds` represent valid, non-iconic physical geometry.
pub fn is_valid_normal_bounds(bounds: WindowBounds) -> bool {
    bounds.width > 0
        && bounds.height > 0
        && bounds.x > WIN32_ICONIC_COORD_THRESHOLD
        && bounds.y > WIN32_ICONIC_COORD_THRESHOLD
}

/// Returns the overlapping area (in physical pixels^2) between `a` and `b`.
fn intersection_area(a: WindowBounds, m: MonitorWorkArea) -> i64 {
    let a_right = i64::from(a.x) + i64::from(a.width);
    let a_bottom = i64::from(a.y) + i64::from(a.height);
    let m_right = i64::from(m.x) + i64::from(m.width);
    let m_bottom = i64::from(m.y) + i64::from(m.height);

    let left = i64::from(a.x).max(i64::from(m.x));
    let top = i64::from(a.y).max(i64::from(m.y));
    let right = a_right.min(m_right);
    let bottom = a_bottom.min(m_bottom);

    if right <= left || bottom <= top {
        0
    } else {
        (right - left) * (bottom - top)
    }
}

/// Validates and clamps `desired` bounds against `monitors` (disconnected monitors, taskbar, min size).
/// Falls back to centered on the primary monitor if `desired` is completely off-screen or invalid.
pub fn resolve_restored_bounds(
    desired: WindowBounds,
    monitors: &[MonitorWorkArea],
    min_width: u32,
    min_height: u32,
) -> WindowBounds {
    let clamped_w = desired.width.max(min_width);
    let clamped_h = desired.height.max(min_height);

    let Some(primary) = monitors
        .iter()
        .copied()
        .find(|m| m.is_primary)
        .or_else(|| monitors.first().copied())
    else {
        return WindowBounds {
            x: desired.x.max(0),
            y: desired.y.max(0),
            width: clamped_w,
            height: clamped_h,
        };
    };

    if !is_valid_normal_bounds(desired) {
        return center_on_monitor(primary, clamped_w, clamped_h);
    }

    // Pick the monitor with the largest visible intersection.
    let best_monitor = monitors
        .iter()
        .copied()
        .map(|m| (m, intersection_area(desired, m)))
        .filter(|(_, area)| *area > 0)
        .max_by_key(|(_, area)| *area)
        .map(|(m, _)| m);

    let Some(target) = best_monitor else {
        // Completely off-screen (e.g., disconnected secondary monitor): center on primary.
        return center_on_monitor(primary, clamped_w, clamped_h);
    };

    let width = clamped_w.min(target.width.max(min_width));
    let height = clamped_h.min(target.height.max(min_height));
    let max_x = target.x + (target.width.saturating_sub(width)) as i32;
    let max_y = target.y + (target.height.saturating_sub(height)) as i32;

    WindowBounds {
        x: desired.x.clamp(target.x, max_x.max(target.x)),
        y: desired.y.clamp(target.y, max_y.max(target.y)),
        width,
        height,
    }
}

fn center_on_monitor(monitor: MonitorWorkArea, width: u32, height: u32) -> WindowBounds {
    let w = width.min(monitor.width.max(1));
    let h = height.min(monitor.height.max(1));
    let x = monitor.x + ((monitor.width.saturating_sub(w)) / 2) as i32;
    let y = monitor.y + ((monitor.height.saturating_sub(h)) / 2) as i32;
    WindowBounds {
        x,
        y,
        width: w,
        height: h,
    }
}

/// Manages `main` window geometry persistence, debounced atomic writes, and bounded close flush.
pub struct WindowStateManager {
    file_path: PathBuf,
    state: Mutex<PersistedWindowState>,
    debounce_gen: AtomicU64,
    closing: AtomicBool,
    close_flush_tx: tokio::sync::watch::Sender<u64>,
    has_saved_state: bool,
    pending_maximize: AtomicBool,
}

impl WindowStateManager {
    pub fn new(app_data_dir: PathBuf) -> Self {
        let file_path = app_data_dir.join("window-state.json");
        let loaded = load_from_disk(&file_path);
        let has_saved_state = loaded.is_some();
        let loaded = loaded.unwrap_or_default();
        let (close_flush_tx, _) = tokio::sync::watch::channel(0u64);
        Self {
            file_path,
            state: Mutex::new(loaded),
            debounce_gen: AtomicU64::new(0),
            closing: AtomicBool::new(false),
            close_flush_tx,
            has_saved_state,
            pending_maximize: AtomicBool::new(false),
        }
    }

    pub fn file_path(&self) -> &Path {
        &self.file_path
    }

    pub fn snapshot(&self) -> PersistedWindowState {
        self.state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// Updates in-memory bounds strictly for `"main"`. Ignores detached/non-main windows and
    /// ignores iconic (`-32000`) or minimized/maximized normal-bounds mutations.
    pub fn record_geometry_event(
        &self,
        window_label: &str,
        bounds: WindowBounds,
        maximized: bool,
        minimized: bool,
        monitor_scale: f64,
    ) -> bool {
        if window_label != "main" {
            return false;
        }
        if minimized || !is_valid_normal_bounds(bounds) {
            return false;
        }
        let Ok(mut guard) = self.state.lock() else {
            return false;
        };
        guard.maximized = maximized;
        if monitor_scale.is_finite() && monitor_scale > 0.0 {
            guard.monitor_scale = monitor_scale;
        }
        if !maximized {
            guard.normal_bounds = bounds;
        }
        true
    }

    /// Writes `window-state.json` atomically (`window-state.json.tmp` -> `window-state.json`).
    pub fn flush_sync(&self) -> Result<(), String> {
        let snap = self.snapshot();
        write_atomic(&self.file_path, &snap)
    }

    /// Schedules a `300 ms` debounced atomic write of `window-state.json`.
    pub fn schedule_debounced_save(self: &Arc<Self>) {
        let gen = self.debounce_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let this = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(WINDOW_STATE_DEBOUNCE_MS)).await;
            if this.debounce_gen.load(Ordering::SeqCst) == gen {
                let _ = this.flush_sync();
            }
        });
    }

    /// Captures live geometry from the Tauri `main` window (preferring Win32 `GetWindowPlacement`
    /// on Windows) and updates in-memory state.
    pub fn capture_from_window(&self, window: &WebviewWindow) -> bool {
        if window.label() != "main" {
            return false;
        }
        let scale = window.scale_factor().unwrap_or(1.0);
        #[cfg(windows)]
        if let Some((bounds, maximized, minimized)) = capture_win32_placement(window) {
            return self.record_geometry_event(
                window.label(),
                bounds,
                maximized,
                minimized,
                scale,
            );
        }

        let maximized = window.is_maximized().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        let Ok(pos) = window.outer_position() else {
            return false;
        };
        let Ok(size) = window.outer_size() else {
            return false;
        };
        self.record_geometry_event(
            window.label(),
            WindowBounds {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
            },
            maximized,
            minimized,
            scale,
        )
    }

    /// Restores saved bounds onto the still-hidden `main` window and clamps them to the available
    /// monitors. It never calls `show()`: `ShellGate` reveals `main` once the engine and UI are both
    /// ready, and calls [`Self::apply_pending_maximize`] just before it does.
    /// With no saved `window-state.json`, the logical size from `tauri.conf.json` is kept untouched.
    pub fn restore_bounds(&self, window: &WebviewWindow) {
        if window.label() != "main" || !self.has_saved_state {
            return;
        }
        let persisted = self.snapshot();
        let monitors = collect_monitor_work_areas(window);
        // Saved bounds are physical pixels on the monitor they were captured on; scale the
        // logical minimums to match so HiDPI displays are not clamped to a too-small size.
        let scale = if persisted.monitor_scale.is_finite() && persisted.monitor_scale > 0.0 {
            persisted.monitor_scale
        } else {
            1.0
        };
        let min_w = (f64::from(MIN_WINDOW_WIDTH) * scale).round() as u32;
        let min_h = (f64::from(MIN_WINDOW_HEIGHT) * scale).round() as u32;
        let restored = resolve_restored_bounds(persisted.normal_bounds, &monitors, min_w, min_h);
        let _ = window.set_size(PhysicalSize::new(restored.width, restored.height));
        let _ = window.set_position(PhysicalPosition::new(restored.x, restored.y));
        self.pending_maximize
            .store(persisted.maximized, Ordering::SeqCst);
    }

    /// Re-applies a saved maximized state once, right before `main` is first shown.
    pub fn apply_pending_maximize(&self, window: &tauri::Window) {
        if window.label() == "main" && self.pending_maximize.swap(false, Ordering::SeqCst) {
            let _ = window.maximize();
        }
    }

    /// Whether the app is already on its way out (the close flush has started).
    pub fn is_closing(&self) -> bool {
        self.closing.load(Ordering::SeqCst)
    }

    /// Acknowledges UI/engine flush completion during `CloseRequested`.
    pub fn notify_close_flush_ack(&self) {
        self.close_flush_tx.send_modify(|n| *n = n.wrapping_add(1));
    }

    /// Lets the UI finish pending work before its page is reloaded; waits at most `limit`.
    pub async fn flush_ui(&self, app: &tauri::AppHandle, limit: Duration) {
        let mut rx = self.close_flush_tx.subscribe();
        if app.emit_to("main", APP_BEFORE_CLOSE_EVENT, ()).is_ok() {
            let _ = tokio::time::timeout(limit, rx.changed()).await;
        }
    }

    /// Handles `WindowEvent::CloseRequested` for `"main"` with a bounded `150 ms` UI flush wait.
    /// Returns `true` if close should be intercepted once for async flush, `false` if already closing.
    pub fn handle_close_requested(self: &Arc<Self>, window: &WebviewWindow) -> bool {
        if window.label() != "main" {
            return false;
        }
        if self.closing.swap(true, Ordering::SeqCst) {
            return false;
        }
        let _ = self.capture_from_window(window);
        let _ = self.flush_sync();

        let mut rx = self.close_flush_tx.subscribe();
        let _ = window.app_handle().emit_to("main", APP_BEFORE_CLOSE_EVENT, ());
        let this = Arc::clone(self);
        let win = window.clone();

        tauri::async_runtime::spawn(async move {
            let _ = tokio::time::timeout(
                Duration::from_millis(CLOSE_FLUSH_TIMEOUT_MS),
                rx.changed(),
            )
            .await;
            let _ = this.flush_sync();
            let _ = win.destroy();
        });
        true
    }
}

fn collect_monitor_work_areas(window: &WebviewWindow) -> Vec<MonitorWorkArea> {
    let primary_name = window
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());
    let Ok(monitors) = window.available_monitors() else {
        return Vec::new();
    };
    monitors
        .into_iter()
        .map(|m| {
            let work = m.work_area();
            let is_primary = primary_name
                .as_ref()
                .zip(m.name())
                .is_some_and(|(a, b)| a == b);
            MonitorWorkArea {
                x: work.position.x,
                y: work.position.y,
                width: work.size.width,
                height: work.size.height,
                scale_factor: m.scale_factor(),
                is_primary,
            }
        })
        .collect()
}

#[cfg(windows)]
fn capture_win32_placement(window: &WebviewWindow) -> Option<(WindowBounds, bool, bool)> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowPlacement, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, WINDOWPLACEMENT,
    };

    let raw_hwnd = window.hwnd().ok()?;
    let hwnd = HWND(raw_hwnd.0);
    let mut placement = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    // SAFETY: `hwnd` is a live top-level Tauri window handle and `placement.length` is initialized.
    unsafe { GetWindowPlacement(hwnd, &mut placement).ok()? };
    let rect = placement.rcNormalPosition;
    let width = rect.right.saturating_sub(rect.left).max(0) as u32;
    let height = rect.bottom.saturating_sub(rect.top).max(0) as u32;
    let maximized = placement.showCmd == SW_SHOWMAXIMIZED.0 as u32;
    let minimized = placement.showCmd == SW_SHOWMINIMIZED.0 as u32;
    Some((
        WindowBounds {
            x: rect.left,
            y: rect.top,
            width,
            height,
        },
        maximized,
        minimized,
    ))
}

fn load_from_disk(path: &Path) -> Option<PersistedWindowState> {
    let raw = fs::read_to_string(path).ok()?;
    let parsed: PersistedWindowState = serde_json::from_str(&raw).ok()?;
    if parsed.version != 1 || !is_valid_normal_bounds(parsed.normal_bounds) {
        return None;
    }
    Some(parsed)
}

fn write_atomic(path: &Path, state: &PersistedWindowState) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(state).map_err(|e| format!("serialize failed: {e}"))?;
    fs::write(&tmp, body).map_err(|e| format!("write tmp failed: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("rename tmp failed: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "usagii-window-state-{label}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn ignores_iconic_coordinates_and_preserves_normal_bounds_when_maximized() {
        let dir = temp_dir("iconic");
        let mgr = WindowStateManager::new(dir.clone());

        let normal = WindowBounds {
            x: 160,
            y: 120,
            width: 1280,
            height: 820,
        };
        assert!(mgr.record_geometry_event("main", normal, false, false, 1.5));

        // Maximizing updates `maximized = true` without overwriting `normalBounds`.
        let max_bounds = WindowBounds {
            x: 0,
            y: 0,
            width: 2560,
            height: 1400,
        };
        assert!(mgr.record_geometry_event("main", max_bounds, true, false, 1.5));
        let snap = mgr.snapshot();
        assert!(snap.maximized);
        assert_eq!(snap.normal_bounds, normal);

        // Win32 iconic `-32000` minimized event MUST be ignored completely.
        let iconic = WindowBounds {
            x: -32000,
            y: -32000,
            width: 160,
            height: 28,
        };
        assert!(!mgr.record_geometry_event("main", iconic, false, true, 1.5));
        assert!(!mgr.record_geometry_event("main", iconic, false, false, 1.5));
        assert_eq!(mgr.snapshot().normal_bounds, normal);
        assert!(mgr.snapshot().maximized);

        // Atomic write & reload round-trip.
        mgr.flush_sync().expect("flush");
        let reloaded = WindowStateManager::new(dir.clone());
        assert_eq!(reloaded.snapshot(), snap);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clamps_offscreen_and_disconnected_monitor_bounds_onto_primary_work_area() {
        let primary = MonitorWorkArea {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
            scale_factor: 1.0,
            is_primary: true,
        };

        // Previously on a disconnected right monitor at x = 2200 -> falls back to centered on primary.
        let offscreen = WindowBounds {
            x: 2200,
            y: 100,
            width: 1200,
            height: 800,
        };
        let resolved = resolve_restored_bounds(
            offscreen,
            &[primary],
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        assert_eq!(resolved.width, 1200);
        assert_eq!(resolved.height, 800);
        assert_eq!(resolved.x, 360);
        assert_eq!(resolved.y, 120);

        // Tiny bounds below minimum clamp up to MIN_WINDOW_WIDTH x MIN_WINDOW_HEIGHT and stay in work area.
        let tiny_edge = WindowBounds {
            x: 1850,
            y: 950,
            width: 300,
            height: 200,
        };
        let clamped = resolve_restored_bounds(
            tiny_edge,
            &[primary],
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        assert_eq!(clamped.width, MIN_WINDOW_WIDTH);
        assert_eq!(clamped.height, MIN_WINDOW_HEIGHT);
        assert!(clamped.x >= 0 && clamped.x + clamped.width as i32 <= 1920);
        assert!(clamped.y >= 0 && clamped.y + clamped.height as i32 <= 1040);
    }

    #[test]
    fn ignores_detached_window_events_so_main_bounds_are_never_overwritten() {
        let dir = temp_dir("detached");
        let mgr = WindowStateManager::new(dir.clone());
        let main_bounds = WindowBounds {
            x: 200,
            y: 150,
            width: 1400,
            height: 900,
        };
        assert!(mgr.record_geometry_event("main", main_bounds, false, false, 1.0));

        let detached_bounds = WindowBounds {
            x: 50,
            y: 50,
            width: 600,
            height: 400,
        };
        assert!(!mgr.record_geometry_event("detached-pane-1", detached_bounds, false, false, 1.0));
        assert!(!mgr.record_geometry_event("preview", detached_bounds, false, false, 1.0));
        assert_eq!(mgr.snapshot().normal_bounds, main_bounds);
        let _ = fs::remove_dir_all(&dir);
    }
}
