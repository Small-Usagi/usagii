//! WebView2 & host process-tree memory governance (Pillar 2).
//!
//! - Tracks main window focus / minimized state with a 5-second grace timer before entering
//!   `MemoryTargetLevel::Low` (`ICoreWebView2_19::SetMemoryUsageTargetLevel`) and trimming
//!   process-tree working sets (`K32EmptyWorkingSet` across the Rust host + child WebView2 PIDs
//!   from `ICoreWebView2Environment8::GetProcessInfos`).
//! - Immediately restores `MemoryTargetLevel::Normal` on window focus, cancelling any pending
//!   background trim via a monotonic generation counter.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Delay after losing focus or minimizing before lowering WebView2 memory target & trimming working sets.
pub const BACKGROUND_TRIM_DELAY_MS: u64 = 5_000;

/// Target memory profile applied to WebView2 instances (`COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryTargetLevel {
    Normal,
    Low,
}

/// Platform-agnostic decision returned when window focus or minimize state changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GovernanceAction {
    /// No transition needed.
    None,
    /// Immediately restore `MemoryTargetLevel::Normal` (cancelling any pending trim).
    RestoreNormal,
    /// Schedule a background trim for `generation` after `delay`.
    ScheduleLowTrim { generation: u64, delay: Duration },
}

#[derive(Debug)]
struct GovernanceInner {
    focused: bool,
    minimized: bool,
    current_level: MemoryTargetLevel,
    trim_delay: Duration,
}

/// Thread-safe state machine governing when the host and child WebView2 processes enter low-memory mode.
#[derive(Debug, Clone)]
pub struct MemoryGovernanceState {
    generation: Arc<AtomicU64>,
    inner: Arc<Mutex<GovernanceInner>>,
}

impl Default for MemoryGovernanceState {
    fn default() -> Self {
        Self::with_delay(Duration::from_millis(BACKGROUND_TRIM_DELAY_MS))
    }
}

impl MemoryGovernanceState {
    pub fn with_delay(trim_delay: Duration) -> Self {
        Self {
            generation: Arc::new(AtomicU64::new(0)),
            inner: Arc::new(Mutex::new(GovernanceInner {
                focused: true,
                minimized: false,
                current_level: MemoryTargetLevel::Normal,
                trim_delay,
            })),
        }
    }

    pub fn current_level(&self) -> MemoryTargetLevel {
        self.inner
            .lock()
            .map(|g| g.current_level)
            .unwrap_or(MemoryTargetLevel::Normal)
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Updates focus state and returns the next governance action.
    pub fn on_focus_change(&self, focused: bool) -> GovernanceAction {
        let Ok(mut inner) = self.inner.lock() else {
            return GovernanceAction::None;
        };
        if inner.focused == focused {
            return GovernanceAction::None;
        }
        inner.focused = focused;
        if focused && !inner.minimized {
            self.generation.fetch_add(1, Ordering::SeqCst);
            if inner.current_level == MemoryTargetLevel::Low {
                inner.current_level = MemoryTargetLevel::Normal;
                return GovernanceAction::RestoreNormal;
            }
            return GovernanceAction::None;
        }
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        GovernanceAction::ScheduleLowTrim {
            generation: gen,
            delay: inner.trim_delay,
        }
    }

    /// Updates minimized state and returns the next governance action.
    pub fn on_minimized_change(&self, minimized: bool) -> GovernanceAction {
        let Ok(mut inner) = self.inner.lock() else {
            return GovernanceAction::None;
        };
        if inner.minimized == minimized {
            return GovernanceAction::None;
        }
        inner.minimized = minimized;
        if !minimized && inner.focused {
            self.generation.fetch_add(1, Ordering::SeqCst);
            if inner.current_level == MemoryTargetLevel::Low {
                inner.current_level = MemoryTargetLevel::Normal;
                return GovernanceAction::RestoreNormal;
            }
            return GovernanceAction::None;
        }
        if minimized {
            let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
            return GovernanceAction::ScheduleLowTrim {
                generation: gen,
                delay: inner.trim_delay,
            };
        }
        GovernanceAction::None
    }

    /// Attempts to commit a scheduled low-memory transition if `generation` is still current
    /// and the window remains unfocused or minimized.
    pub fn try_commit_low_trim(&self, expected_generation: u64) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if self.generation.load(Ordering::SeqCst) != expected_generation {
            return false;
        }
        if inner.focused && !inner.minimized {
            return false;
        }
        inner.current_level = MemoryTargetLevel::Low;
        true
    }
}

/// Dispatches focus/minimize transitions into `MemoryGovernanceState`, applying WebView2
/// `ICoreWebView2_19::SetMemoryUsageTargetLevel` and Win32 `K32EmptyWorkingSet` when appropriate.
pub fn handle_governance_action(
    app: &tauri::AppHandle,
    state: &MemoryGovernanceState,
    action: GovernanceAction,
) {
    match action {
        GovernanceAction::None => {}
        GovernanceAction::RestoreNormal => {
            apply_memory_target_level(app, MemoryTargetLevel::Normal);
        }
        GovernanceAction::ScheduleLowTrim { generation, delay } => {
            let app_handle = app.clone();
            let gov_state = state.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(delay).await;
                if gov_state.try_commit_low_trim(generation) {
                    apply_memory_target_level(&app_handle, MemoryTargetLevel::Low);
                    trim_process_tree_working_sets(&app_handle);
                }
            });
        }
    }
}

