//! Who may act right now.
//!
//! @primitive ControlLease
//! @invariants
//! - The engine numbers every stretch of control with a rising number. Stopping, the user stepping in, a timeout and
//!   the end of a turn each end a number for good, so a request that arrives late is refused instead of run.
//! - Stopping a number that hasn't started yet counts too.
//! - Control ends by itself when the engine stops asking for it (it crashed or hangs).
//!
//! @consumers `computer/native.rs`

/// The engine renews every 5 seconds.
pub const RENEW_WITHIN_MS: u64 = 15_000;
/// After the stop keys, so nothing starts before the engine has stopped the agents.
pub const REFUSE_AFTER_STOP_MS: u64 = 2_000;

#[derive(Debug, Default)]
pub struct Lease {
    held: Option<u64>,
    /// This number and everything before it is over.
    ended: u64,
    renewed_at: u64,
    refuse_until: u64,
}

impl Lease {
    pub const fn new() -> Self {
        Self { held: None, ended: 0, renewed_at: 0, refuse_until: 0 }
    }

    pub fn start(&mut self, number: u64, now: u64) -> Result<(), &'static str> {
        if number <= self.ended || now < self.refuse_until {
            return Err("stopped");
        }
        if self.held.is_some_and(|held| held > number) {
            return Err("stopped");
        }
        // The one before is over: its late requests must not run under the new one.
        self.ended = number - 1;
        self.held = Some(number);
        self.renewed_at = now;
        Ok(())
    }

    /// Whether a request with this number may go on.
    pub fn check(&self, number: u64, now: u64) -> Result<(), &'static str> {
        if number <= self.ended {
            return Err("stopped");
        }
        if self.held != Some(number) || self.is_lost(now) {
            return Err("no_control");
        }
        Ok(())
    }

    pub fn renew(&mut self, number: u64, now: u64) {
        if self.held == Some(number) && !self.is_lost(now) {
            self.renewed_at = now;
        }
    }

    pub fn stop(&mut self, number: u64) {
        self.ended = self.ended.max(number);
    }

    /// The stop keys: whatever runs is over, and nothing new starts for a moment.
    /// Gives the number that ended, 0 for none.
    pub fn stop_everything(&mut self, now: u64) -> u64 {
        let ended = self.held.unwrap_or(0);
        self.stop(ended);
        self.refuse_until = now + REFUSE_AFTER_STOP_MS;
        ended
    }

    /// Ends control when it is still this number's, or an earlier one's. `false`: somebody newer has it.
    pub fn release(&mut self, number: u64) -> bool {
        self.stop(number);
        if self.held.is_some_and(|held| held > number) {
            return false;
        }
        self.held.take().is_some()
    }

    /// The engine has not renewed in time. Gives the number to release.
    pub fn lost(&self, now: u64) -> Option<u64> {
        self.held.filter(|_| self.is_lost(now))
    }

    fn is_lost(&self, now: u64) -> bool {
        now.saturating_sub(self.renewed_at) > RENEW_WITHIN_MS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stop_that_overtakes_its_action_still_counts() {
        let mut lease = Lease::new();
        lease.start(5, 0).expect("first");
        lease.stop(5);
        assert_eq!(lease.check(5, 1), Err("stopped"));
        // Even for a number that never started.
        lease.stop(7);
        assert_eq!(lease.start(7, 1), Err("stopped"));
        assert_eq!(lease.start(8, 1), Ok(()));
        assert_eq!(lease.check(8, 1), Ok(()));
    }

    #[test]
    fn a_new_number_ends_the_one_before() {
        let mut lease = Lease::new();
        lease.start(1, 0).expect("first");
        lease.start(2, 0).expect("second");
        assert_eq!(lease.check(1, 0), Err("stopped"));
        assert_eq!(lease.start(1, 0), Err("stopped"));
        assert_eq!(lease.check(3, 0), Err("no_control"));
    }

    #[test]
    fn a_late_goodbye_leaves_the_next_chat_in_control() {
        let mut lease = Lease::new();
        lease.start(1, 0).expect("first chat");
        lease.start(2, 0).expect("next chat");
        assert!(!lease.release(1));
        assert_eq!(lease.check(2, 0), Ok(()));
        assert!(lease.release(2));
        assert!(!lease.release(2));
    }

    #[test]
    fn control_ends_when_the_engine_goes_quiet() {
        let mut lease = Lease::new();
        lease.start(1, 100).expect("start");
        lease.renew(1, 10_000);
        assert_eq!(lease.lost(10_000 + RENEW_WITHIN_MS), None);
        assert_eq!(lease.lost(10_001 + RENEW_WITHIN_MS), Some(1));
        assert_eq!(lease.check(1, 10_001 + RENEW_WITHIN_MS), Err("no_control"));
        // Too late to renew.
        lease.renew(1, 10_001 + RENEW_WITHIN_MS);
        assert_eq!(lease.lost(10_001 + RENEW_WITHIN_MS), Some(1));
    }

    #[test]
    fn the_stop_keys_hold_off_new_control_for_a_moment() {
        let mut lease = Lease::new();
        lease.start(1, 0).expect("start");
        assert_eq!(lease.stop_everything(1_000), 1);
        assert_eq!(lease.check(1, 1_000), Err("stopped"));
        assert_eq!(lease.start(2, 1_000 + REFUSE_AFTER_STOP_MS - 1), Err("stopped"));
        assert_eq!(lease.start(2, 1_000 + REFUSE_AFTER_STOP_MS), Ok(()));
    }
}
