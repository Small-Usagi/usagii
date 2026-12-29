//! Looking at and acting in other apps' windows for agents.
//!
//! @primitive ComputerControl
//! @invariants
//! - The engine decides who may use which app (`packages/engine/src/computer-use/`). This side checks again right
//!   before every input that the window is still the same process and program, is in front, and isn't covered.
//! - A program is known by its whole path, never by its title or its file name alone (`programs.rs`). Usagii's own
//!   windows and Windows' sign-in and security windows are always refused.
//! - Control has a number (`lease.rs`): stopping, the user stepping in or the end of a turn ends it for good, so
//!   nothing late still runs. It ends by itself when the engine goes quiet.
//! - No control without a way out: the stop keys and the hooks that notice the user are on, or nothing starts.
//! - What was pressed is let go again, also after an error (`held.rs`).
//! - Values of password fields are never read, and the fields are painted over in pictures.
//! - An agent can paste only what it copied itself.
//!
//! @consumers `host_bridge.rs` (`computer.*` requests), `hotkey.rs` (the stop keys)

use serde_json::Value;

pub mod held;
pub mod keys;
pub mod lease;
pub mod picture;
pub mod pill;
pub mod programs;

#[cfg(windows)]
mod capture;
#[cfg(windows)]
mod input;
#[cfg(windows)]
mod native;
#[cfg(windows)]
mod target;
#[cfg(windows)]
mod watch;

/// Runs one `computer.*` request. Blocking: call it off the async threads.
#[cfg(windows)]
pub fn run(kind: &str, args: &Value) -> Result<Value, String> {
    native::run(kind, args)
}

#[cfg(not(windows))]
pub fn run(_kind: &str, _args: &Value) -> Result<Value, String> {
    Err("unsupported".to_string())
}

/// Stops an action that is running, and refuses new ones for a moment, until the engine has stopped the agents.
pub fn stop_everything() {
    #[cfg(windows)]
    native::stop_everything();
}

#[cfg(windows)]
pub use target::open_programs;

/// Milliseconds since Usagii first asked.
#[cfg(windows)]
fn now() -> u64 {
    use std::sync::OnceLock;
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64 + 1
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_window_that_is_gone_or_not_the_allowed_program_is_refused() {
        for window in ["0x1", "nonsense"] {
            let args = json!({ "window": window, "app": "notepad", "path": "notepad.exe", "pid": 1 });
            assert_eq!(run("computer.look", &args), Err("window_gone".to_string()));
        }
        assert_eq!(run("computer.look", &json!({})), Err("invalid_args".to_string()));
        assert_eq!(run("computer.nope", &json!({})), Err("unknown_request".to_string()));
    }

    #[test]
    fn nothing_acts_without_control() {
        let act = |lease: u64| {
            let args = json!({ "lease": lease, "window": "0x1", "app": "notepad", "path": "n", "pid": 1, "action": "keys" });
            run("computer.act", &args)
        };
        assert_eq!(act(0), Err("invalid_args".to_string()));
        assert_eq!(act(9), Err("no_control".to_string()));
        run("computer.stop", &json!({ "lease": 9 })).expect("stop");
        assert_eq!(act(9), Err("stopped".to_string()));
        // Keys Windows needs itself never give control.
        let keys = json!({ "lease": 10, "keys": "Alt+Tab" });
        assert_eq!(run("computer.arm", &keys), Err("keys_reserved".to_string()));
    }
}
