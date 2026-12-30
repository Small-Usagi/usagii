//! The `computer.*` requests on Windows.

use super::keys::{copies, parse_keys, pastes, AbortKeys};
use super::lease::Lease;
use super::pill::News;
use super::target::{open_windows, out_of_reach, Target};
use super::{capture, input, now, watch};
use crate::control_pill;
use crate::platform::{self, UiaActionKind, UiaActionRequest};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU32, Ordering::SeqCst};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
use windows_sys::Win32::UI::WindowsAndMessaging::IsIconic;

/// Time for an app to show what changed.
const SETTLE_MS: u64 = 250;

static LEASE: Mutex<Lease> = Mutex::new(Lease::new());
/// One action at a time.
static ACTING: Mutex<()> = Mutex::new(());
/// Taking and giving up control. Never taken by the hooks or the main thread: it is held while waiting for them.
static SWITCHING: Mutex<()> = Mutex::new(());
/// The clipboard's number after the agent copied something itself; 0 when it hasn't.
static AGENT_COPY: AtomicU32 = AtomicU32::new(0);

fn lock<T>(mutex: &'static Mutex<T>) -> MutexGuard<'static, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn stop_everything() {
    let ended = lock(&LEASE).stop_everything(now());
    control_pill::tell(News::Over { lease: ended });
}

pub fn run(kind: &str, args: &Value) -> Result<Value, String> {
    match kind {
        "computer.windows" => Ok(json!(open_windows()
            .iter()
            .map(|w| json!({
                "window": format!("0x{:x}", w.hwnd),
                "app": w.app,
                "name": w.name,
                "path": w.path,
                "pid": w.pid,
                "title": w.title,
                "minimized": w.minimized,
            }))
            .collect::<Vec<_>>())),
        "computer.look" => look(args),
        "computer.arm" => arm(args),
        "computer.keep" => {
            lock(&LEASE).renew(lease_of(args)?, now());
            Ok(json!({}))
        }
        "computer.act" => {
            let result = act(args);
            input::free_soon();
            if result.as_ref().is_err_and(|code| code.starts_with("user_active")) {
                if let (Ok(lease), Ok(target)) = (lease_of(args), Target::from(args)) {
                    let (app, window) = (target.name(), target.hwnd as isize);
                    control_pill::tell(News::Paused { lease, app, window });
                }
            }
            result
        }
        "computer.stop" => {
            lock(&LEASE).stop(lease_of(args)?);
            Ok(json!({}))
        }
        "computer.answered" => {
            let go_on = args.get("goOn").and_then(Value::as_bool) == Some(true);
            control_pill::tell(News::Answered { lease: lease_of(args)?, go_on });
            Ok(json!({}))
        }
        "computer.release" => {
            release(lease_of(args)?);
            Ok(json!({}))
        }
        "computer.abort_keys.check" => {
            let keys = stop_keys_of(args)?;
            let _switching = lock(&SWITCHING);
            crate::hotkey::check(keys).map(|()| json!({}))
        }
        "computer.abort_keys.change" => {
            let keys = stop_keys_of(args)?;
            let _switching = lock(&SWITCHING);
            crate::hotkey::change(keys)?;
            if watch::stop_keys().is_some() {
                watch::set_stop_keys(Some(keys));
                control_pill::show_keys(args["keys"].as_str().unwrap_or_default());
            }
            Ok(json!({}))
        }
        "computer.abort_keys.hold" => {
            crate::hotkey::hold(args.get("ms").and_then(Value::as_u64).unwrap_or(0));
            Ok(json!({}))
        }
        _ => Err("unknown_request".to_string()),
    }
}

fn lease_of(args: &Value) -> Result<u64, String> {
    args.get("lease").and_then(Value::as_u64).filter(|lease| *lease > 0).ok_or_else(|| "invalid_args".to_string())
}

fn stop_keys_of(args: &Value) -> Result<AbortKeys, String> {
    let text = args.get("keys").and_then(Value::as_str).ok_or("invalid_args")?;
    AbortKeys::parse(text).map_err(|problem| format!("keys_{problem}"))
}

/// Gives the agent control: from now on the user's input and the stop keys end it. No control without both.
fn arm(args: &Value) -> Result<Value, String> {
    let lease = lease_of(args)?;
    let keys = stop_keys_of(args)?;
    let _switching = lock(&SWITCHING);
    lock(&LEASE).start(lease, now())?;
    let ready = watch::start(tick).and_then(|()| crate::hotkey::arm(keys));
    if let Err(code) = ready {
        disarm(lease);
        return Err(code);
    }
    watch::set_stop_keys(Some(keys));
    watch::forget_user();
    control_pill::show_keys(args["keys"].as_str().unwrap_or_default());
    Ok(json!({}))
}

fn release(lease: u64) {
    let _switching = lock(&SWITCHING);
    disarm(lease);
}

fn disarm(lease: u64) {
    if lock(&LEASE).release(lease) {
        watch::set_stop_keys(None);
        watch::stop();
        crate::hotkey::disarm();
        AGENT_COPY.store(0, SeqCst);
        platform::default_platform().forget();
        control_pill::tell(News::Over { lease });
    }
}

/// Ends control when the engine crashed or hangs. Runs on the hooks' thread, so the work goes elsewhere.
fn tick() {
    let lost = lock(&LEASE).lost(now());
    if let Some(lease) = lost {
        std::thread::spawn(move || release(lease));
    }
}

fn look(args: &Value) -> Result<Value, String> {
    let target = Target::from(args)?;
    let snapshot = platform::default_platform().snapshot(Some(&target.id)).map_err(|error| {
        if error.starts_with("uia_timeout") { "timeout" } else { "unreadable" }.to_string()
    })?;
    let mut answer = serde_json::to_value(&snapshot).map_err(|_| "failed".to_string())?;
    // The handle could have passed to another program while the window was being read.
    target.check()?;
    if args.get("picture").and_then(Value::as_bool) == Some(true) {
        if unsafe { IsIconic(target.hwnd) } != 0 {
            return Err("minimized".to_string());
        }
        answer["picture"] = capture::photograph(&target)?;
    }
    Ok(answer)
}

fn act(args: &Value) -> Result<Value, String> {
    let lease = lease_of(args)?;
    let pause = args.get("pause").and_then(Value::as_bool) != Some(false);
    let allowed = || -> Result<(), String> {
        lock(&LEASE).check(lease, now())?;
        if pause && watch::user_active() {
            return Err("user_active".to_string());
        }
        Ok(())
    };
    allowed()?;
    let _one = lock(&ACTING);
    allowed()?;
    if let Some(code) = input::blocked() {
        return Err(code.to_string());
    }
    let target = Target::from(args)?;
    if out_of_reach(target.pid()) {
        return Err("elevated_target_blocked".to_string());
    }
    let tell_acting = || {
        control_pill::tell(News::Acting { lease, app: target.name(), window: target.hwnd as isize });
    };
    let text = |key: &str| args.get(key).and_then(Value::as_str);
    let request = |action: UiaActionKind| UiaActionRequest {
        generation: args.get("generation").and_then(Value::as_u64).unwrap_or(0),
        ref_id: text("ref").unwrap_or_default().to_string(),
        action,
        value: text("text").map(str::to_string),
        window_hwnd: Some(target.hwnd as isize),
    };
    // Right before input: still allowed, and still the window the user agreed to.
    let ready = || allowed().and_then(|()| target.in_front());
    match text("action").unwrap_or_default() {
        kind @ ("press" | "set_text" | "focus") => {
            tell_acting();
            let action = match kind {
                "press" => UiaActionKind::Invoke,
                "set_text" => UiaActionKind::SetValue,
                _ => UiaActionKind::Focus,
            };
            platform::default_platform().invoke(&request(action)).map_err(|error| element_problem(&error))?;
        }
        kind @ ("click" | "scroll") => {
            tell_acting();
            target.bring_to_front(allowed)?;
            let point = if text("ref").is_some() {
                // Where the element is now, not where it was when the agent looked.
                let edges = platform::default_platform()
                    .locate(&request(UiaActionKind::Focus))
                    .map_err(|error| element_problem(&error))?;
                middle_of(&target, edges)?
            } else {
                point_in(&target, args)?
            };
            let steady = || {
                ready()?;
                input::hands_off()?;
                target.uncovered(point)?;
                ready()
            };
            control_pill::make_way(point.x, point.y);
            steady()?;
            input::hover(point)?;
            if kind == "scroll" {
                let steps = args.get("steps").and_then(Value::as_i64).unwrap_or(0).clamp(-30, 30);
                for _ in 0..steps.abs() {
                    steady()?;
                    input::wheel(point, steps > 0)?;
                }
            } else {
                steady()?;
                let double = args.get("double").and_then(Value::as_bool) == Some(true);
                input::click(point, text("button") == Some("right"), double)?;
            }
        }
        "type" => {
            let text = text("text").unwrap_or_default().replace("\r\n", "\n");
            // Some fields take control characters as shortcuts, pasting among them.
            if text.chars().any(|letter| letter.is_control() && !matches!(letter, '\n' | '\t')) {
                return Err("text_refused".to_string());
            }
            tell_acting();
            // The rest of a long text: when another window came up in between, it must not be pushed aside.
            if args.get("goesOn").and_then(Value::as_bool) != Some(true) {
                target.bring_to_front(allowed)?;
            }
            let writer = input::Writer::for_window(target.hwnd);
            for (typed, letter) in text.chars().enumerate() {
                input::hands_off()
                    .and_then(|()| writer.write(letter, &ready))
                    .map_err(|code| format!("{code}:{typed}"))?;
            }
        }
        "keys" => {
            let codes = parse_keys(text("keys").unwrap_or_default())
                .filter(|codes| !watch::stop_keys().is_some_and(|keys| keys.matches(codes)))
                .ok_or("keys_refused")?;
            // The user's clipboard can hold anything; the agent gets only what it put there.
            let clipboard = unsafe { GetClipboardSequenceNumber() };
            if pastes(&codes) && (clipboard == 0 || clipboard != AGENT_COPY.load(SeqCst)) {
                return Err("clipboard_not_yours".to_string());
            }
            tell_acting();
            target.bring_to_front(allowed)?;
            input::hands_off()?;
            let (copy_clipboard, user_activity) =
                (unsafe { GetClipboardSequenceNumber() }, watch::user_activity_count());
            input::press(&codes, &ready)?;
            if copies(&codes) {
                std::thread::sleep(Duration::from_millis(SETTLE_MS));
                let after = unsafe { GetClipboardSequenceNumber() };
                if after != copy_clipboard && watch::user_activity_count() == user_activity {
                    AGENT_COPY.store(after, SeqCst);
                }
            }
        }
        _ => return Err("invalid_args".to_string()),
    }
    std::thread::sleep(Duration::from_millis(SETTLE_MS));
    Ok(json!({}))
}

fn element_problem(error: &str) -> String {
    if error.starts_with("stale_ref") {
        "stale"
    } else if error.starts_with("uia_timeout") {
        "timeout"
    } else {
        "not_possible"
    }
    .to_string()
}

/// `x` and `y` are parts of the window, 0 to 1, so they hold when it moves or the picture was made smaller.
fn point_in(target: &Target, args: &Value) -> Result<POINT, String> {
    let part = |key: &str| {
        args.get(key)
            .and_then(Value::as_f64)
            .filter(|value| (0.0..=1.0).contains(value))
            .ok_or_else(|| "invalid_args".to_string())
    };
    let (x, y) = (part("x")?, part("y")?);
    let rect = target.rect()?;
    let along = |from: i32, to: i32, part: f64| (from + (f64::from(to - from) * part) as i32).min(to - 1);
    Ok(POINT { x: along(rect.left, rect.right, x), y: along(rect.top, rect.bottom, y) })
}

/// The middle of the part of an element that is inside its window.
fn middle_of(target: &Target, edges: platform::PixelEdges) -> Result<POINT, String> {
    let rect = target.rect()?;
    let inside = |from: f64, to: f64, low: i32, high: i32| {
        let (from, to) = (from.max(f64::from(low)), to.min(f64::from(high)));
        (to > from).then_some(((from + to) / 2.0) as i32)
    };
    match (
        inside(edges.left, edges.right, rect.left, rect.right),
        inside(edges.top, edges.bottom, rect.top, rect.bottom),
    ) {
        (Some(x), Some(y)) => Ok(POINT { x, y }),
        _ => Err("off_screen".to_string()),
    }
}
