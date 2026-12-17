//! Enrolment helpers: the code both screens show, the QR payload and the approving side's limits.

use std::collections::VecDeque;
use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use iroh::PublicKey;

use crate::keys::{pk_from_hex, pk_hex};

/// The six digits both screens show while a new device waits: BLAKE3 of the two endpoint ids the
/// QUIC handshake proved, in order, so a third party in the middle cannot show the same code.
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

/// The approving device's guard: requests per minute, overall and per source address. A request
/// costs a QUIC handshake and a pending entry on a screen, and a person reads every one of them.
#[derive(Debug, Clone, Copy)]
pub struct EnrolLimits {
    pub max_pending: usize,
    pub per_minute: usize,
    pub per_ip_per_minute: usize,
    /// How long a request waits for the person before it is dropped
    pub ttl: Duration,
}

impl Default for EnrolLimits {
    fn default() -> Self {
        EnrolLimits { max_pending: 4, per_minute: 10, per_ip_per_minute: 3, ttl: Duration::from_secs(600) }
    }
}

#[derive(Debug, Default)]
pub struct RateLimiter {
    recent: VecDeque<(Instant, Option<IpAddr>)>,
}

impl RateLimiter {
    pub fn admit(
        &mut self,
        limits: &EnrolLimits,
        now: Instant,
        ip: Option<IpAddr>,
    ) -> Result<(), &'static str> {
        let window = Duration::from_secs(60);
        while self.recent.front().is_some_and(|(t, _)| now.duration_since(*t) >= window) {
            self.recent.pop_front();
        }
        if self.recent.len() >= limits.per_minute {
            return Err("too many enrolment requests");
        }
        if ip.is_some() && self.recent.iter().filter(|(_, i)| *i == ip).count() >= limits.per_ip_per_minute {
            return Err("too many enrolment requests from this address");
        }
        self.recent.push_back((now, ip));
        Ok(())
    }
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

    #[test]
    fn the_limiter_caps_overall_and_per_address() {
        let limits = EnrolLimits { per_minute: 4, per_ip_per_minute: 2, ..Default::default() };
        let mut l = RateLimiter::default();
        let t = Instant::now();
        let ip1: Option<IpAddr> = Some("10.0.0.1".parse().unwrap());
        let ip2: Option<IpAddr> = Some("10.0.0.2".parse().unwrap());
        assert!(l.admit(&limits, t, ip1).is_ok());
        assert!(l.admit(&limits, t, ip1).is_ok());
        assert!(l.admit(&limits, t, ip1).unwrap_err().contains("this address"));
        assert!(l.admit(&limits, t, ip2).is_ok());
        assert!(l.admit(&limits, t, ip2).is_ok());
        assert!(l.admit(&limits, t, Some("10.0.0.3".parse().unwrap())).unwrap_err().contains("too many"));
        // A minute later the window is empty again
        assert!(l.admit(&limits, t + Duration::from_secs(61), ip1).is_ok());
    }
}
