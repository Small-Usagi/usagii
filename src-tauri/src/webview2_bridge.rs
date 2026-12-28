//! Chromium-native WebView2 swap & background synchronization bridge.
//!
//! Coordinates the Tier 3 / `<ModalHost />` `SwapStateMachine` handoff with zero `SetWindowRgn`
//! popover cutouts and zero continuous CDP `Page.startScreencast` streams:
//! 1. **0% Idle Cost:** No capture loops, cutouts, or GPU work run while live.
//! 2. **Background Sync (`SetDefaultBackgroundColor`):** Locks `ICoreWebView2Controller2` background
//!    color to the active theme's `--ura-bg-canvas` RGB (`alpha = 255`) so uninitialized or resizing
//!    surfaces never flash black or white.
//! 3. **1x `CapturePreview` (`webview2_bridge_capture_frame`):** Captures a single lossless PNG frame
//!    from Chromium while the WebView2 is still visible.
//! 4. **Clean `SetIsVisible` Swap (`webview2_bridge_set_visible`):** Toggles
//!    `ICoreWebView2Controller::SetIsVisible(visible)` under monotonic generation fencing after the
//!    UI's 2-`rAF` barrier has painted `<canvas>` (or before clearing `<canvas>` on restore).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const CAPTURE_TIMEOUT: Duration = Duration::from_secs(3);

