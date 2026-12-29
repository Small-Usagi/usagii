//! Work on other programs' windows, which can take forever when such a program hangs.
//!
//! @primitive PatientWorker
//! @invariants
//! - Everything runs on one thread that owns its state, so nothing of it is ever used from two threads.
//! - The caller waits only for a set time. A thread that is stuck is left behind and a new one starts with fresh state.
//! - Only a few threads may be left behind at once; then new work is refused until one comes back.
//!
//! @consumers `platform/windows.rs`

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

const MAX_LEFT_BEHIND: usize = 4;

type Job<S> = Box<dyn FnOnce(&mut S) + Send>;

/// A thread's queue, and whether the thread was left behind.
struct Running<S>(mpsc::Sender<Job<S>>, Arc<AtomicBool>);

pub struct PatientWorker<S: 'static> {
    fresh: fn() -> S,
    queue: Mutex<Option<Running<S>>>,
    left_behind: Arc<AtomicUsize>,
}

impl<S> PatientWorker<S> {
    pub fn new(fresh: fn() -> S) -> Self {
        Self { fresh, queue: Mutex::new(None), left_behind: Arc::default() }
    }

    /// Runs `job` and waits at most `limit` for it. The error is `uia_timeout` when it took longer.
    pub fn run<T: Send + 'static>(
        &self,
        limit: Duration,
        job: impl FnOnce(&mut S) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let (answer, answered) = mpsc::channel();
        let token = self.send(Box::new(move |state| {
            let _ = answer.send(job(state));
        }))?;
        match answered.recv_timeout(limit) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.leave_behind(&token);
                Err("uia_timeout".to_string())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err("uia_failed".to_string()),
        }
    }

    /// Runs `job` when the thread gets to it. Does nothing without a thread: there is no state then.
    pub fn later(&self, job: impl FnOnce(&mut S) + Send + 'static) {
        if let Some(running) = self.queue().as_ref() {
            let _ = running.0.send(Box::new(job));
        }
    }

    fn queue(&self) -> std::sync::MutexGuard<'_, Option<Running<S>>> {
        self.queue.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn send(&self, job: Job<S>) -> Result<Arc<AtomicBool>, String> {
        let mut queue = self.queue();
        let job = match queue.as_ref() {
            Some(running) => match running.0.send(job) {
                Ok(()) => return Ok(running.1.clone()),
                Err(mpsc::SendError(job)) => job,
            },
            None => job,
        };
        if self.left_behind.load(SeqCst) >= MAX_LEFT_BEHIND {
            return Err("uia_timeout".to_string());
        }
        let (sender, jobs) = mpsc::channel::<Job<S>>();
        let abandoned = Arc::new(AtomicBool::new(false));
        let (fresh, left_behind, was_abandoned) = (self.fresh, self.left_behind.clone(), abandoned.clone());
        std::thread::spawn(move || {
            let mut state = fresh();
            // Ends when the queue is dropped.
            for job in jobs {
                let run = std::panic::AssertUnwindSafe(|| job(&mut state));
                if std::panic::catch_unwind(run).is_err() {
                    state = fresh();
                }
            }
            drop(state);
            if was_abandoned.load(SeqCst) {
                left_behind.fetch_sub(1, SeqCst);
            }
        });
        let _ = sender.send(job);
        let token = abandoned.clone();
        *queue = Some(Running(sender, abandoned));
        Ok(token)
    }

    fn leave_behind(&self, token: &Arc<AtomicBool>) {
        // Only leave behind the thread this caller actually waited on; a newer healthy thread must stay.
        let mut queue = self.queue();
        if !queue.as_ref().is_some_and(|running| Arc::ptr_eq(&running.1, token)) {
            return;
        }
        if let Some(Running(sender, abandoned)) = queue.take() {
            self.left_behind.fetch_add(1, SeqCst);
            abandoned.store(true, SeqCst);
            drop(sender);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORT: Duration = Duration::from_millis(30);
    const LONG: Duration = Duration::from_secs(5);

    #[test]
    fn state_stays_on_one_thread_between_jobs() {
        let worker = PatientWorker::new(Vec::<u32>::new);
        for number in 1..=3 {
            let count = worker.run(LONG, move |state| {
                state.push(number);
                Ok(state.len())
            });
            assert_eq!(count, Ok(number as usize));
        }
    }

    #[test]
    fn a_program_that_hangs_holds_up_nobody_else() {
        let worker = PatientWorker::new(|| 0u32);
        let (finish, wait) = mpsc::channel::<()>();
        let stuck = worker.run(SHORT, move |state| {
            *state = 9;
            let _ = wait.recv();
            Ok(())
        });
        assert_eq!(stuck, Err("uia_timeout".to_string()));
        // A new thread, with fresh state.
        assert_eq!(worker.run(LONG, |state| Ok(*state)), Ok(0));
        assert_eq!(worker.left_behind.load(SeqCst), 1);
        finish.send(()).expect("finish");
        for _ in 0..200 {
            if worker.left_behind.load(SeqCst) == 0 {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("the thread never came back");
    }

    #[test]
    fn only_a_few_threads_may_hang() {
        let worker = PatientWorker::new(|| ());
        let mut keep = Vec::new();
        for _ in 0..MAX_LEFT_BEHIND {
            let (finish, wait) = mpsc::channel::<()>();
            keep.push(finish);
            let _ = worker.run(SHORT, move |()| {
                let _ = wait.recv();
                Ok(())
            });
        }
        assert_eq!(worker.run(LONG, |()| Ok(1)), Err("uia_timeout".to_string()));
    }

    #[test]
    fn a_panic_costs_one_job() {
        let worker = PatientWorker::new(|| ());
        let failed: Result<(), String> = worker.run(LONG, |()| panic!("in another program's window"));
        assert_eq!(failed, Err("uia_failed".to_string()));
        assert_eq!(worker.run(LONG, |()| Ok(1)), Ok(1));
    }

    #[test]
    fn a_late_timeout_does_not_leave_behind_a_newer_thread() {
        let worker = Arc::new(PatientWorker::new(|| 0u32));
        let (started, is_started) = mpsc::channel::<()>();
        let (finish, wait) = mpsc::channel::<()>();
        let first_worker = worker.clone();
        let first = std::thread::spawn(move || {
            first_worker.run(Duration::from_millis(120), move |state| {
                *state = 1;
                let _ = started.send(());
                let _ = wait.recv();
                Ok(())
            })
        });
        is_started.recv().expect("started");
        // Second caller hits a shorter timeout on the same stuck thread and abandons it.
        assert_eq!(worker.run(SHORT, |state| Ok(*state)), Err("uia_timeout".to_string()));
        // Third caller spawns a fresh healthy thread and stores state = 42.
        assert_eq!(
            worker.run(LONG, |state| {
                *state = 42;
                Ok(*state)
            }),
            Ok(42)
        );
        // Wait for the first caller's longer timeout to fire; it must not abandon the new thread.
        assert_eq!(first.join().expect("join"), Err("uia_timeout".to_string()));
        assert_eq!(worker.left_behind.load(SeqCst), 1);
        assert_eq!(worker.run(LONG, |state| Ok(*state)), Ok(42));
        let _ = finish.send(());
    }
}
