//! Noticing the user, and the stop keys, while an agent is in control.
//!
//! @primitive ControlWatch
//! @invariants
//! - The hooks only note that something happened, never what was typed, and exist only while an agent is in control.
//! - Input that isn't ours counts as the user stepping in. Ours carries a random mark that is new in every run, so
//!   another program can't pass for it.
//! - Windows drops a slow hook without a word, so both are set again every few seconds.
//!
//! @consumers `computer/native.rs`, `computer/input.rs`

use super::keys::AbortKeys;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering::SeqCst};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// A knock against the desk is not stepping in.
const MOVED_PIXELS: i32 = 24;
/// Movement with a longer rest in between doesn't add up.
const MOVE_REST_MS: u64 = 1_000;
const TICK_MS: u32 = 1_000;
const HOOKS_AGAIN_TICKS: u32 = 10;

static USER_ACTIVE: AtomicBool = AtomicBool::new(false);
static USER_ACTIVITY_COUNT: AtomicU64 = AtomicU64::new(0);
static MOVED: AtomicI32 = AtomicI32::new(0);
static MOVED_AT: AtomicU64 = AtomicU64::new(0);
static LAST_X: AtomicI32 = AtomicI32::new(i32::MIN);
static LAST_Y: AtomicI32 = AtomicI32::new(i32::MIN);
/// The stop keys while they are on, as `AbortKeys::pack`. A hook must not wait for a lock.
static STOP_KEYS: AtomicU32 = AtomicU32::new(0);
/// Thread of the hooks; 0 while nobody is in control.
static WATCHER: AtomicU32 = AtomicU32::new(0);
static WATCHER_LOCK: Mutex<()> = Mutex::new(());
/// Leaf lock serializing watcher claim against caller timeout cancellation (never held in hooks).
static CLAIM_LOCK: Mutex<()> = Mutex::new(());

/// On every input we send, so the hooks can tell it from the user's.
pub fn mark() -> usize {
    static MARK: OnceLock<usize> = OnceLock::new();
    *MARK.get_or_init(|| {
        let mut bytes = [0u8; std::mem::size_of::<usize>()];
        // Without randomness the address of a static still differs from run to run.
        if getrandom::fill(&mut bytes).is_err() {
            return std::ptr::from_ref(&MARK) as usize;
        }
        usize::from_ne_bytes(bytes) | 1
    })
}

fn note_user_active() {
    USER_ACTIVITY_COUNT.fetch_add(1, SeqCst);
    USER_ACTIVE.store(true, SeqCst);
}

pub fn user_active() -> bool {
    USER_ACTIVE.load(SeqCst)
}

/// Monotonic count of user-input events noticed by the hooks (never reset by `forget_user`).
pub fn user_activity_count() -> u64 {
    USER_ACTIVITY_COUNT.load(SeqCst)
}

/// What the user did before the agent got control doesn't pause it.
pub fn forget_user() {
    MOVED.store(0, SeqCst);
    LAST_X.store(i32::MIN, SeqCst);
    LAST_Y.store(i32::MIN, SeqCst);
    USER_ACTIVE.store(false, SeqCst);
}

pub fn set_stop_keys(keys: Option<AbortKeys>) {
    STOP_KEYS.store(keys.map_or(0, |keys| keys.pack()), SeqCst);
}

pub fn stop_keys() -> Option<AbortKeys> {
    AbortKeys::unpack(STOP_KEYS.load(SeqCst))
}

