//! The stop keys: a shortcut that works from any app while an agent controls the computer (R11).
//!
//! @primitive StopKeys
//! @invariants
//! - Usagii holds the keys only while an agent is in control, so other apps can use them the rest of the time.
//! - No keys, no control: `arm` fails when another program has them.
//! - Changing them takes the new keys first and lets go of the old ones after, so a refused change changes nothing.
//! - While Settings records new keys, pressing them doesn't stop anything. That ends by itself.
//! - The default and the user's own keys live with the other shortcuts (`appHotkeys`, `hotkey_settings`); the engine
//!   hands them over. This file knows no default.
//!
//! @consumers `computer/native.rs`, `computer/watch.rs`, `control_pill.rs`, `tray.rs`, `lib.rs`, `setup.rs`

use crate::computer::keys::AbortKeys;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

/// Validated v1 wire frame dispatched to the engine when the stop keys are pressed.
pub const ABORT_ALL_FRAME: &str = r#"{"v":1,"id":"hotkey-abort","type":"abort.all","payload":{}}"#;

/// Settings asks again while it records; a page that froze must not keep the stop keys off.
const MAX_HOLD_MS: u64 = 10_000;
/// The shortcut and the hook both see one press.
const SAME_PRESS_MS: u64 = 500;

/// Claims keys for the whole computer.
pub trait Registrar: Send + Sync {
    fn register(&self, keys: AbortKeys) -> Result<(), String>;
    fn unregister(&self, keys: AbortKeys);
}

#[derive(Default)]
struct Claim(Option<AbortKeys>);

impl Claim {
    fn arm(&mut self, registrar: &dyn Registrar, keys: AbortKeys) -> Result<(), String> {
        if self.0 == Some(keys) {
            return Ok(());
        }
        registrar.register(keys)?;
        if let Some(old) = self.0.replace(keys) {
            registrar.unregister(old);
        }
        Ok(())
    }

    fn disarm(&mut self, registrar: &dyn Registrar) {
        if let Some(keys) = self.0.take() {
            registrar.unregister(keys);
        }
    }

    /// Whether the keys can be had, without keeping them.
    fn check(&self, registrar: &dyn Registrar, keys: AbortKeys) -> Result<(), String> {
        if self.0 == Some(keys) {
            return Ok(());
        }
        registrar.register(keys)?;
        registrar.unregister(keys);
        Ok(())
    }
}

type OnStop = Box<dyn Fn() + Send + Sync>;

static CLAIM: Mutex<Claim> = Mutex::new(Claim(None));
static REGISTRAR: OnceLock<Box<dyn Registrar>> = OnceLock::new();
static ON_STOP: OnceLock<OnStop> = OnceLock::new();
/// Read by the shortcut's handler, which runs on the thread `CLAIM`'s holder may be waiting for.
static ARMED: AtomicBool = AtomicBool::new(false);
static HELD_UNTIL: AtomicU64 = AtomicU64::new(0);
static PRESSED_AT: AtomicU64 = AtomicU64::new(0);

fn now() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

/// Once, at start: who claims the keys, and what else to do when they are pressed.
pub fn set_up(registrar: Box<dyn Registrar>, on_stop: OnStop) {
    let _ = REGISTRAR.set(registrar);
    let _ = ON_STOP.set(on_stop);
}

fn with_claim<T>(run: impl FnOnce(&mut Claim, &dyn Registrar) -> Result<T, String>) -> Result<T, String> {
    let registrar = REGISTRAR.get().ok_or("abort_keys_taken")?;
    let mut claim = CLAIM.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    run(&mut claim, registrar.as_ref())
}

/// Takes the keys for as long as an agent is in control.
pub fn arm(keys: AbortKeys) -> Result<(), String> {
    with_claim(|claim, registrar| claim.arm(registrar, keys))?;
    ARMED.store(true, SeqCst);
    Ok(())
}

