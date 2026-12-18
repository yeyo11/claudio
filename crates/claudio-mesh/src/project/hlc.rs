//! A hybrid logical clock: wall-clock milliseconds and a counter, never going backwards and always
//! after every clock this device has seen. Last-writer-wins compares `(at_ms, c)`, then the device id.

use serde::{Deserialize, Serialize};

/// A peer's clock further ahead than this is not taken on: one device with a wrong clock must not
/// drag every other device's clock into the future. Its ops are still accepted.
pub const MAX_DRIFT_MS: u64 = 60_000;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Hlc {
    pub at_ms: u64,
    pub c: u32,
}

impl Hlc {
    pub fn new(at_ms: u64, c: u32) -> Self {
        Hlc { at_ms, c }
    }

    /// The clock of a new local event.
    pub fn tick(&mut self, now_ms: u64) -> Hlc {
        *self = if now_ms > self.at_ms {
            Hlc { at_ms: now_ms, c: 0 }
        } else {
            Hlc { at_ms: self.at_ms, c: self.c.saturating_add(1) }
        };
        *self
    }

    /// Takes in a clock seen on a peer's op, so the next local event sorts after it.
    pub fn observe(&mut self, seen: Hlc, now_ms: u64) {
        if seen.at_ms > now_ms.saturating_add(MAX_DRIFT_MS) {
            return;
        }
        if seen > *self {
            *self = seen;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticks_never_go_backwards_and_sort_after_what_was_seen() {
        let mut h = Hlc::default();
        let a = h.tick(100);
        assert_eq!(a, Hlc::new(100, 0));
        // The wall clock stepped back: the counter grows instead
        let b = h.tick(90);
        assert!(b > a);
        assert_eq!(b, Hlc::new(100, 1));
        h.observe(Hlc::new(150, 7), 120);
        let c = h.tick(120);
        assert!(c > Hlc::new(150, 7));
        // A clock far ahead is not taken on
        h.observe(Hlc::new(120 + MAX_DRIFT_MS + 1_000, 0), 120);
        assert_eq!(h.tick(121), Hlc::new(150, 9));
    }
}