unsafe extern "system" fn on_key(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let event = &*(lparam as *const KBDLLHOOKSTRUCT);
        if event.dwExtraInfo != mark() {
            note_user_active();
            // The shortcut does this too. This is for when Usagii's window hangs, which gets the shortcut's message.
            let down = matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            if let Some(keys) = stop_keys().filter(|keys| down && event.vkCode == u32::from(keys.key)) {
                let held = |key: u16| GetAsyncKeyState(i32::from(key)) < 0;
                if (held(VK_CONTROL), held(VK_MENU), held(VK_SHIFT)) == (keys.ctrl, keys.alt, keys.shift) {
                    crate::hotkey::stop_keys_pressed();
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn on_mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let event = &*(lparam as *const MSLLHOOKSTRUCT);
        let last = (LAST_X.swap(event.pt.x, SeqCst), LAST_Y.swap(event.pt.y, SeqCst));
        if event.dwExtraInfo != mark() {
            if wparam as u32 != WM_MOUSEMOVE {
                note_user_active();
            } else if last.0 != i32::MIN {
                let step = (event.pt.x - last.0).abs() + (event.pt.y - last.1).abs();
                let now = super::now();
                if now.saturating_sub(MOVED_AT.swap(now, SeqCst)) > MOVE_REST_MS {
                    MOVED.store(0, SeqCst);
                }
                if MOVED.fetch_add(step, SeqCst).saturating_add(step) > MOVED_PIXELS {
                    note_user_active();
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

struct Hooks([HHOOK; 2]);

impl Hooks {
    unsafe fn set() -> Self {
        Self([
            SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), std::ptr::null_mut(), 0),
            SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), std::ptr::null_mut(), 0),
        ])
    }

    fn work(&self) -> bool {
        self.0.iter().all(|hook| !hook.is_null())
    }
}

impl Drop for Hooks {
    fn drop(&mut self) {
        for hook in self.0.into_iter().filter(|hook| !hook.is_null()) {
            unsafe { UnhookWindowsHookEx(hook) };
        }
    }
}

/// Starts noticing the user's own input. `on_tick` runs every second on the hooks' thread, so it must be quick.
pub fn start(on_tick: fn()) -> Result<(), String> {
    let _lock = WATCHER_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if WATCHER.load(SeqCst) != 0 {
        return Ok(());
    }
    let (ready, started) = std::sync::mpsc::channel();
    let cancelled = std::sync::Arc::new(AtomicBool::new(false));
    let thread_cancelled = std::sync::Arc::clone(&cancelled);
    std::thread::spawn(move || unsafe {
        let mut hooks = Hooks::set();
        let mut message: MSG = std::mem::zeroed();
        // Makes the queue `stop` posts to.
        PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
        let works = hooks.work();
        let tid = GetCurrentThreadId();
        let claimed = {
            let _claim = CLAIM_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if works
                && !thread_cancelled.load(SeqCst)
                && WATCHER.compare_exchange(0, tid, SeqCst, SeqCst).is_ok()
            {
                if ready.send(true).is_ok() {
                    true
                } else {
                    let _ = WATCHER.compare_exchange(tid, 0, SeqCst, SeqCst);
                    false
                }
            } else {
                if !thread_cancelled.load(SeqCst) {
                    let _ = ready.send(false);
                }
                false
            }
        };
        if !claimed {
            return;
        }
        SetTimer(std::ptr::null_mut(), 0, TICK_MS, None);
        let mut ticks = 0;
        while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
            if message.message == WM_TIMER {
                ticks += 1;
                if ticks % HOOKS_AGAIN_TICKS == 0 {
                    let again = Hooks::set();
                    if again.work() {
                        hooks = again;
                    }
                }
                on_tick();
            }
        }
        drop(hooks);
    });
    if started.recv_timeout(Duration::from_secs(3)) == Ok(true) {
        Ok(())
    } else {
        let _claim = CLAIM_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if started.try_recv() == Ok(true) {
            Ok(())
        } else {
            cancelled.store(true, SeqCst);
            drop(started);
            Err("cannot_pause".to_string())
        }
    }
}

pub fn stop() {
    let _lock = WATCHER_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    LAST_X.store(i32::MIN, SeqCst);
    LAST_Y.store(i32::MIN, SeqCst);
    let thread = WATCHER.swap(0, SeqCst);
    if thread != 0 {
        unsafe { PostThreadMessageW(thread, WM_QUIT, 0, 0) };
    }
}
