//! Enrolment helpers: the code the new device shows, the QR payload and the approving side's limits.

use std::collections::VecDeque;
use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use iroh::PublicKey;

use crate::keys::{pk_from_hex, pk_hex};

/// The six digits a new device shows while it waits: BLAKE3 of the two endpoint ids the QUIC
/// handshake proved, in order, so a third party in the middle cannot show the same code. Both sides
/// compute it; only the new device shows it, and the person types it on the approving device, which
/// compares it with its own. Six digits are a short authentication string, not a secret to guess at:
/// the approving side never displays it, so an attacker's request cannot borrow it.
pub fn enrol_code(acceptor: &PublicKey, dialler: &PublicKey) -> String {
    let mut h = blake3::Hasher::new();
    h.update(b"claudio-mesh/enrol-code\0");
    h.update(acceptor.as_bytes());
    h.update(dialler.as_bytes());
    let b = h.finalize();
    let first: [u8; 8] = b.as_bytes()[..8].try_into().expect("a BLAKE3 hash has 32 bytes");
    format!("{:06}", u64::from_le_bytes(first) % 1_000_000)
}

/// What a QR code carries: a device id and where it listens.
///
/// `claudio-mesh:v1:<id hex>[;a=<ip:port>]*[;r=<relay url>]`, short enough for a version 6 QR code
/// with two addresses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QrPayload {
    pub id: String,
    pub addrs: Vec<SocketAddr>,
    pub relay: Option<String>,
}

const QR_PREFIX: &str = "claudio-mesh:v1:";

impl QrPayload {
    pub fn encode(&self) -> String {
        let mut s = format!("{QR_PREFIX}{}", self.id);
        for a in &self.addrs {
            s.push_str(&format!(";a={a}"));
        }
        if let Some(r) = &self.relay {
            s.push_str(&format!(";r={r}"));
        }
        s
    }

    pub fn parse(s: &str) -> Result<Self> {
        let rest = s.trim().strip_prefix(QR_PREFIX).ok_or_else(|| anyhow!("not a claudio-mesh code"))?;
        let mut parts = rest.split(';');
        let id = parts.next().unwrap_or_default().to_ascii_lowercase();
        pk_from_hex(&id)?;
        let mut out = QrPayload { id, addrs: Vec::new(), relay: None };
        for p in parts {
            match p.split_once('=') {
                Some(("a", v)) => out.addrs.push(v.parse().map_err(|_| anyhow!("bad address {v}"))?),
                Some(("r", v)) if v.starts_with("https://") || v.starts_with("http://") => {
                    out.relay = Some(v.to_string())
                }
                _ => bail!("unknown part {p:?}"),
            }
        }
        if out.addrs.is_empty() && out.relay.is_none() {
            bail!("the code carries no address");
        }
        Ok(out)
    }

    pub fn public_key(&self) -> Result<PublicKey> {
        pk_from_hex(&self.id)
    }

    pub fn for_key(id: &PublicKey, addrs: Vec<SocketAddr>, relay: Option<String>) -> Self {
        QrPayload { id: pk_hex(id), addrs, relay }
    }
}

/// The approving device's guard. Requests are taken only while the person is adding a device (the
/// enrolment window the core opens), then counted per minute: overall, per source address and per
/// endpoint id. Over a relay the address is unknown, so the endpoint id is what is left to count.
/// A request costs a QUIC handshake and a pending entry on a screen, and a person reads every one.
#[derive(Debug, Clone, Copy)]
pub struct EnrolLimits {
    pub max_pending: usize,
    pub per_minute: usize,
    pub per_ip_per_minute: usize,
    pub per_id_per_minute: usize,
    /// How long a request waits for the person before it is dropped
    pub ttl: Duration,
    /// How long `devices.enrolOpen` keeps the window open when it names no time, and the most it may
    pub window: Duration,
    pub max_window: Duration,
    /// Wrong codes typed for one request before it is refused
    pub max_wrong_codes: u32,
}

impl Default for EnrolLimits {
    fn default() -> Self {
        EnrolLimits {
            max_pending: 4,
            per_minute: 10,
            per_ip_per_minute: 3,
            per_id_per_minute: 3,
            ttl: Duration::from_secs(180),
            window: Duration::from_secs(300),
            max_window: Duration::from_secs(600),
            max_wrong_codes: 3,
        }
    }
}

/// Where a request came from: its address when it came directly, and always its endpoint id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Source {
    pub ip: Option<IpAddr>,
    pub id: [u8; 32],
}

#[derive(Debug, Default)]
pub struct RateLimiter {
    recent: VecDeque<(Instant, Source)>,
}

impl RateLimiter {
    pub fn admit(&mut self, limits: &EnrolLimits, now: Instant, from: Source) -> Result<(), &'static str> {
        let window = Duration::from_secs(60);
        while self.recent.front().is_some_and(|(t, _)| now.duration_since(*t) >= window) {
            self.recent.pop_front();
        }
        if self.recent.len() >= limits.per_minute {
            return Err("too many enrolment requests");
        }
        if from.ip.is_some()
            && self.recent.iter().filter(|(_, s)| s.ip == from.ip).count() >= limits.per_ip_per_minute
        {
            return Err("too many enrolment requests from this address");
        }
        if self.recent.iter().filter(|(_, s)| s.id == from.id).count() >= limits.per_id_per_minute {
            return Err("too many enrolment requests from this device");
        }
        self.recent.push_back((now, from));
        Ok(())
    }
}