/// Active theme canvas RGB values synced to `ICoreWebView2Controller2::SetDefaultBackgroundColor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CanvasRgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Default for CanvasRgb {
    fn default() -> Self {
        // Warm Usagi dark canvas (`#11100e`) prevents white flash before CSS theme sync runs.
        Self {
            r: 17,
            g: 16,
            b: 14,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveSurfaceSwap {
    target_label: String,
    generation: u64,
    hidden_native: bool,
}

/// Physical `(x, y, width, height)` of a preview target.
type TargetRect = (i32, i32, i32, i32);

/// Shared Tauri managed state coordinating swapped surfaces, saved bounds, corner radii, and canvas color.
#[derive(Default)]
pub struct WebView2BridgeState {
    default_bg: Mutex<CanvasRgb>,
    swapped_surfaces: Arc<Mutex<HashMap<String, ActiveSurfaceSwap>>>,
    target_bounds: Arc<Mutex<HashMap<String, TargetRect>>>,
    target_corner_radii: Arc<Mutex<HashMap<String, (f64, f64)>>>,
}

impl WebView2BridgeState {
    /// Returns the last theme `--ura-bg-canvas` RGB synced from the UI.
    pub fn default_background_rgb(&self) -> (u8, u8, u8) {
        let bg = *self.default_bg.lock().unwrap_or_else(|e| e.into_inner());
        (bg.r, bg.g, bg.b)
    }

    /// Updates stored canvas RGB (used on Windows theme sync and tested cleanly cross-platform).
    pub fn set_stored_background_rgb(&self, r: u8, g: u8, b: u8) {
        let mut bg = self.default_bg.lock().unwrap_or_else(|e| e.into_inner());
        *bg = CanvasRgb { r, g, b };
    }

    /// Records the latest onscreen physical bounds `(x, y, width, height)` for `target_label`.
    pub fn set_target_bounds(&self, target_label: &str, x: i32, y: i32, w: i32, h: i32) {
        if x <= -16_000 || y <= -16_000 || w <= 0 || h <= 0 {
            return;
        }
        let mut guard = self.target_bounds.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(target_label.to_string(), (x, y, w, h));
    }

    /// Returns the last saved onscreen physical bounds `(x, y, width, height)` for `target_label`.
    pub fn saved_target_bounds(&self, target_label: &str) -> Option<(i32, i32, i32, i32)> {
        let guard = self.target_bounds.lock().unwrap_or_else(|e| e.into_inner());
        guard.get(target_label).copied()
    }

    /// Records the bottom-left / bottom-right corner radii (in logical CSS px) for `target_label`.
    pub fn set_target_corner_radii(&self, target_label: &str, radii: (f64, f64)) {
        let mut guard = self
            .target_corner_radii
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.insert(target_label.to_string(), radii);
    }

    /// Returns the stored bottom corner radii (logical CSS px) for `target_label`.
    pub fn target_corner_radii(&self, target_label: &str) -> (f64, f64) {
        let guard = self
            .target_corner_radii
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.get(target_label).copied().unwrap_or((0.0, 0.0))
    }

    /// Returns `true` when `target_label` is currently hidden/parked for a swap session.
    pub fn is_target_swapped(&self, target_label: &str) -> bool {
        let guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard
            .values()
            .any(|entry| entry.target_label == target_label && entry.hidden_native)
    }

    /// Marks `surface_id` as hidden/parked for `generation`. Rejects stale generations.
    pub fn mark_swapped(&self, surface_id: &str, target_label: &str, generation: u64) -> bool {
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.get(surface_id) {
            if generation < existing.generation {
                return false;
            }
        }
        guard.insert(
            surface_id.to_string(),
            ActiveSurfaceSwap {
                target_label: target_label.to_string(),
                generation,
                hidden_native: true,
            },
        );
        true
    }

    /// Returns `true` when `surface_id` is still hidden at `generation` (or any older gen for restore).
    #[cfg(any(target_os = "windows", test))]
    pub fn is_surface_hidden(
        &self,
        surface_id: &str,
        target_label: &str,
        generation: u64,
    ) -> bool {
        let guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.get(surface_id).is_some_and(|entry| {
            entry.target_label == target_label && entry.generation <= generation
        })
    }

    /// Clears a parked swap entry if `generation` is current or newer.
    pub fn finish_restore(&self, surface_id: &str, generation: u64) -> bool {
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get(surface_id) else {
            return false;
        };
        if generation < entry.generation {
            return false;
        }
        guard.remove(surface_id);
        true
    }

    /// Stops any active swap state associated with `target_label` (e.g. tab close/hide).
    pub fn stop_for_target(&self, app: &tauri::AppHandle, target_label: &str) {
        let removed = {
            let mut guard = self
                .swapped_surfaces
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let keys: Vec<String> = guard
                .iter()
                .filter_map(|(k, v)| (v.target_label == target_label).then(|| k.clone()))
                .collect();
            let had_any = !keys.is_empty();
            for key in keys {
                guard.remove(&key);
            }
            had_any
        };
        #[cfg(target_os = "windows")]
        {
            if removed {
                if let Some(child) = tauri::Manager::get_webview(app, target_label) {
                    let _ = restore_webview_fire_and_forget(&child);
                }
            }
            if let Ok(mut bounds_map) = self.target_bounds.lock() {
                bounds_map.remove(target_label);
            }
            if let Ok(mut radii_map) = self.target_corner_radii.lock() {
                radii_map.remove(target_label);
            }
        }
        #[cfg(not(target_os = "windows"))]
        let _ = (app, removed);
    }

    /// Stops all swap sessions at a shell document, tab-switch, or shutdown boundary.
    pub fn stop_all(&self, app: &tauri::AppHandle) {
        let targets: Vec<String> = {
            let mut guard = self
                .swapped_surfaces
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard
                .drain()
                .filter_map(|(_, entry)| entry.hidden_native.then_some(entry.target_label))
                .collect()
        };
        #[cfg(target_os = "windows")]
        {
            for label in targets {
                if let Some(child) = tauri::Manager::get_webview(app, &label) {
                    let _ = restore_webview_fire_and_forget(&child);
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        let _ = (app, targets);
    }
}

fn is_allowed_preview_label(label: &str) -> bool {
    label == "preview"
        || label
            .strip_prefix("preview-")
            .is_some_and(|suffix| !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()))
}

fn require_main_preview_target(
    webview: &tauri::Webview,
    target_label: &str,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("forbidden_caller".to_string());
    }
    if !is_allowed_preview_label(target_label) {
        return Err("invalid_target".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
mod win32_native {
    use std::ffi::c_void;

    pub const SWP_NOZORDER: u32 = 0x0004;
    pub const SWP_NOACTIVATE: u32 = 0x0010;
    pub const SWP_NOCOPYBITS: u32 = 0x0100;
    pub const RGN_OR: i32 = 2;
    pub const RGN_DIFF: i32 = 4;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct WinRect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        pub fn GetClientRect(hwnd: *mut c_void, rect: *mut WinRect) -> i32;
        pub fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
        pub fn SetWindowRgn(hwnd: *mut c_void, hrgn: *mut c_void, redraw: i32) -> i32;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        pub fn CreateRectRgn(x1: i32, y1: i32, x2: i32, y2: i32) -> *mut c_void;
        pub fn CreateRoundRectRgn(
            x1: i32,
            y1: i32,
            x2: i32,
            y2: i32,
            w_ellipse: i32,
            h_ellipse: i32,
        ) -> *mut c_void;
        pub fn CombineRgn(dst: *mut c_void, src1: *mut c_void, src2: *mut c_void, mode: i32)
            -> i32;
        pub fn DeleteObject(obj: *mut c_void) -> i32;
    }

    /// Applies bottom-left / bottom-right card corner rounding to the wrapper `WRY_WEBVIEW` HWND.
    /// Never subtracts popover cutouts and never enumerates or clips Chromium's child HWNDs.
    pub unsafe fn apply_bottom_corner_region(
        child_hwnd: *mut c_void,
        phys_w: i32,
        phys_h: i32,
        eff_scale: f64,
        corner_radii: (f64, f64),
        redraw: bool,
    ) {
        if child_hwnd.is_null() || phys_w <= 1 || phys_h <= 1 {
            return;
        }
        let max_radius = (phys_w.min(phys_h) / 2).max(0);
        let bl_px = ((corner_radii.0.max(0.0) * eff_scale).round() as i32).clamp(0, max_radius);
        let br_px = ((corner_radii.1.max(0.0) * eff_scale).round() as i32).clamp(0, max_radius);

        if bl_px <= 0 && br_px <= 0 {
            SetWindowRgn(child_hwnd, std::ptr::null_mut(), redraw as i32);
            return;
        }

        let base_rgn = if bl_px == br_px {
            let r = bl_px;
            let round_rgn = CreateRoundRectRgn(0, 0, phys_w + 1, phys_h + 1, r * 2, r * 2);
            if round_rgn.is_null() {
                return;
            }
            let top_strip = CreateRectRgn(0, 0, phys_w + 1, r.min(phys_h));
            if !top_strip.is_null() {
                CombineRgn(round_rgn, round_rgn, top_strip, RGN_OR);
                DeleteObject(top_strip);
            }
            round_rgn
        } else {
            let rect_rgn = CreateRectRgn(0, 0, phys_w + 1, phys_h + 1);
            if rect_rgn.is_null() {
                return;
            }
            for &(r, is_right) in &[(bl_px, false), (br_px, true)] {
                if r <= 0 {
                    continue;
                }
                let round = CreateRoundRectRgn(0, 0, phys_w + 1, phys_h + 1, r * 2, r * 2);
                if round.is_null() {
                    continue;
                }
                let x1 = if is_right { (phys_w - r).max(0) } else { 0 };
                let x2 = if is_right { phys_w + 1 } else { r.min(phys_w) };
                let cut = CreateRectRgn(x1, (phys_h - r).max(0), x2, phys_h + 1);
                if !cut.is_null() {
                    CombineRgn(cut, cut, round, RGN_DIFF);
                    CombineRgn(rect_rgn, rect_rgn, cut, RGN_DIFF);
                    DeleteObject(cut);
                }
                DeleteObject(round);
            }
            rect_rgn
        };

        if SetWindowRgn(child_hwnd, base_rgn, redraw as i32) == 0 {
            DeleteObject(base_rgn);
        }
    }
}

/// Applies `ICoreWebView2Controller2::SetDefaultBackgroundColor` synchronously on the UI thread.
#[cfg(target_os = "windows")]
pub fn apply_default_background_color(
    webview: &tauri::Webview,
    r: u8,
    g: u8,
    b: u8,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_COLOR, ICoreWebView2Controller2,
    };
    use windows::core::Interface;

    webview
        .with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                if let Ok(ctrl2) = platform.controller().cast::<ICoreWebView2Controller2>() {
                    let _ = ctrl2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                        A: 255,
                        R: r,
                        G: g,
                        B: b,
                    });
                }
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn apply_default_background_color(
    _webview: &tauri::Webview,
    _r: u8,
    _g: u8,
    _b: u8,
) -> Result<(), String> {
    Ok(())
}

/// Moves `webview` to physical `(x, y, w, h)` and updates its bottom-corner card rounding.
#[cfg(target_os = "windows")]
pub fn move_webview_with_region(
    app: &tauri::AppHandle,
    webview: &tauri::Webview,
    bounds: (i32, i32, i32, i32),
    corner_radii: (f64, f64),
) -> Result<(), String> {
    use std::ffi::c_void;
    use tauri::Manager;

    let (x, y, w, h) = (bounds.0, bounds.1, bounds.2.max(1), bounds.3.max(1));
    let scale = app
        .get_window("main")
        .and_then(|win| win.scale_factor().ok())
        .unwrap_or(1.0);
    webview
        .with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let controller = platform.controller();
                let mut hwnd = std::mem::zeroed();
                if controller.ParentWindow(&mut hwnd).is_err() || hwnd.0.is_null() {
                    return;
                }
                let child_hwnd = hwnd.0 as *mut c_void;
                let dpi = win32_native::GetDpiForWindow(child_hwnd);
                let eff_scale = if dpi >= 96 { dpi as f64 / 96.0 } else { scale };
                let _ = win32_native::SetWindowPos(
                    child_hwnd,
                    std::ptr::null_mut(),
                    x,
                    y,
                    w,
                    h,
                    win32_native::SWP_NOZORDER
                        | win32_native::SWP_NOACTIVATE
                        | win32_native::SWP_NOCOPYBITS,
                );
                let _ = controller.SetBounds(windows::Win32::Foundation::RECT {
                    left: 0,
                    top: 0,
                    right: w,
                    bottom: h,
                });
                win32_native::apply_bottom_corner_region(
                    child_hwnd,
                    w,
                    h,
                    eff_scale,
                    corner_radii,
                    true,
                );
                let _ = controller.NotifyParentWindowPositionChanged();
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn move_webview_with_region(
    _app: &tauri::AppHandle,
    _webview: &tauri::Webview,
    _bounds: (i32, i32, i32, i32),
    _corner_radii: (f64, f64),
) -> Result<(), String> {
    Ok(())
}

/// Applies bottom-corner card rounding to `webview`'s wrapper `WRY_WEBVIEW` HWND.
#[cfg(target_os = "windows")]
pub fn apply_window_region_for_webview(
    app: &tauri::AppHandle,
    webview: &tauri::Webview,
    fallback_bounds: Option<(i32, i32, i32, i32)>,
    corner_radii: (f64, f64),
) -> Result<(), String> {
    use std::ffi::c_void;
    use tauri::Manager;

    let Some(main_window) = app.get_window("main") else {
        return Ok(());
    };
    let scale = main_window.scale_factor().unwrap_or(1.0);
    let main_hwnd_raw = main_window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    if main_hwnd_raw == 0 {
        return Ok(());
    }
    webview
        .with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let mut hwnd = std::mem::zeroed();
                if platform.controller().ParentWindow(&mut hwnd).is_err() {
                    return;
                }
                let target_raw = hwnd.0 as isize;
                if target_raw == 0 || target_raw == main_hwnd_raw {
                    return;
                }
                let child_hwnd = target_raw as *mut c_void;
                let dpi = win32_native::GetDpiForWindow(child_hwnd);
                let eff_scale = if dpi >= 96 { dpi as f64 / 96.0 } else { scale };
                let (mut phys_w, mut phys_h) = {
                    let mut ctrl_bounds = std::mem::zeroed();
                    if platform.controller().Bounds(&mut ctrl_bounds).is_ok() {
                        (
                            ctrl_bounds.right - ctrl_bounds.left,
                            ctrl_bounds.bottom - ctrl_bounds.top,
                        )
                    } else {
                        (0, 0)
                    }
                };
                if phys_w <= 1 || phys_h <= 1 {
                    let mut client = win32_native::WinRect::default();
                    if win32_native::GetClientRect(child_hwnd, &mut client) != 0 {
                        phys_w = client.right - client.left;
                        phys_h = client.bottom - client.top;
                    }
                }
                if (phys_w <= 1 || phys_h <= 1) && fallback_bounds.is_some() {
                    if let Some((_, _, fw, fh)) = fallback_bounds {
                        phys_w = fw;
                        phys_h = fh;
                    }
                }
                win32_native::apply_bottom_corner_region(
                    child_hwnd,
                    phys_w,
                    phys_h,
                    eff_scale,
                    corner_radii,
                    true,
                );
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn apply_window_region_for_webview(
    _app: &tauri::AppHandle,
    _webview: &tauri::Webview,
    _fallback_bounds: Option<(i32, i32, i32, i32)>,
    _corner_radii: (f64, f64),
) -> Result<(), String> {
    Ok(())
}

/// Resizes a parked/hidden WebView2 in place to match its latest saved bounds.
#[cfg(target_os = "windows")]
pub fn resize_parked_webview(
    webview: &tauri::Webview,
    app: &tauri::AppHandle,
) -> Result<(), String> {
    use tauri::Manager;

    let Some(bridge) = app.try_state::<WebView2BridgeState>() else {
        return Ok(());
    };
    let Some(bounds) = bridge.saved_target_bounds(webview.label()) else {
        return Ok(());
    };
    let radii = bridge.target_corner_radii(webview.label());
    move_webview_with_region(app, webview, bounds, radii)
}

#[cfg(not(target_os = "windows"))]
pub fn resize_parked_webview(
    _webview: &tauri::Webview,
    _app: &tauri::AppHandle,
) -> Result<(), String> {
    Ok(())
}

/// Notifies all preview child WebView2 controllers that the parent window moved.
#[cfg(target_os = "windows")]
pub fn notify_parent_window_moved(app: &tauri::AppHandle) {
    use tauri::Manager;

    for (label, wv) in app.webviews() {
        if !is_allowed_preview_label(&label) {
            continue;
        }
        let _ = wv.with_webview(|platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let _ = platform.controller().NotifyParentWindowPositionChanged();
            }
        });
    }
}

#[cfg(not(target_os = "windows"))]
pub fn notify_parent_window_moved(_app: &tauri::AppHandle) {}

#[cfg(target_os = "windows")]
fn restore_webview_fire_and_forget(webview: &tauri::Webview) -> Result<(), String> {
    webview
        .with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let controller = platform.controller();
                let _ = controller.SetIsVisible(true);
                let _ = controller.NotifyParentWindowPositionChanged();
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(target_os = "windows")]
fn call_cdp_batch_fire_and_forget(
    webview: &tauri::Webview,
    calls: Vec<(&'static str, String)>,
) -> Result<(), String> {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

    webview
        .with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                if let Ok(core) = platform.controller().CoreWebView2() {
                    for (method, params) in calls {
                        let method_w = CoTaskMemPWSTR::from(method);
                        let params_w = CoTaskMemPWSTR::from(params.as_str());
                        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                            |_hr, _json| Ok(()),
                        ));
                        let _ = core.CallDevToolsProtocolMethod(
                            *method_w.as_ref().as_pcwstr(),
                            *params_w.as_ref().as_pcwstr(),
                            &handler,
                        );
                    }
                }
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(target_os = "windows")]
fn call_cdp_fire_and_forget(
    webview: &tauri::Webview,
    method: &'static str,
    params_json: &str,
) -> Result<(), String> {
    call_cdp_batch_fire_and_forget(webview, vec![(method, params_json.to_string())])
}

/// Syncs active `--ura-bg-canvas` RGB to `ICoreWebView2Controller2::SetDefaultBackgroundColor`.
#[tauri::command]
pub async fn webview2_bridge_set_background_color(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, WebView2BridgeState>,
    r: u8,
    g: u8,
    b: u8,
    target_label: Option<String>,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("forbidden_caller".to_string());
    }
    state.set_stored_background_rgb(r, g, b);

    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        if let Some(label) = target_label {
            if !is_allowed_preview_label(&label) {
                return Err("invalid_target".to_string());
            }
            if let Some(child) = app.get_webview(&label) {
                let _ = apply_default_background_color(&child, r, g, b);
            }
        } else {
            for (label, child) in app.webviews() {
                if is_allowed_preview_label(&label) {
                    let _ = apply_default_background_color(&child, r, g, b);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, target_label);
    Ok(())
}

/// Captures a single live 1x frame directly from Chromium via `ICoreWebView2::CapturePreview` (PNG bytes).
#[tauri::command]
pub async fn webview2_bridge_capture_frame(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target_label: String,
) -> Result<tauri::ipc::Response, String> {
    require_main_preview_target(&webview, &target_label)?;

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("unsupported_platform".to_string())
    }

    #[cfg(target_os = "windows")]
    {
        use std::sync::Mutex as StdMutex;
        use tauri::Manager;
        use webview2_com::CapturePreviewCompletedHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
        use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
        use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};

        let child = app
            .get_webview(&target_label)
            .ok_or_else(|| "unknown_target".to_string())?;

        let (tx, rx) = tokio::sync::oneshot::channel::<Result<Vec<u8>, String>>();
        let tx_cell = Arc::new(StdMutex::new(Some(tx)));
        let tx_dispatch = tx_cell.clone();

        child
            .with_webview(move |platform| {
                // SAFETY: UI STA thread inside `with_webview`.
                let res: Result<(), String> = (|| unsafe {
                    let core = platform
                        .controller()
                        .CoreWebView2()
                        .map_err(|e| format!("CoreWebView2 failed: {e}"))?;
                    let stream: IStream = CreateStreamOnHGlobal(
                        windows::Win32::Foundation::HGLOBAL::default(),
                        true,
                    )
                    .map_err(|e| format!("CreateStreamOnHGlobal failed: {e}"))?;
                    let stream_read = stream.clone();
                    let tx_done = tx_dispatch.clone();
                    let handler = CapturePreviewCompletedHandler::create(Box::new(move |hr_res| {
                        let out = match hr_res {
                            Ok(()) => read_istream_all(&stream_read),
                            Err(e) => Err(format!("CapturePreview failed: {e}")),
                        };
                        if let Some(sender) = tx_done.lock().ok().and_then(|mut g| g.take()) {
                            let _ = sender.send(out);
                        }
                        Ok(())
                    }));
                    core.CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                        &stream,
                        &handler,
                    )
                    .map_err(|e| format!("CapturePreview invoke failed: {e}"))?;
                    Ok(())
                })();
                if let Err(err) = res {
                    if let Some(sender) = tx_cell.lock().ok().and_then(|mut g| g.take()) {
                        let _ = sender.send(Err(err));
                    }
                }
            })
            .map_err(|_| "operation_failed".to_string())?;

        match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
            Ok(Ok(Ok(bytes))) => Ok(tauri::ipc::Response::new(bytes)),
            Ok(Ok(Err(e))) => Err(e),
            Ok(Err(_)) => Err("capture_cancelled".to_string()),
            Err(_) => Err("capture_timed_out".to_string()),
        }
    }
}