/// Applies `ICoreWebView2_19::SetMemoryUsageTargetLevel` to the main shell and all active preview webviews.
/// Preserves active WebSockets and streaming connections while releasing idle Chromium caches.
#[cfg(windows)]
pub fn apply_memory_target_level(app: &tauri::AppHandle, level: MemoryTargetLevel) {
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;

    let target = match level {
        MemoryTargetLevel::Normal => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        MemoryTargetLevel::Low => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    };

    for (_label, webview) in app.webviews() {
        let _ = webview.with_webview(move |platform_webview| {
            // SAFETY: COM calls run on the WebView2 UI thread via `with_webview`.
            unsafe {
                let Ok(core) = platform_webview.controller().CoreWebView2() else {
                    return;
                };
                if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
                    let _ = core19.SetMemoryUsageTargetLevel(target);
                }
            }
        });
    }
}

#[cfg(not(windows))]
pub fn apply_memory_target_level(_app: &tauri::AppHandle, _level: MemoryTargetLevel) {}

/// Trims the working set of the Rust host process and all child WebView2 processes returned by
/// `ICoreWebView2Environment8::GetProcessInfos` using Win32 `K32EmptyWorkingSet`.
#[cfg(windows)]
pub fn trim_process_tree_working_sets(app: &tauri::AppHandle) {
    use std::collections::BTreeSet;
    use std::sync::mpsc;
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment8, ICoreWebView2_2,
    };
    use windows_core::Interface;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::ProcessStatus::K32EmptyWorkingSet;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA,
    };

    let mut pids = BTreeSet::<u32>::new();
    for (_label, webview) in app.webviews() {
        let (tx, rx) = mpsc::channel::<Vec<u32>>();
        let scheduled = webview.with_webview(move |platform_webview| {
            let mut found = Vec::new();
            // SAFETY: COM calls run on the WebView2 UI thread via `with_webview`.
            unsafe {
                if let Ok(core) = platform_webview.controller().CoreWebView2() {
                    if let Ok(core2) = core.cast::<ICoreWebView2_2>() {
                        if let Ok(env) = core2.Environment() {
                            if let Ok(env8) = env.cast::<ICoreWebView2Environment8>() {
                                if let Ok(infos) = env8.GetProcessInfos() {
                                    let mut count = 0u32;
                                    if infos.Count(&mut count).is_ok() {
                                        for idx in 0..count {
                                            if let Ok(info) = infos.GetValueAtIndex(idx) {
                                                let mut pid = 0i32;
                                                if info.ProcessId(&mut pid).is_ok() && pid > 0 {
                                                    found.push(pid as u32);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            let _ = tx.send(found);
        });
        if scheduled.is_ok() {
            if let Ok(found) = rx.recv_timeout(Duration::from_millis(250)) {
                pids.extend(found);
            }
        }
    }

    // SAFETY: `GetCurrentProcess` returns a pseudo-handle that must not be closed.
    unsafe {
        let _ = K32EmptyWorkingSet(GetCurrentProcess());
    }

    let current_pid = std::process::id();
    for pid in pids {
        if pid == 0 || pid == current_pid {
            continue;
        }
        // SAFETY: `OpenProcess` returns a handle we own and close unconditionally if non-null.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
            if !handle.is_null() {
                let _ = K32EmptyWorkingSet(handle);
                let _ = CloseHandle(handle);
            }
        }
    }
}

#[cfg(not(windows))]
pub fn trim_process_tree_working_sets(_app: &tauri::AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unfocus_schedules_low_trim_and_focus_cancels_stale_generation() {
        let gov = MemoryGovernanceState::with_delay(Duration::from_millis(5_000));
        assert_eq!(gov.current_level(), MemoryTargetLevel::Normal);

        let action = gov.on_focus_change(false);
        let gen = match action {
            GovernanceAction::ScheduleLowTrim { generation, delay } => {
                assert_eq!(delay, Duration::from_millis(5_000));
                generation
            }
            other => panic!("expected ScheduleLowTrim, got {other:?}"),
        };

        // Refocusing before the 5s timer expires invalidates `gen`.
        assert_eq!(gov.on_focus_change(true), GovernanceAction::None);
        assert!(!gov.try_commit_low_trim(gen));
        assert_eq!(gov.current_level(), MemoryTargetLevel::Normal);
    }

    #[test]
    fn low_trim_commits_when_still_unfocused_and_restores_on_focus() {
        let gov = MemoryGovernanceState::with_delay(Duration::from_millis(5_000));
        let gen = match gov.on_focus_change(false) {
            GovernanceAction::ScheduleLowTrim { generation, .. } => generation,
            other => panic!("expected ScheduleLowTrim, got {other:?}"),
        };

        assert!(gov.try_commit_low_trim(gen));
        assert_eq!(gov.current_level(), MemoryTargetLevel::Low);

        // Regaining focus restores Normal immediately.
        assert_eq!(gov.on_focus_change(true), GovernanceAction::RestoreNormal);
        assert_eq!(gov.current_level(), MemoryTargetLevel::Normal);
    }

    #[test]
    fn minimized_window_stays_low_until_unminimized_and_focused() {
        let gov = MemoryGovernanceState::with_delay(Duration::from_millis(5_000));
        let gen = match gov.on_minimized_change(true) {
            GovernanceAction::ScheduleLowTrim { generation, .. } => generation,
            other => panic!("expected ScheduleLowTrim, got {other:?}"),
        };
        assert!(gov.try_commit_low_trim(gen));
        assert_eq!(gov.current_level(), MemoryTargetLevel::Low);

        // Unminimizing while still focused restores Normal immediately.
        assert_eq!(gov.on_minimized_change(false), GovernanceAction::RestoreNormal);
        assert_eq!(gov.current_level(), MemoryTargetLevel::Normal);
    }
}
