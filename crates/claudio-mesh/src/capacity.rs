//! What a device can take on (plan §7.5, "Resources"): its core reports a reading, the daemon
//! sends it to the person's other devices with the presence heartbeat, and `presence.list` shows
//! each device's latest. Only admitted sessions carry it, so only the person's own devices see it.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::keys::now_ms;

/// One reading of a device, as its core took it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Capacity {
    pub cpus: u32,
    /// The one-minute load average
    pub load1: f64,
    pub mem_total_bytes: u64,
    pub mem_available_bytes: u64,
    /// How many runs the core lets run at once, and how many run now
    pub run_slots: u32,
    pub runs_active: u32,
    /// When the reporting device took it, on its own clock
    pub at_ms: u64,
}

/// `capacity.report`'s params: a reading without its time, which the daemon stamps.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportParams {
    pub cpus: u32,
    pub load1: f64,
    pub mem_total_bytes: u64,
    pub mem_available_bytes: u64,
    pub run_slots: u32,
    pub runs_active: u32,
}

impl ReportParams {
    pub fn into_capacity(self) -> Result<Capacity, String> {
        if self.cpus == 0 || self.cpus > 65_536 {
            return Err("cpus: between 1 and 65536".into());
        }
        if !self.load1.is_finite() || self.load1 < 0.0 || self.load1 > 1e6 {
            return Err("load1: a load average".into());
        }
        if self.mem_available_bytes > self.mem_total_bytes {
            return Err("memAvailableBytes: at most memTotalBytes".into());
        }
        if self.run_slots > 1_000_000 || self.runs_active > 1_000_000 {
            return Err("runSlots, runsActive: at most 1000000".into());
        }
        Ok(Capacity {
            cpus: self.cpus,
            load1: self.load1,
            mem_total_bytes: self.mem_total_bytes,
            mem_available_bytes: self.mem_available_bytes,
            run_slots: self.run_slots,
            runs_active: self.runs_active,
            at_ms: now_ms(),
        })
    }
}

impl Capacity {
    /// A reading from another device is believed only as far as its shape goes: it is shown, never acted on blindly.
    pub fn plausible(&self) -> bool {
        self.cpus > 0
            && self.load1.is_finite()
            && self.load1 >= 0.0
            && self.mem_available_bytes <= self.mem_total_bytes
    }

    pub fn to_json(&self) -> Value {
        json!({
            "cpus": self.cpus,
            "load1": self.load1,
            "memTotalBytes": self.mem_total_bytes,
            "memAvailableBytes": self.mem_available_bytes,
            "runSlots": self.run_slots,
            "runsActive": self.runs_active,
            "runSlotsFree": self.run_slots.saturating_sub(self.runs_active),
            "atMs": self.at_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> ReportParams {
        ReportParams {
            cpus: 8,
            load1: 0.5,
            mem_total_bytes: 16 << 30,
            mem_available_bytes: 8 << 30,
            run_slots: 4,
            runs_active: 1,
        }
    }

    #[test]
    fn a_reading_is_checked_stamped_and_shows_its_free_slots() {
        let c = params().into_capacity().unwrap();
        assert!(c.at_ms > 0 && c.plausible());
        let v = c.to_json();
        assert_eq!(v["runSlotsFree"], json!(3));
        assert_eq!(v["memAvailableBytes"], json!(8u64 << 30));
        let wire = postcard::to_allocvec(&c).unwrap();
        assert_eq!(postcard::from_bytes::<Capacity>(&wire).unwrap(), c);

        assert!(ReportParams { cpus: 0, ..params() }.into_capacity().is_err());
        assert!(ReportParams { load1: f64::NAN, ..params() }.into_capacity().is_err());
        assert!(ReportParams { mem_available_bytes: 32 << 30, ..params() }.into_capacity().is_err());
        let busy = ReportParams { runs_active: 9, ..params() }.into_capacity().unwrap();
        assert_eq!(busy.to_json()["runSlotsFree"], json!(0));
    }
}