#[cfg(target_os = "windows")]
unsafe fn read_istream_all(
    stream: &windows::Win32::System::Com::IStream,
) -> Result<Vec<u8>, String> {
    use windows::Win32::System::Com::STREAM_SEEK_SET;

    let mut pos = 0u64;
    stream
        .Seek(0, STREAM_SEEK_SET, Some(&mut pos))
        .map_err(|e| format!("IStream::Seek failed: {e}"))?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16384];
    loop {
        let mut read = 0u32;
        let hr = stream.Read(chunk.as_mut_ptr() as *mut _, chunk.len() as u32, Some(&mut read));
        if hr.is_err() {
            return Err(format!("IStream::Read failed: {hr:?}"));
        }
        if read == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..read as usize]);
    }
    Ok(buf)
}

/// Toggles `ICoreWebView2Controller::SetIsVisible(visible)` under monotonic generation fencing
/// for `SwapStateMachine` (`Drawing → Parked` and `Parked → Restoring`).
#[tauri::command]
pub async fn webview2_bridge_set_visible(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, WebView2BridgeState>,
    surface_id: String,
    target_label: String,
    visible: bool,
    generation: u64,
) -> Result<bool, String> {
    require_main_preview_target(&webview, &target_label)?;

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, state, surface_id, visible, generation);
        Ok(false)
    }

    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;

        let child = app
            .get_webview(&target_label)
            .ok_or_else(|| "unknown_target".to_string())?;

        if !visible && !state.mark_swapped(&surface_id, &target_label, generation) {
            return Ok(false);
        }

        let swap_app = app.clone();
        let swap_surface = surface_id.clone();
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<bool, String>>();
        let dispatch_res = child.with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            let res = (|| -> Result<bool, String> {
                let state = swap_app.state::<WebView2BridgeState>();
                if !visible && !state.is_surface_hidden(&swap_surface, &target_label, generation) {
                    return Ok(false);
                }
                unsafe {
                    let controller = platform.controller();
                    controller
                        .SetIsVisible(visible)
                        .map_err(|_| "set_visible_failed".to_string())?;
                    if visible {
                        let completed = state.finish_restore(&swap_surface, generation);
                        let _ = controller.NotifyParentWindowPositionChanged();
                        return Ok(completed);
                    }
                    Ok(true)
                }
            })();
            let _ = tx.send(res);
        });

        if dispatch_res.is_err() {
            if !visible {
                let _ = state.finish_restore(&surface_id, generation);
            }
            return Err("operation_failed".to_string());
        }

        match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
            Ok(Ok(Ok(applied))) => Ok(applied),
            Ok(Ok(Err(e))) => {
                if !visible {
                    let _ = state.finish_restore(&surface_id, generation);
                }
                Err(e)
            }
            Ok(Err(_)) | Err(_) => {
                if !visible {
                    let _ = state.finish_restore(&surface_id, generation);
                }
                Err("set_visible_timed_out".to_string())
            }
        }
    }
}

