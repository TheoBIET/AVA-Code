//! The blocking wait of `ask_user` and `ask_answer`: a call sleeps on a condition variable that every change to the asks
//! wakes, and looks at its client once a tick, so it stops when the user answers, the time runs out or the client left.

use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

/// Wakes the calls that wait for an answer. Managed by the app; every store write to the asks calls [`AskWaits::notify`].
#[derive(Default)]
pub struct AskWaits {
    generation: Mutex<u64>,
    changed: Condvar,
}

/// Why a wait ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitEnd {
    /// `done` said so: the ask was settled.
    Done,
    /// The time ran out.
    Timeout,
    /// The client left (its socket closed).
    Gone,
}

impl AskWaits {
    /// Something changed in the asks: every waiting call looks again.
    pub fn notify(&self) {
        let mut generation = self.generation.lock().unwrap_or_else(|e| e.into_inner());
        *generation = generation.wrapping_add(1);
        self.changed.notify_all();
    }

    /// Waits until `done` is true (checked first, then after each change), `limit` passes, or `gone` is true (checked
    /// every `tick`).
    pub fn wait_for(
        &self,
        limit: Duration,
        tick: Duration,
        done: &mut dyn FnMut() -> bool,
        gone: &dyn Fn() -> bool,
    ) -> WaitEnd {
        let deadline = Instant::now() + limit;
        // Read before `done`, so a change between the two wakes the wait at once.
        let mut seen = *self.generation.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if done() {
                return WaitEnd::Done;
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return WaitEnd::Timeout;
            }
            if gone() {
                return WaitEnd::Gone;
            }
            let generation = self.generation.lock().unwrap_or_else(|e| e.into_inner());
            let (generation, _) = self
                .changed
                .wait_timeout_while(generation, tick.min(left), |g| *g == seen)
                .unwrap_or_else(|e| e.into_inner());
            seen = *generation;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    const TICK: Duration = Duration::from_millis(10);

    #[test]
    fn done_ends_the_wait_before_anything_else() {
        let waits = AskWaits::default();
        let started = Instant::now();
        let end = waits.wait_for(Duration::ZERO, TICK, &mut || true, &|| true);
        assert_eq!(end, WaitEnd::Done);
        assert!(started.elapsed() < Duration::from_millis(50));
    }

    #[test]
    fn a_zero_limit_is_a_poll() {
        let waits = AskWaits::default();
        let started = Instant::now();
        assert_eq!(
            waits.wait_for(Duration::ZERO, TICK, &mut || false, &|| false),
            WaitEnd::Timeout
        );
        assert!(started.elapsed() < Duration::from_millis(50));
    }

    #[test]
    fn the_wait_times_out_after_its_limit() {
        let waits = AskWaits::default();
        let started = Instant::now();
        let end = waits.wait_for(Duration::from_millis(60), TICK, &mut || false, &|| false);
        assert_eq!(end, WaitEnd::Timeout);
        let took = started.elapsed();
        assert!(
            took >= Duration::from_millis(60) && took < Duration::from_secs(1),
            "{took:?}"
        );
    }

    #[test]
    fn a_notify_wakes_the_wait_before_its_tick() {
        let waits = AskWaits::default();
        let settled = AtomicBool::new(false);
        let started = Instant::now();
        let end = std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(50));
                settled.store(true, Ordering::SeqCst);
                waits.notify();
            });
            // A tick far longer than the test: only the notify can end it early.
            waits.wait_for(
                Duration::from_secs(10),
                Duration::from_secs(5),
                &mut || settled.load(Ordering::SeqCst),
                &|| false,
            )
        });
        assert_eq!(end, WaitEnd::Done);
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
    }

    #[test]
    fn a_client_that_left_ends_the_wait_within_a_tick() {
        let waits = AskWaits::default();
        let left = AtomicBool::new(false);
        let started = Instant::now();
        let end = std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(30));
                left.store(true, Ordering::SeqCst);
            });
            waits.wait_for(Duration::from_secs(10), TICK, &mut || false, &|| {
                left.load(Ordering::SeqCst)
            })
        });
        assert_eq!(end, WaitEnd::Gone);
        assert!(started.elapsed() < Duration::from_secs(1), "{:?}", started.elapsed());
    }
}
