//! Keys and mouse buttons that are down, so none stays down.
//!
//! @primitive HeldKeys
//! @invariants
//! - What was pressed is released when this goes out of scope: at the end, on an error, and in a panic.
//! - A release Windows refuses (a sign-in screen came up) is kept and tried again until it works.
//!
//! @consumers `computer/input.rs`

use std::sync::Mutex;

/// Sends one key: its code, and whether it goes down. `false` when Windows did not take it.
pub type SendKey<'a> = &'a dyn Fn(u16, bool) -> bool;

pub struct HeldKeys<'a> {
    down: Vec<u16>,
    send: SendKey<'a>,
    stuck: &'a Mutex<Vec<u16>>,
}

impl<'a> HeldKeys<'a> {
    pub fn new(send: SendKey<'a>, stuck: &'a Mutex<Vec<u16>>) -> Self {
        Self { down: Vec::new(), send, stuck }
    }

    pub fn press(&mut self, code: u16) -> bool {
        let taken = (self.send)(code, true);
        if taken {
            self.down.push(code);
        }
        taken
    }

    /// Lets go of the key pressed last.
    pub fn release_last(&mut self) -> bool {
        let Some(code) = self.down.pop() else {
            return true;
        };
        let taken = (self.send)(code, false);
        if !taken {
            self.stuck.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(code);
        }
        taken
    }

    pub fn is_empty(&self) -> bool {
        self.down.is_empty()
    }
}

impl Drop for HeldKeys<'_> {
    fn drop(&mut self) {
        while !self.is_empty() {
            self.release_last();
        }
    }
}

/// Tries again to let go of keys whose release did not get through. `true` when none is left.
pub fn free_stuck(send: SendKey<'_>, stuck: &Mutex<Vec<u16>>) -> bool {
    let mut stuck = stuck.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    stuck.retain(|code| !send(*code, false));
    stuck.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[test]
    fn stopping_or_panicking_halfway_lets_go_in_reverse() {
        let log = RefCell::new(Vec::new());
        let send = |code: u16, down: bool| {
            log.borrow_mut().push((code, down));
            true
        };
        let stuck = Mutex::new(Vec::new());
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut held = HeldKeys::new(&send, &stuck);
            held.press(0x11);
            held.press(0x10);
            panic!("halfway");
        }));
        assert!(result.is_err());
        assert_eq!(*log.borrow(), [(0x11, true), (0x10, true), (0x10, false), (0x11, false)]);
        assert!(stuck.lock().expect("lock").is_empty());
    }

    #[test]
    fn a_release_that_did_not_get_through_is_tried_again() {
        let open = Cell::new(true);
        let send = |_: u16, _: bool| open.get();
        let stuck = Mutex::new(Vec::new());
        {
            let mut held = HeldKeys::new(&send, &stuck);
            assert!(held.press(0x11));
            open.set(false);
            // Never went down, so there is nothing to let go of.
            assert!(!held.press(0x53));
        }
        assert_eq!(*stuck.lock().expect("lock"), [0x11]);
        assert!(!free_stuck(&send, &stuck));
        open.set(true);
        assert!(free_stuck(&send, &stuck));
    }
}