pub fn disarm() {
    ARMED.store(false, SeqCst);
    let _ = with_claim(|claim, registrar| {
        claim.disarm(registrar);
        Ok(())
    });
}

pub fn check(keys: AbortKeys) -> Result<(), String> {
    with_claim(|claim, registrar| claim.check(registrar, keys))
}

/// New keys from Settings: they replace the old ones at once when those are on, and are only tried when not.
pub fn change(keys: AbortKeys) -> Result<(), String> {
    if ARMED.load(SeqCst) {
        with_claim(|claim, registrar| claim.arm(registrar, keys))
    } else {
        check(keys)
    }
}

/// Settings is recording keys: they stop nothing for this long. 0 ends it.
pub fn hold(ms: u64) {
    HELD_UNTIL.store(if ms == 0 { 0 } else { now() + ms.min(MAX_HOLD_MS) }, SeqCst);
}

/// The stop keys were pressed, seen by the shortcut or by the hook. Quick: the hook waits for it.
pub fn stop_keys_pressed() {
    if !counts(ARMED.load(SeqCst), HELD_UNTIL.load(SeqCst), now()) {
        return;
    }
    // First, and without waiting for the engine: an agent may be typing in another app.
    crate::computer::stop_everything();
    let current = now();
    let before = PRESSED_AT.swap(current, SeqCst);
    if before != 0 && current.saturating_sub(before) < SAME_PRESS_MS {
        return;
    }
    tell_the_engine();
}

/// Stop on the pill and in the tray menu: the same as the keys, also while Settings records new ones.
pub fn stop_now() {
    crate::computer::stop_everything();
    tell_the_engine();
}

fn tell_the_engine() {
    if let Some(on_stop) = ON_STOP.get() {
        on_stop();
    }
}

fn counts(armed: bool, held_until: u64, now: u64) -> bool {
    armed && now >= held_until
}

/// The keys as the global shortcut plugin takes them.
pub struct PluginRegistrar(pub tauri::AppHandle);

impl PluginRegistrar {
    fn shortcut(keys: AbortKeys) -> Option<tauri_plugin_global_shortcut::Shortcut> {
        let name = match keys.key {
            0x08 => "Backspace".to_string(),
            0x09 => "Tab".to_string(),
            0x0d => "Enter".to_string(),
            0x13 => "Pause".to_string(),
            0x1b => "Escape".to_string(),
            0x20 => "Space".to_string(),
            0x21 => "PageUp".to_string(),
            0x22 => "PageDown".to_string(),
            0x23 => "End".to_string(),
            0x24 => "Home".to_string(),
            0x25 => "ArrowLeft".to_string(),
            0x26 => "ArrowUp".to_string(),
            0x27 => "ArrowRight".to_string(),
            0x28 => "ArrowDown".to_string(),
            0x2d => "Insert".to_string(),
            0x2e => "Delete".to_string(),
            code @ 0x30..=0x39 => format!("Digit{}", code - 0x30),
            code @ 0x41..=0x5a => format!("Key{}", char::from(code as u8)),
            code @ 0x70..=0x87 => format!("F{}", code - 0x6f),
            _ => return None,
        };
        let held = [(keys.ctrl, "Control"), (keys.alt, "Alt"), (keys.shift, "Shift")];
        let mut parts: Vec<&str> = held.iter().filter(|(on, _)| *on).map(|(_, part)| *part).collect();
        parts.push(&name);
        parts.join("+").parse().ok()
    }
}

impl Registrar for PluginRegistrar {
    fn register(&self, keys: AbortKeys) -> Result<(), String> {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        let shortcut = Self::shortcut(keys).ok_or("keys_unsupported")?;
        self.0.global_shortcut().register(shortcut).map_err(|_| "abort_keys_taken".to_string())
    }

