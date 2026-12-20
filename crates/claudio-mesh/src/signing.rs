//! What the person key signs waits for the person (`docs/decisions/mesh-person-key-sealed.md`).
//!
//! A method that would sign with the person key (enrolling, revoking or renaming a device,
//! exporting the recovery file, a shared project's owner entries) checks its request, then queues it
//! here as **pending**, with what would be signed in words and as data, and waits. Only a
//! confirmation opens the person key: `signing.confirm` with a proof made with the **capability**,
//! the secret the core handed the daemon on its stdin at start, on a connection whose peer is the
//! core's own process. Nothing else confirms: not a request forwarded from another device (it
//! reaches the core, never this socket), not iroh (no frame confirms anything), not a chat or any
//! other process that reaches the socket (it has neither the secret nor the core's pid).
//!
//! A pending request expires: it is refused when nobody confirmed it in time.

use std::collections::BTreeMap;
use std::time::Instant;

use hmac::{Hmac, KeyInit, Mac};
use iroh::SecretKey;
use serde_json::{Value, json};
use sha2::Sha256;
use tokio::sync::oneshot;
use zeroize::Zeroizing;

use crate::daemon::RpcError;

/// Pending requests at once; past this, a new one is refused (`too-many-pending`)
pub const MAX_PENDING: usize = 8;

/// The secret the core hands the daemon at start, and the process it must come from.
pub struct Capability {
    secret: Zeroizing<[u8; 32]>,
    /// The core's pid (the daemon's parent): a confirmation from any other process is refused,
    /// whatever proof it carries. `None` only in tests that run the daemon in-process.
    pid: Option<u32>,
}

/// Never prints the secret.
impl std::fmt::Debug for Capability {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.debug_struct("Capability").field("pid", &self.pid).finish()
    }
}

impl Capability {
    pub fn new(secret: [u8; 32], pid: Option<u32>) -> Self {
        Capability { secret: Zeroizing::new(secret), pid }
    }

    /// The first line of the daemon's stdin: 64 hex characters.
    pub fn parse_secret(line: &str) -> anyhow::Result<[u8; 32]> {
        let bytes = Zeroizing::new(hex::decode(line.trim()).map_err(|_| anyhow::anyhow!("not hex"))?);
        bytes.as_slice().try_into().map_err(|_| anyhow::anyhow!("not 32 bytes"))
    }

    /// Whether a connection's peer is the core's process.
    pub fn from_core(&self, peer_pid: Option<u32>) -> bool {
        match self.pid {
            Some(pid) => peer_pid == Some(pid),
            None => true,
        }
    }

    /// The peer is the core and the proof is the capability's for this message.
    pub fn check(&self, peer_pid: Option<u32>, msg: &[u8], proof_hex: &str) -> Result<(), RpcError> {
        if !self.from_core(peer_pid) {
            return Err(RpcError::app("no-capability", "only the core that started this daemon confirms"));
        }
        let Ok(proof) = hex::decode(proof_hex.trim()) else {
            return Err(RpcError::app("no-capability", "the proof is not the capability's"));
        };
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.secret[..]).expect("HMAC takes any key length");
        mac.update(msg);
        mac.verify_slice(&proof)
            .map_err(|_| RpcError::app("no-capability", "the proof is not the capability's"))
    }
}

/// HMAC-SHA256 of `msg` under `secret`, hex: what the core sends as `proof`.
pub fn proof(secret: &[u8; 32], msg: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(&secret[..]).expect("HMAC takes any key length");
    mac.update(msg);
    hex::encode(mac.finalize().into_bytes())
}

/// What a confirmation proves: `claudio-mesh/confirm`, the request's id and the decision.
pub fn confirm_msg(id: &str, decision: &str) -> Vec<u8> {
    format!("claudio-mesh/confirm\0{id}\0{decision}").into_bytes()
}

/// What reading the keys proves: `claudio-mesh/read-keys` and a number the core never used before.
pub fn read_keys_msg(seq: u64) -> Vec<u8> {
    format!("claudio-mesh/read-keys\0{seq}").into_bytes()
}

/// What the confirmer sends the waiting request: the person key, opened, or a refusal.
pub enum Decision {
    Approve { key: Box<SecretKey>, done: oneshot::Sender<Result<(), RpcError>> },
    Deny,
}

pub struct Pending {
    pub kind: &'static str,
    pub summary: String,
    pub data: Value,
    pub at_ms: u64,
    pub expires_ms: u64,
    pub until: Instant,
    pub decide: Option<oneshot::Sender<Decision>>,
}

impl Pending {
    pub fn to_json(&self, id: &str) -> Value {
        json!({
            "id": id,
            "kind": self.kind,
            "summary": self.summary,
            "data": self.data,
            "atMs": self.at_ms,
            "expiresMs": self.expires_ms,
        })
    }
}

#[derive(Default)]
pub struct Signing {
    pub pending: BTreeMap<String, Pending>,
    /// The last `seq` of `identity.readKeys`: a proof is good once
    pub last_read_seq: u64,
}

impl Signing {
    pub fn list_json(&self) -> Value {
        let now = Instant::now();
        let requests: Vec<Value> = self
            .pending
            .iter()
            .filter(|(_, p)| p.decide.is_some() && p.until > now)
            .map(|(id, p)| p.to_json(id))
            .collect();
        json!({"requests": requests})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_proof_holds_only_for_its_message_secret_and_process() {
        let secret = [7u8; 32];
        let cap = Capability::new(secret, Some(42));
        let msg = confirm_msg("abc", "approve");
        let good = proof(&secret, &msg);
        cap.check(Some(42), &msg, &good).unwrap();
        // Another process, even with the right proof
        assert_eq!(cap.check(Some(43), &msg, &good).unwrap_err().reason, Some("no-capability"));
        assert_eq!(cap.check(None, &msg, &good).unwrap_err().reason, Some("no-capability"));
        // Another decision, another request, another secret, or no proof at all
        assert!(cap.check(Some(42), &confirm_msg("abc", "deny"), &good).is_err());
        assert!(cap.check(Some(42), &confirm_msg("abd", "approve"), &good).is_err());
        assert!(cap.check(Some(42), &msg, &proof(&[8u8; 32], &msg)).is_err());
        assert!(cap.check(Some(42), &msg, "").is_err());
        assert!(cap.check(Some(42), &msg, "zz").is_err());
    }

    #[test]
    fn the_secret_is_64_hex_characters_and_never_printed() {
        let line = "ab".repeat(32);
        assert_eq!(Capability::parse_secret(&format!("{line}\n")).unwrap(), [0xab; 32]);
        assert!(Capability::parse_secret("abcd").is_err());
        assert!(Capability::parse_secret("").is_err());
        let cap = Capability::new([0xab; 32], Some(1));
        assert!(!format!("{cap:?}").contains("ab, "));
        assert!(!format!("{cap:?}").contains("abab"));
    }
}
