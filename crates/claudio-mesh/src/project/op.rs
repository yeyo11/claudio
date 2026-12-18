//! One operation of a shared project's log (plan §7.2): written and signed by one device, in that
//! device's own hash chain for the project.
//!
//! - **Encoding.** Postcard behind a version byte and a domain ([`crate::keys::signed_msg`]); JSON
//!   only for the RPC. Field values travel as canonical JSON text, so the binary encoding never
//!   needs a self-describing format.
//! - **Identity.** An op's id is the BLAKE3 hash of its whole encoding, signature included; `prev`
//!   names the id of the same device's op before it. The signature covers everything but itself,
//!   `prev` included, so one valid signature at the head of a run vouches for every op it chains
//!   back to ([`verify_run`]).
//! - **What it names.** `members` is the head of the membership chain its writer knew: the op is
//!   validated against the chain at that point ([`super::projection::verdict`]). `chat` tags an op an
//!   agent made; such an op acts for its person with an agent's rights.

use anyhow::{Result, anyhow, bail};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::hlc::Hlc;
use super::rank;
use crate::keys::{DeviceCert, FORMAT_VERSION, hexb, pk_from_hex, sign, signed_msg, verify};

const OP_DOMAIN: &str = "claudio-mesh/project-op";
const OP_ID_DOMAIN: &str = "claudio-mesh/project-op-id";

/// The JSON text of one field's value: a long description fits, an attachment does not
pub const MAX_VALUE: usize = 256 * 1024;
/// A comment, a post or a message
pub const MAX_TEXT: usize = 64 * 1024;
/// Fields set by one `item.create`
pub const MAX_FIELDS: usize = 32;
/// The names and values of one `item.create`'s fields together. Without it, 32 values of
/// [`MAX_VALUE`] make an 8 MiB op: past a live frame (4 MiB), so the session that carries it breaks
/// on every catch-up, and past what the waiting room should hold of one peer's ops
pub const MAX_CREATE: usize = 512 * 1024;
/// A chat id, a branch name
pub const MAX_TAG: usize = 256;
/// People on one item
pub const MAX_ASSIGNEES: usize = 32;
/// The longest a claim lasts before it must be renewed (renewals are not log ops, plan §7.6b)
pub const MAX_CLAIM_TTL_MS: u64 = 24 * 3600 * 1000;
/// Today's work-item statuses (`WorkItemStatus` in the shared types)
pub const STATUSES: [&str; 5] = ["backlog", "todo", "in_progress", "in_review", "done"];
/// The one status only a person may set
pub const DONE: &str = "done";

/// A 32-byte id or key: hex in JSON, raw bytes in postcard.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct H(#[serde(with = "hexb")] pub String);

impl H {
    pub fn new(s: impl Into<String>) -> Self {
        H(s.into())
    }