/// Forwards a wheel scroll event over the swap `<canvas>` directly into Chromium via CDP `Input.dispatchMouseEvent`.
#[tauri::command]
pub async fn webview2_bridge_dispatch_wheel(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target_label: String,
    x: f64,
    y: f64,
    delta_x: f64,
    delta_y: f64,
) -> Result<(), String> {
    require_main_preview_target(&webview, &target_label)?;
    if !x.is_finite() || !y.is_finite() || !delta_x.is_finite() || !delta_y.is_finite() {
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        let Some(child) = app.get_webview(&target_label) else {
            return Ok(());
        };
        let params = serde_json::json!({
            "type": "mouseWheel",
            "x": x.max(0.0),
            "y": y.max(0.0),
            "deltaX": delta_x,
            "deltaY": delta_y,
        })
        .to_string();
        let _ = call_cdp_fire_and_forget(&child, "Input.dispatchMouseEvent", &params);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, x, y, delta_x, delta_y);
    Ok(())
}

/// Forwards a primary mouse click on the swap `<canvas>` directly into Chromium via CDP `Input.dispatchMouseEvent`.
#[tauri::command]
pub async fn webview2_bridge_dispatch_click(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target_label: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    require_main_preview_target(&webview, &target_label)?;
    if !x.is_finite() || !y.is_finite() {
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        let Some(child) = app.get_webview(&target_label) else {
            return Ok(());
        };
        let cx = x.max(0.0);
        let cy = y.max(0.0);
        let move_params = serde_json::json!({
            "type": "mouseMoved",
            "x": cx,
            "y": cy,
        })
        .to_string();
        let down_params = serde_json::json!({
            "type": "mousePressed",
            "x": cx,
            "y": cy,
            "button": "left",
            "clickCount": 1,
        })
        .to_string();
        let up_params = serde_json::json!({
            "type": "mouseReleased",
            "x": cx,
            "y": cy,
            "button": "left",
            "clickCount": 1,
        })
        .to_string();
        let _ = call_cdp_batch_fire_and_forget(
            &child,
            vec![
                ("Input.dispatchMouseEvent", move_params),
                ("Input.dispatchMouseEvent", down_params),
                ("Input.dispatchMouseEvent", up_params),
            ],
        );
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, x, y);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swap_generation_fencing_rejects_stale_updates() {
        let state = WebView2BridgeState::default();
        assert!(state.mark_swapped("s1", "preview-0", 2));
        assert!(state.is_target_swapped("preview-0"));
        assert!(!state.mark_swapped("s1", "preview-0", 1));
        assert!(!state.finish_restore("s1", 1));
        assert!(state.is_target_swapped("preview-0"));
        assert!(state.finish_restore("s1", 2));
        assert!(!state.is_target_swapped("preview-0"));
    }

    #[test]
    fn stored_background_rgb_round_trips() {
        let state = WebView2BridgeState::default();
        assert_eq!(state.default_background_rgb(), (17, 16, 14));
        state.set_stored_background_rgb(252, 251, 249);
        assert_eq!(state.default_background_rgb(), (252, 251, 249));
    }

    #[test]
    fn preview_label_validation_allows_preview_and_numbered_tabs_only() {
        assert!(is_allowed_preview_label("preview"));
        assert!(is_allowed_preview_label("preview-0"));
        assert!(is_allowed_preview_label("preview-42"));
        assert!(!is_allowed_preview_label("main"));
        assert!(!is_allowed_preview_label("preview-"));
        assert!(!is_allowed_preview_label("preview-abc"));
    }
}