/// The code the person typed against the one the request has, in constant time.
pub fn code_matches(typed: &str, expected: &str) -> bool {
    use subtle::ConstantTimeEq;
    let (typed, expected) = (typed.trim().as_bytes(), expected.as_bytes());
    // The length is no secret: every code has six digits
    typed.len() == expected.len() && bool::from(typed.ct_eq(expected))
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::SecretKey;

    #[test]
    fn the_code_is_six_digits_bound_to_both_ids_in_order() {
        let a = SecretKey::generate().public();
        let b = SecretKey::generate().public();
        let c = SecretKey::generate().public();
        assert_eq!(enrol_code(&a, &b), enrol_code(&a, &b));
        assert_eq!(enrol_code(&a, &b).len(), 6);
        assert!(enrol_code(&a, &b).chars().all(|ch| ch.is_ascii_digit()));
        assert_ne!(enrol_code(&a, &b), enrol_code(&a, &c));
        assert_ne!(enrol_code(&a, &b), enrol_code(&b, &a));
    }

    #[test]
    fn the_qr_payload_round_trips_and_refuses_junk() {
        let id = SecretKey::generate().public();
        let qr = QrPayload::for_key(
            &id,
            vec!["192.168.0.30:47300".parse().unwrap(), "[fe80::1]:47300".parse().unwrap()],
            Some("https://euw1-1.relay.n0.iroh-canary.iroh.link./".into()),
        );
        let s = qr.encode();
        assert!(s.starts_with("claudio-mesh:v1:"));
        assert_eq!(QrPayload::parse(&s).unwrap(), qr);
        assert!(QrPayload::parse("claudio-mesh:v1:zz;a=1.2.3.4:5").is_err());
        assert!(QrPayload::parse(&format!("claudio-mesh:v1:{}", pk_hex(&id))).is_err());
        assert!(QrPayload::parse(&format!("claudio-mesh:v1:{};x=1", pk_hex(&id))).is_err());
        assert!(QrPayload::parse(&format!("claudio-mesh:v1:{};r=file:///etc", pk_hex(&id))).is_err());
        assert!(QrPayload::parse("https://example.com").is_err());
    }

    fn from(ip: Option<&str>, id: u8) -> Source {
        Source { ip: ip.map(|i| i.parse().unwrap()), id: [id; 32] }
    }

    #[test]
    fn the_limiter_caps_overall_and_per_address() {
        let limits = EnrolLimits { per_minute: 4, per_ip_per_minute: 2, ..Default::default() };
        let mut l = RateLimiter::default();
        let t = Instant::now();
        assert!(l.admit(&limits, t, from(Some("10.0.0.1"), 1)).is_ok());
        assert!(l.admit(&limits, t, from(Some("10.0.0.1"), 2)).is_ok());
        assert!(l.admit(&limits, t, from(Some("10.0.0.1"), 3)).unwrap_err().contains("this address"));
        assert!(l.admit(&limits, t, from(Some("10.0.0.2"), 4)).is_ok());
        assert!(l.admit(&limits, t, from(Some("10.0.0.2"), 5)).is_ok());
        assert!(l.admit(&limits, t, from(Some("10.0.0.3"), 6)).unwrap_err().contains("too many"));
        // A minute later the window is empty again
        assert!(l.admit(&limits, t + Duration::from_secs(61), from(Some("10.0.0.1"), 1)).is_ok());
    }

    /// Security review, finding 4: over a relay there is no address; the endpoint id still counts,
    /// and a request waits less than it did (10 minutes).
    #[test]
    fn the_limiter_caps_each_endpoint_id_with_no_address() {
        let limits = EnrolLimits { per_minute: 10, per_id_per_minute: 2, ..Default::default() };
        let mut l = RateLimiter::default();
        let t = Instant::now();
        assert!(l.admit(&limits, t, from(None, 7)).is_ok());
        assert!(l.admit(&limits, t, from(None, 7)).is_ok());
        assert!(l.admit(&limits, t, from(None, 7)).unwrap_err().contains("this device"));
        assert!(l.admit(&limits, t, from(None, 8)).is_ok());
        assert!(EnrolLimits::default().ttl <= Duration::from_secs(180));
    }

    /// Security review, finding 5: the code is compared in constant time, whole.
    #[test]
    fn a_typed_code_matches_only_the_exact_six_digits() {
        assert!(code_matches("123456", "123456"));
        assert!(code_matches(" 123456 ", "123456"));
        assert!(!code_matches("123457", "123456"));
        assert!(!code_matches("12345", "123456"));
        assert!(!code_matches("1234567", "123456"));
        assert!(!code_matches("", "123456"));
    }
}