    pub fn check(&self, what: &str) -> Result<()> {
        if self.0.len() != 64 {
            bail!("{what} is not 32 bytes");
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub enum Body {
    /// The first op of every device's log: its certificate, so any member can check the device is
    /// its person's without asking that person's device list
    Device {
        cert: DeviceCert,
    },
    /// A new item; its id is this op's id. Field values are JSON text.
    ItemCreate {
        fields: Vec<(String, String)>,
        rank: String,
    },
    ItemSet {
        item: H,
        field: String,
        value: String,
    },
    /// `after` is the item it was dropped after (`None`: the top); `rank` is what the writer worked
    /// out from it, and is what counts
    ItemMove {
        item: H,
        after: Option<H>,
        rank: String,
        status: Option<String>,
    },
    ItemComment {
        item: H,
        text: String,
    },
    Claim {
        item: H,
        branch: Option<String>,
        ttl_ms: u64,
    },
    Release {
        item: H,
    },
    Post {
        text: String,
    },
    Message {
        to: H,
        to_chat: Option<String>,
        text: String,
    },
}

impl Body {
    pub fn kind(&self) -> &'static str {
        match self {
            Body::Device { .. } => "device",
            Body::ItemCreate { .. } => "item.create",
            Body::ItemSet { .. } => "item.set",
            Body::ItemMove { .. } => "item.move",
            Body::ItemComment { .. } => "item.comment",
            Body::Claim { .. } => "claim",
            Body::Release { .. } => "release",
            Body::Post { .. } => "post",
            Body::Message { .. } => "message",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Op {
    pub v: u32,
    pub project: H,
    /// The person the device belongs to, as its certificate (the device's first op) says
    pub person: H,
    pub device: H,
    /// 1, 2, 3… in the device's log for this project
    pub seq: u64,
    pub prev: Option<H>,
    pub at: Hlc,
    /// The membership chain's head as the writer knew it
    pub members: H,
    /// Set when an agent (a chat) made it
    pub chat: Option<String>,
    pub body: Body,
    #[serde(with = "hexb")]
    pub sig: String,
}

/// A field name: a lower-case letter, then letters and digits; `rank` is moved, never set.
pub fn check_field(name: &str) -> Result<()> {
    let mut chars = name.chars();
    let ok = name.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_alphanumeric());
    if !ok {
        bail!("a field is a lower-case letter then letters and digits, at most 64");
    }
    if name == "rank" {
        bail!("an item's rank changes with item.move");
    }
    Ok(())
}

pub fn check_status(s: &str) -> Result<()> {
    if !STATUSES.contains(&s) {
        bail!("no status {s}");
    }
    Ok(())
}

/// A field's value, as JSON text: parsed, bounded, and checked for the fields the daemon knows.
pub fn check_value(field: &str, text: &str) -> Result<Value> {
    if text.len() > MAX_VALUE {
        bail!("a value of over {MAX_VALUE} bytes");
    }
    let v: Value = serde_json::from_str(text).map_err(|e| anyhow!("a value is JSON: {e}"))?;
    match field {
        "status" => check_status(v.as_str().ok_or_else(|| anyhow!("a status is a string"))?)?,
        "assignees" => {
            let list = v.as_array().ok_or_else(|| anyhow!("assignees are a list of people"))?;
            if list.len() > MAX_ASSIGNEES {
                bail!("at most {MAX_ASSIGNEES} assignees");
            }
            for p in list {
                pk_from_hex(p.as_str().ok_or_else(|| anyhow!("an assignee is a person id"))?)?;
            }
        }
        _ => {}
    }
    Ok(v)
}

fn check_text(t: &str) -> Result<()> {
    if t.is_empty() || t.len() > MAX_TEXT {
        bail!("a text has 1 to {MAX_TEXT} bytes");
    }
    Ok(())
}

fn check_tag(t: &str, what: &str) -> Result<()> {
    if t.is_empty() || t.len() > MAX_TAG || t.chars().any(char::is_control) {
        bail!("{what} has 1 to {MAX_TAG} bytes and no control characters");
    }
    Ok(())
}

impl Op {
    /// Signs a new op with the device key; `sig` is filled in here.
    #[allow(clippy::too_many_arguments)]
    pub fn signed(
        sk: &SecretKey,
        project: &str,
        person: &str,
        seq: u64,
        prev: Option<String>,
        at: Hlc,
        members: &str,
        chat: Option<String>,
        body: Body,
    ) -> Op {
        let mut op = Op {
            v: FORMAT_VERSION,
            project: H::new(project),
            person: H::new(person),
            device: H::new(crate::keys::pk_hex(&sk.public())),
            seq,
            prev: prev.map(H),
            at,
            members: H::new(members),
            chat,
            body,
            sig: String::new(),
        };
        op.sig = sign(sk, OP_DOMAIN, &op);
        op
    }

    pub fn id(&self) -> String {
        blake3::hash(&signed_msg(OP_ID_DOMAIN, self)).to_hex().to_string()
    }

    fn unsigned(&self) -> Op {
        Op { sig: String::new(), ..self.clone() }
    }

    pub fn verify_sig(&self) -> Result<()> {
        verify(&self.device.0, OP_DOMAIN, &self.unsigned(), &self.sig)
    }

    /// Shape only: what can be told without any other op or the signature.
    pub fn check_shape(&self) -> Result<()> {
        if self.v != FORMAT_VERSION {
            bail!("op of version {}", self.v);
        }
        self.project.check("project")?;
        self.person.check("person")?;
        self.members.check("members")?;
        pk_from_hex(&self.device.0)?;
        if self.sig.len() != 128 {
            bail!("a signature has 64 bytes");
        }
        if self.seq == 0 {
            bail!("seq starts at 1");
        }
        match &self.prev {
            None if self.seq != 1 => bail!("only the first op has no prev"),
            Some(_) if self.seq == 1 => bail!("the first op has no prev"),
            Some(p) => p.check("prev")?,
            None => {}
        }
        if let Some(c) = &self.chat {
            check_tag(c, "a chat id")?;
        }
        let is_device = matches!(self.body, Body::Device { .. });
        if is_device != (self.seq == 1) {
            bail!("a device's log starts with its certificate, and only there");
        }
        match &self.body {
            Body::Device { cert } => {
                if cert.device != self.device.0 || cert.person != self.person.0 {
                    bail!("the certificate is not this device's");
                }
                if self.chat.is_some() {
                    bail!("a chat does not write certificates");
                }
            }
            Body::ItemCreate { fields, rank: r } => {
                if fields.len() > MAX_FIELDS {
                    bail!("at most {MAX_FIELDS} fields");
                }
                if fields.iter().map(|(f, v)| f.len() + v.len()).sum::<usize>() > MAX_CREATE {
                    bail!("an item's fields of over {MAX_CREATE} bytes together");
                }
                let mut seen = std::collections::BTreeSet::new();
                for (f, v) in fields {
                    check_field(f)?;
                    check_value(f, v)?;
                    if !seen.insert(f) {
                        bail!("field {f} twice");
                    }
                }
                rank::check(r)?;
            }
            Body::ItemSet { item, field, value } => {
                item.check("item")?;
                check_field(field)?;
                check_value(field, value)?;
            }
            Body::ItemMove { item, after, rank: r, status } => {
                item.check("item")?;
                if let Some(a) = after {
                    a.check("after")?;
                }
                rank::check(r)?;
                if let Some(s) = status {
                    check_status(s)?;
                }
            }
            Body::ItemComment { item, text } => {
                item.check("item")?;
                check_text(text)?;
            }
            Body::Claim { item, branch, ttl_ms } => {
                item.check("item")?;
                if let Some(b) = branch {
                    check_tag(b, "a branch")?;
                }
                if *ttl_ms == 0 || *ttl_ms > MAX_CLAIM_TTL_MS {
                    bail!("a claim lasts 1 ms to 24 h");
                }
            }
            Body::Release { item } => item.check("item")?,
            Body::Post { text } => check_text(text)?,
            Body::Message { to, to_chat, text } => {
                pk_from_hex(&to.0)?;
                if let Some(c) = to_chat {
                    check_tag(c, "a chat id")?;
                }
                check_text(text)?;
            }
        }
        Ok(())
    }

    /// About the bytes the op takes in memory: what the waiting room counts against its budget.
    pub fn weight(&self) -> usize {
        let body = match &self.body {
            Body::Device { cert } => cert.device_name.len(),
            Body::ItemCreate { fields, rank } => {
                fields.iter().map(|(f, v)| f.len() + v.len() + 48).sum::<usize>() + rank.len()
            }
            Body::ItemSet { field, value, .. } => field.len() + value.len(),
            Body::ItemMove { rank, status, .. } => rank.len() + status.as_ref().map_or(0, String::len),
            Body::ItemComment { text, .. } | Body::Post { text } => text.len(),
            Body::Claim { branch, .. } => branch.as_ref().map_or(0, String::len),
            Body::Release { .. } => 0,
            Body::Message { to_chat, text, .. } => to_chat.as_ref().map_or(0, String::len) + text.len(),
        };
        // The fixed fields (ids, keys, the signature) as hex strings, and the containers around them
        1024 + self.chat.as_ref().map_or(0, String::len) + body
    }

    /// Whether the op writes the Done status, which only a person may do.
    pub fn sets_done(&self) -> bool {
        let done =
            |v: &str| serde_json::from_str::<Value>(v).ok().as_ref().and_then(Value::as_str) == Some(DONE);
        match &self.body {
            Body::ItemCreate { fields, .. } => fields.iter().any(|(f, v)| f == "status" && done(v)),
            Body::ItemSet { field, value, .. } => field == "status" && done(value),
            Body::ItemMove { status, .. } => status.as_deref() == Some(DONE),
            _ => false,
        }
    }

    /// The item the op is about; an `item.create`'s is its own id.
    pub fn item(&self, id: &str) -> Option<String> {
        match &self.body {
            Body::ItemCreate { .. } => Some(id.to_string()),
            Body::ItemSet { item, .. }
            | Body::ItemMove { item, .. }
            | Body::ItemComment { item, .. }
            | Body::Claim { item, .. }
            | Body::Release { item } => Some(item.0.clone()),
            _ => None,
        }
    }

    pub fn to_json(&self, id: &str) -> Value {
        let parse = |v: &str| serde_json::from_str::<Value>(v).unwrap_or(Value::Null);
        let mut out = json!({
            "op": id,
            "type": self.body.kind(),
            "person": self.person.0,
            "device": self.device.0,
            "seq": self.seq,
            "prev": self.prev.as_ref().map(|p| p.0.clone()),
            "atMs": self.at.at_ms,
            "c": self.at.c,
            "members": self.members.0,
            "chat": self.chat,
        });
        let body = match &self.body {
            Body::Device { cert } => json!({"cert": cert}),
            Body::ItemCreate { fields, rank } => json!({
                "item": id,
                "fields": fields.iter().map(|(f, v)| (f.clone(), parse(v))).collect::<serde_json::Map<_, _>>(),
                "rank": rank,
            }),
            Body::ItemSet { item, field, value } => {
                json!({"item": item.0, "field": field, "value": parse(value)})
            }
            Body::ItemMove { item, after, rank, status } => json!({
                "item": item.0, "after": after.as_ref().map(|a| a.0.clone()), "rank": rank, "status": status,
            }),
            Body::ItemComment { item, text } => json!({"item": item.0, "text": text}),
            Body::Claim { item, branch, ttl_ms } => {
                json!({"item": item.0, "branch": branch, "ttlMs": ttl_ms})
            }
            Body::Release { item } => json!({"item": item.0}),
            Body::Post { text } => json!({"text": text}),
            Body::Message { to, to_chat, text } => json!({"to": to.0, "toChat": to_chat, "text": text}),
        };
        if let (Some(o), Value::Object(b)) = (out.as_object_mut(), body) {
            o.extend(b);
        }
        out
    }
}

/// What checking one run of a device's ops found.
#[derive(Debug, PartialEq, Eq)]
pub struct RunCheck {
    /// How many ops, from the run's start, are authentic
    pub ok: usize,
    /// The run's head did not vouch for the whole run, and ops were checked one by one
    pub fallback: bool,
    /// Signatures checked
    pub checked: usize,
}

/// Checks a run of one device's consecutive ops: one hash chain and the signature at its head
/// (plan §7.6c, 3.8 µs an op against 57 µs for a signature each). When the chain breaks or the head's
/// signature fails, it falls back to the ops one at a time: a prefix that ends in an op whose own
/// signature verifies is authentic, since that signature covers the chain behind it.
///
/// The fallback is a binary search, not a walk: whoever sends ops chained to a device's head with
/// signatures that fail (no key needed: ids are public) would otherwise cost one check per op. Ops
/// signed by the device come first in a linked run and forgeries after (an op signed by the device
/// cannot name a forgery's id as its `prev`), so the search finds the longest authentic prefix in
/// about log2(n) checks. A device that signs some ops of its own chain and not others gets an
/// authentic prefix, maybe not the longest one.
///
/// `ids` are the ops' ids, `prev` the id of the op held before the run (`None` before the first).
pub fn verify_run(run: &[Op], ids: &[String], prev: Option<&str>) -> RunCheck {
    let mut linked = 0;
    let mut expect = prev;
    for (i, op) in run.iter().enumerate() {
        if op.prev.as_ref().map(|h| h.0.as_str()) != expect {
            break;
        }
        expect = Some(ids[i].as_str());
        linked = i + 1;
    }
    let mut checked = 0;
    let mut signed = |i: usize| {
        checked += 1;
        run[i].verify_sig().is_ok()
    };
    if linked == 0 {
        return RunCheck { ok: 0, fallback: !run.is_empty(), checked: 0 };
    }
    // The last linked op: the head when the whole run is linked
    if signed(linked - 1) {
        let ok = linked;
        return RunCheck { ok, fallback: ok < run.len(), checked };
    }
    // ops[..good] are authentic; ops[bad] does not verify
    let (mut good, mut bad) = (0, linked - 1);
    while good < bad {
        let mid = good + (bad - good) / 2;
        if signed(mid) {
            good = mid + 1;
        } else {
            bad = mid;
        }
    }
    RunCheck { ok: good, fallback: true, checked }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chain_of(sk: &SecretKey, n: u64) -> (Vec<Op>, Vec<String>) {
        let person = SecretKey::generate();
        let cert = DeviceCert::issue(&person, &sk.public(), "d");
        let p = crate::keys::pk_hex(&person.public());
        let project = "aa".repeat(32);
        let members = "bb".repeat(32);
        let mut ops: Vec<Op> = Vec::new();
        let mut ids: Vec<String> = Vec::new();
        for seq in 1..=n {
            let body = if seq == 1 {
                Body::Device { cert: cert.clone() }
            } else {
                Body::Post { text: format!("post {seq}") }
            };
            let op = Op::signed(
                sk,
                &project,
                &p,
                seq,
                ids.last().cloned(),
                Hlc::new(seq, 0),
                &members,
                None,
                body,
            );
            op.check_shape().unwrap();
            ids.push(op.id());
            ops.push(op);
        }
        (ops, ids)
    }

    fn outcome(r: RunCheck) -> (usize, bool) {
        (r.ok, r.fallback)
    }

    #[test]
    fn a_run_is_checked_by_its_chain_and_its_head() {
        let sk = SecretKey::generate();
        let (ops, ids) = chain_of(&sk, 50);
        assert_eq!(verify_run(&ops, &ids, None), RunCheck { ok: 50, fallback: false, checked: 1 });
        // A run that starts later chains to the op held before it
        assert_eq!(outcome(verify_run(&ops[10..], &ids[10..], Some(&ids[9]))), (40, false));
        assert_eq!(verify_run(&ops[10..], &ids[10..], Some(&ids[8])).ok, 0);

        // A bad signature at the head: every op before it still stands
        let mut bad = ops.clone();
        bad[49].sig = "00".repeat(64);
        assert_eq!(outcome(verify_run(&bad, &ids, None)), (49, true));

        // A tampered op in the middle breaks the chain there: what came before stands
        let mut tampered = ops.clone();
        tampered[20].body = Body::Post { text: "forged".into() };
        let tids: Vec<String> = tampered.iter().map(Op::id).collect();
        let r = verify_run(&tampered, &tids, None);
        assert_eq!(outcome(r), (20, true));

        // Another device's key over the same ops: nothing
        let mut stolen = ops.clone();
        let other = SecretKey::generate();
        for op in &mut stolen {
            op.device = H::new(crate::keys::pk_hex(&other.public()));
        }
        let sids: Vec<String> = stolen.iter().map(Op::id).collect();
        assert_eq!(verify_run(&stolen, &sids, None).ok, 0);
    }

    /// `n` ops chained behind `ops`, each with a signature that fails: what anyone can make, since
    /// ids are public.
    fn forged_after(ops: &[Op], ids: &[String], n: usize) -> (Vec<Op>, Vec<String>) {
        let (mut ops, mut ids) = (ops.to_vec(), ids.to_vec());
        let template = ops.last().expect("a head to chain to").clone();
        for i in 0..n {
            let op = Op {
                seq: template.seq + 1 + i as u64,
                prev: ids.last().cloned().map(H),
                body: Body::Post { text: format!("forged {i}") },
                sig: "00".repeat(64),
                ..template.clone()
            };
            ids.push(op.id());
            ops.push(op);
        }
        (ops, ids)
    }

    #[test]
    fn a_run_of_forgeries_costs_a_few_signature_checks() {
        let sk = SecretKey::generate();
        let (ops, ids) = chain_of(&sk, 300);
        // Thousands of forgeries chained to a held head: refused in a handful of checks
        let (forged, fids) = forged_after(&ops[..1], &ids[..1], 4_000);
        let r = verify_run(&forged[1..], &fids[1..], Some(&ids[0]));
        assert_eq!((r.ok, r.fallback), (0, true));
        assert!(r.checked <= 14, "{} signatures checked", r.checked);
        // Behind a real run: the real ops stand, the forgeries do not, in as few checks
        let (mixed, mids) = forged_after(&ops, &ids, 4_000);
        let r = verify_run(&mixed, &mids, None);
        assert_eq!((r.ok, r.fallback), (300, true));
        assert!(r.checked <= 14, "{} signatures checked", r.checked);
    }

    #[test]
    fn shapes_are_checked() {
        let sk = SecretKey::generate();
        let (ops, _) = chain_of(&sk, 2);
        let mut o = ops[1].clone();
        o.body =
            Body::ItemSet { item: H::new("cc".repeat(32)), field: "status".into(), value: "\"gone\"".into() };
        assert!(o.check_shape().is_err());
        o.body = Body::ItemSet { item: H::new("cc".repeat(32)), field: "rank".into(), value: "\"V\"".into() };
        assert!(o.check_shape().is_err());
        o.body =
            Body::ItemSet { item: H::new("cc".repeat(32)), field: "status".into(), value: "\"done\"".into() };
        o.check_shape().unwrap();
        assert!(o.sets_done());
        // A certificate anywhere but first, or a first op that is not one, is refused
        let mut d = ops[1].clone();
        d.body = ops[0].body.clone();
        assert!(d.check_shape().is_err());
        let mut first = ops[0].clone();
        first.body = Body::Post { text: "x".into() };
        assert!(first.check_shape().is_err());
    }

    #[test]
    fn an_op_round_trips_in_postcard_and_its_id_covers_the_signature() {
        let sk = SecretKey::generate();
        let (ops, ids) = chain_of(&sk, 2);
        let bin = postcard::to_allocvec(&ops[1]).unwrap();
        let back: Op = postcard::from_bytes(&bin).unwrap();
        assert_eq!(back, ops[1]);
        assert_eq!(back.id(), ids[1]);
        let mut other_sig = ops[1].clone();
        other_sig.sig = "11".repeat(64);
        assert_ne!(other_sig.id(), ids[1]);
    }
}