    fn unregister(&self, keys: AbortKeys) {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        if let Some(shortcut) = Self::shortcut(keys) {
            if let Err(err) = self.0.global_shortcut().unregister(shortcut) {
                eprintln!("usagii: the stop keys could not be given back: {err}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A computer where another program already has some keys.
    struct Desk {
        taken: Vec<AbortKeys>,
        log: Mutex<Vec<(&'static str, AbortKeys)>>,
    }

    impl Registrar for Desk {
        fn register(&self, keys: AbortKeys) -> Result<(), String> {
            if self.taken.contains(&keys) {
                return Err("abort_keys_taken".to_string());
            }
            self.log.lock().expect("log").push(("register", keys));
            Ok(())
        }

        fn unregister(&self, keys: AbortKeys) {
            self.log.lock().expect("log").push(("unregister", keys));
        }
    }

    fn keys(text: &str) -> AbortKeys {
        AbortKeys::parse(text).expect(text)
    }

    #[test]
    fn the_keys_are_held_only_while_armed() {
        let desk = Desk { taken: Vec::new(), log: Mutex::default() };
        let usual = keys("Mod+Alt+Escape");
        let mut claim = Claim::default();
        claim.arm(&desk, usual).expect("arm");
        claim.arm(&desk, usual).expect("armed already");
        claim.disarm(&desk);
        claim.disarm(&desk);
        assert_eq!(*desk.log.lock().expect("log"), [("register", usual), ("unregister", usual)]);
    }

    #[test]
    fn keys_another_program_has_give_no_control() {
        let desk = Desk { taken: vec![keys("Mod+Alt+Escape")], log: Mutex::default() };
        let mut claim = Claim::default();
        assert_eq!(claim.arm(&desk, keys("Mod+Alt+Escape")), Err("abort_keys_taken".to_string()));
        assert!(claim.0.is_none());
    }

    #[test]
    fn a_change_takes_the_new_keys_first_and_a_refused_one_keeps_the_old() {
        let (old, new, taken) = (keys("Mod+Alt+Escape"), keys("Mod+Shift+F9"), keys("Mod+Alt+K"));
        let desk = Desk { taken: vec![taken], log: Mutex::default() };
        let mut claim = Claim::default();
        claim.arm(&desk, old).expect("arm");
        assert!(claim.arm(&desk, taken).is_err());
        assert_eq!(claim.0, Some(old));
        claim.arm(&desk, new).expect("change");
        let log = desk.log.lock().expect("log");
        assert_eq!(*log, [("register", old), ("register", new), ("unregister", old)]);
    }

    #[test]
    fn trying_keys_does_not_keep_them() {
        let (free, taken) = (keys("Mod+Shift+F9"), keys("Mod+Alt+K"));
        let desk = Desk { taken: vec![taken], log: Mutex::default() };
        let claim = Claim::default();
        assert!(claim.check(&desk, taken).is_err());
        claim.check(&desk, free).expect("free");
        assert_eq!(*desk.log.lock().expect("log"), [("register", free), ("unregister", free)]);
    }

    #[test]
    fn a_press_counts_only_while_armed_and_not_while_recording() {
        assert!(counts(true, 0, 5));
        assert!(!counts(false, 0, 5));
        assert!(!counts(true, 10, 5));
        assert!(counts(true, 10, 10));
    }

    #[test]
    fn every_key_the_rules_allow_can_be_registered() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../packages/shared/fixtures/computer-abort-keys.json"
        ))
        .expect("fixture");
        for case in fixture.as_array().expect("list").iter().filter(|case| case["problem"].is_null()) {
            let text = case["keys"].as_str().expect("keys");
            assert!(PluginRegistrar::shortcut(keys(text)).is_some(), "{text}");
        }
    }

    #[test]
    fn the_abort_frame_is_valid_v1() {
        let env = crate::protocol::parse_envelope(ABORT_ALL_FRAME).expect("ABORT_ALL_FRAME must pass R4 validation");
        assert_eq!(env.kind, "abort.all");
    }
}
