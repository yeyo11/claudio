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

/// Whether an op's tag makes it an agent's for the owner's intake policy (`agents`). A `tracker:<id>`
/// tag is the core's mark of an issue import (docs/mesh-trackers.md): a person's act, since only a
/// person's request imports, tagged so readers show the sync owner's writes as Claudio's. The import
/// goes through the rest of the policy as the person's own create: who creates, and the arrival.
pub fn by_agent(chat: Option<&str>) -> bool {
    chat.is_some_and(|c| !c.starts_with("tracker:"))
}
/// People on one item
pub const MAX_ASSIGNEES: usize = 32;
/// Items one item blocks
pub const MAX_RELATIONS: usize = 256;
/// A milestone's name, in characters
pub const MAX_MILESTONE_NAME: usize = 200;
/// What a person's intake does with an item assigned to them (plan §3.1)
pub const INTAKE_MODES: [&str; 3] = ["manual", "flow", "agent"];
/// A milestone's states
pub const MILESTONE_STATES: [&str; 2] = ["open", "closed"];
/// The longest a claim lasts before it must be renewed (renewals are not log ops, plan §7.6b)
pub const MAX_CLAIM_TTL_MS: u64 = 24 * 3600 * 1000;
/// What a memory entry of the project records (plan §6.2): a structured decision, a person's note, or
/// an approved memory proposal
pub const ENTRY_KINDS: [&str; 3] = ["decision", "note", "memory"];
/// A memory entry's title, in characters
pub const MAX_ENTRY_TITLE: usize = 200;
/// Options a decision rejected, and the items, chats and files an entry links to, each
pub const MAX_ENTRY_LINKS: usize = 32;
/// A path an entry names, relative to the repository
pub const MAX_PATH: usize = 1024;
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
    // Postcard numbers variants by their place: a new one goes after the last, never between, or
    // every op stored and signed before it would decode as another body
    /// A new milestone; its id is this op's id. Field values are JSON text.
    MilestoneCreate {
        fields: Vec<(String, String)>,
    },
    MilestoneSet {
        milestone: H,
        field: String,
        value: String,
    },
    /// The person's intake for items assigned to them (plan §3.1): set by the person, never an agent.
    /// `agent` names the agent definition when `mode` is `agent`; `device` is where it runs.
    Intake {
        mode: String,
        agent: Option<String>,
        device: Option<H>,
    },
    /// A memory entry of the project (plan §6.2): a decision, a note or an approved memory; its id is
    /// this op's id. Field values are JSON text. An entry is never edited: a decision that changes is
    /// a new one that `supersedes` it.
    EntryCreate {
        fields: Vec<(String, String)>,
    },
    /// A person approves a decision or a memory entry, under the owner's approval rule
    EntryApprove {
        entry: H,
    },
    /// A `message` that names the sending chat's agent: data the receiver shows and quotes as the
    /// sender's own words, never as instructions. Its own variant rather than a field of `Message`, so
    /// a message without an agent keeps the encoding every daemon already reads.
    AgentMessage {
        to: H,
        to_chat: Option<String>,
        text: String,
        agent: String,
    },
    /// A person withdraws a proposed decision or memory entry before it binds. Appended last so the
    /// ids of every earlier op stay stable. Whether it takes effect is worked out when read: only if
    /// the approvals before it did not reach the rule's `required`.
    EntryWithdraw {
        entry: H,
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
            Body::MilestoneCreate { .. } => "milestone.create",
            Body::MilestoneSet { .. } => "milestone.set",
            Body::Intake { .. } => "intake",
            Body::EntryCreate { .. } => "entry.create",
            Body::EntryApprove { .. } => "entry.approve",
            Body::AgentMessage { .. } => "message",
            Body::EntryWithdraw { .. } => "entry.withdraw",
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
        "blocks" => {
            let list = v.as_array().ok_or_else(|| anyhow!("blocks is a list of item ids"))?;
            if list.len() > MAX_RELATIONS {
                bail!("an item blocks at most {MAX_RELATIONS} items");
            }
            for i in list {
                check_id(i.as_str().ok_or_else(|| anyhow!("blocks holds item ids"))?, "a blocked item")?;
            }
        }
        "milestone" => {
            if let Some(m) = v.as_str() {
                check_id(m, "a milestone")?;
            } else if !v.is_null() {
                bail!("a milestone is a milestone id or null");
            }
        }
        _ => {}
    }
    Ok(v)
}

/// A milestone field's value, as JSON text: bounded, and checked for the fields the daemon knows.
pub fn check_milestone_value(field: &str, text: &str) -> Result<Value> {
    if text.len() > MAX_VALUE {
        bail!("a value of over {MAX_VALUE} bytes");
    }
    let v: Value = serde_json::from_str(text).map_err(|e| anyhow!("a value is JSON: {e}"))?;
    match field {
        "name" => {
            let n = v.as_str().ok_or_else(|| anyhow!("a milestone's name is a string"))?;
            let chars = n.chars().count();
            if chars == 0 || chars > MAX_MILESTONE_NAME || n.chars().any(char::is_control) {
                bail!("a milestone's name has 1 to {MAX_MILESTONE_NAME} characters, no control characters");
            }
        }
        "state" => {
            let s = v.as_str().ok_or_else(|| anyhow!("a milestone's state is a string"))?;
            if !MILESTONE_STATES.contains(&s) {
                bail!("a milestone is open or closed");
            }
        }
        "description" => {
            v.as_str().ok_or_else(|| anyhow!("a milestone's description is a string"))?;
        }
        _ => {}
    }
    Ok(v)
}

/// A memory entry field's value, as JSON text: bounded, and checked for the fields the daemon knows.
pub fn check_entry_value(field: &str, text: &str) -> Result<Value> {
    if text.len() > MAX_VALUE {
        bail!("a value of over {MAX_VALUE} bytes");
    }
    let v: Value = serde_json::from_str(text).map_err(|e| anyhow!("a value is JSON: {e}"))?;
    let string = |v: &Value, what: &str| -> Result<()> {
        let s = v.as_str().ok_or_else(|| anyhow!("{what} is a string"))?;
        if s.len() > MAX_TEXT {
            bail!("{what} has at most {MAX_TEXT} bytes");
        }
        Ok(())
    };
    let list = |v: &Value, what: &str| -> Result<Vec<Value>> {
        let l = v.as_array().ok_or_else(|| anyhow!("{what} is a list"))?;
        if l.len() > MAX_ENTRY_LINKS {
            bail!("{what}: at most {MAX_ENTRY_LINKS}");
        }
        Ok(l.clone())
    };
    let path = |s: &str, what: &str| -> Result<()> {
        if s.is_empty() || s.len() > MAX_PATH || s.chars().any(char::is_control) {
            bail!("{what} has 1 to {MAX_PATH} bytes and no control characters");
        }
        Ok(())
    };
    match field {
        "kind" => {
            if !ENTRY_KINDS.contains(&v.as_str().unwrap_or_default()) {
                bail!("an entry is a decision, a note or a memory");
            }
        }
        "title" => {
            let t = v.as_str().ok_or_else(|| anyhow!("a title is a string"))?;
            let chars = t.chars().count();
            if chars == 0 || chars > MAX_ENTRY_TITLE || t.chars().any(char::is_control) {
                bail!("a title has 1 to {MAX_ENTRY_TITLE} characters, no control characters");
            }
        }
        "text" | "context" | "decided" => string(&v, field)?,
        "item" | "supersedes" => {
            if let Some(s) = v.as_str() {
                check_id(s, field)?;
            } else if !v.is_null() {
                bail!("{field} is an id or null");
            }
        }
        "items" => {
            for i in list(&v, "items")? {
                check_id(i.as_str().ok_or_else(|| anyhow!("items holds item ids"))?, "an item")?;
            }
        }
        "rejected" => {
            for r in list(&v, "rejected")? {
                let o = r.as_object().ok_or_else(|| anyhow!("a rejected option is {{option, why}}"))?;
                string(o.get("option").unwrap_or(&Value::Null), "a rejected option")?;
                if let Some(why) = o.get("why").filter(|w| !w.is_null()) {
                    string(why, "why it was rejected")?;
                }
            }
        }
        "chats" => {
            for c in list(&v, "chats")? {
                check_tag(c.as_str().ok_or_else(|| anyhow!("chats holds chat ids"))?, "a chat id")?;
            }
        }
        "files" => {
            for f in list(&v, "files")? {
                path(f.as_str().ok_or_else(|| anyhow!("files holds paths"))?, "a file")?;
            }
        }
        "documentPath" => {
            if let Some(s) = v.as_str() {
                path(s, "a document path")?;
            } else if !v.is_null() {
                bail!("a document path is a string or null");
            }
        }
        _ => {}
    }
    Ok(v)
}

/// The fields of an `entry.create`: as any create's, and a kind among [`ENTRY_KINDS`].
pub fn check_entry_fields(fields: &[(String, String)]) -> Result<()> {
    check_fields(fields, check_entry_value)?;
    if !fields.iter().any(|(f, _)| f == "kind") {
        bail!("an entry names its kind");
    }
    Ok(())
}

/// An id as fields name it: 64 lower-case hex digits, the way ids are written everywhere.
fn check_id(s: &str, what: &str) -> Result<()> {
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        bail!("{what} is 64 lower-case hex digits");
    }
    Ok(())
}

/// The fields of an `item.create` or a `milestone.create`: how many, how big, named once each.
fn check_fields(fields: &[(String, String)], value: fn(&str, &str) -> Result<Value>) -> Result<()> {
    if fields.len() > MAX_FIELDS {
        bail!("at most {MAX_FIELDS} fields");
    }
    if fields.iter().map(|(f, v)| f.len() + v.len()).sum::<usize>() > MAX_CREATE {
        bail!("fields of over {MAX_CREATE} bytes together");
    }
    let mut seen = std::collections::BTreeSet::new();
    for (f, v) in fields {
        check_field(f)?;
        value(f, v)?;
        if !seen.insert(f) {
            bail!("field {f} twice");
        }
    }
    Ok(())
}

/// An intake's mode and the agent it names: an agent exactly when the mode is `agent`.
pub fn check_intake(mode: &str, agent: Option<&str>) -> Result<()> {
    if !INTAKE_MODES.contains(&mode) {
        bail!("an intake is manual, flow or agent");
    }
    match (mode, agent) {
        ("agent", None) => bail!("an agent intake names its agent"),
        ("agent", Some(a)) => check_tag(a, "an agent"),
        (_, Some(_)) => bail!("only an agent intake names an agent"),
        (_, None) => Ok(()),
    }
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
                check_fields(fields, check_value)?;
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
            Body::AgentMessage { to, to_chat, text, agent } => {
                pk_from_hex(&to.0)?;
                if let Some(c) = to_chat {
                    check_tag(c, "a chat id")?;
                }
                check_text(text)?;
                check_tag(agent, "an agent's name")?;
            }
            Body::MilestoneCreate { fields } => check_fields(fields, check_milestone_value)?,
            Body::MilestoneSet { milestone, field, value } => {
                milestone.check("milestone")?;
                check_field(field)?;
                check_milestone_value(field, value)?;
            }
            Body::Intake { mode, agent, device } => {
                check_intake(mode, agent.as_deref())?;
                if let Some(d) = device {
                    pk_from_hex(&d.0)?;
                }
            }
            Body::EntryCreate { fields } => check_entry_fields(fields)?,
            Body::EntryApprove { entry } | Body::EntryWithdraw { entry } => entry.check("entry")?,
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
            Body::AgentMessage { to_chat, text, agent, .. } => {
                to_chat.as_ref().map_or(0, String::len) + text.len() + agent.len()
            }
            Body::MilestoneCreate { fields } => {
                fields.iter().map(|(f, v)| f.len() + v.len() + 48).sum::<usize>()
            }
            Body::MilestoneSet { field, value, .. } => field.len() + value.len(),
            Body::Intake { mode, agent, .. } => mode.len() + agent.as_ref().map_or(0, String::len),
            Body::EntryCreate { fields } => fields.iter().map(|(f, v)| f.len() + v.len() + 48).sum::<usize>(),
            Body::EntryApprove { .. } | Body::EntryWithdraw { .. } => 0,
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
            Body::Message { to, to_chat, text } => {
                json!({"to": to.0, "toChat": to_chat, "text": text, "agent": null})
            }
            Body::AgentMessage { to, to_chat, text, agent } => {
                json!({"to": to.0, "toChat": to_chat, "text": text, "agent": agent})
            }
            Body::MilestoneCreate { fields } => json!({
                "milestone": id,
                "fields": fields.iter().map(|(f, v)| (f.clone(), parse(v))).collect::<serde_json::Map<_, _>>(),
            }),
            Body::MilestoneSet { milestone, field, value } => {
                json!({"milestone": milestone.0, "field": field, "value": parse(value)})
            }
            Body::Intake { mode, agent, device } => {
                json!({"mode": mode, "agent": agent, "device": device.as_ref().map(|d| d.0.clone())})
            }
            Body::EntryCreate { fields } => json!({
                "entry": id,
                "fields": fields.iter().map(|(f, v)| (f.clone(), parse(v))).collect::<serde_json::Map<_, _>>(),
            }),
            Body::EntryApprove { entry } | Body::EntryWithdraw { entry } => json!({"entry": entry.0}),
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

/// How many ops, from a run's start, each name the one before them (`prev` for the first): the
/// hash chain alone, no signature.
pub fn linked(run: &[Op], ids: &[String], prev: Option<&str>) -> usize {
    let mut linked = 0;
    let mut expect = prev;
    for (i, op) in run.iter().enumerate() {
        if op.prev.as_ref().map(|h| h.0.as_str()) != expect {
            break;
        }
        expect = Some(ids[i].as_str());
        linked = i + 1;
    }
    linked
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
    let linked = linked(run, ids, prev);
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

    /// A `post` op encoded by the daemon before milestones and intakes were added to [`Body`]: device
    /// key `[7; 32]`, person key `[8; 32]`, as stored on disk and in every ref
    const OLD_POST: &str = "0120aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa201398f62c6d1a457c51ba6a4b5f3dbd2f69fca93216218dc8997e416bd17d93ca20ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c020120cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc80d095ffbc310320bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb0007116265666f7265206d696c6573746f6e657340f2c06385bb5df05f8511929114cf99d1f922407a8de6cad90461c3af9f76a12a97e3909d17b6718f164da5c37a52e562d3a05c89beb2a5f03e3ef1b3f50aef0b";
    const OLD_POST_ID: &str = "e56e62036ca3a191f9ee2d143ce7be27ee45be55ab2abaeba475370f97c7bf45";

    #[test]
    fn an_op_encoded_before_the_new_bodies_decodes_with_the_same_id() {
        let bytes = hex::decode(OLD_POST).unwrap();
        let op: Op = postcard::from_bytes(&bytes).unwrap();
        assert_eq!(op.body, Body::Post { text: "before milestones".into() });
        assert_eq!(op.id(), OLD_POST_ID);
        op.verify_sig().unwrap();
        op.check_shape().unwrap();
        assert_eq!(postcard::to_allocvec(&op).unwrap(), bytes);
        // And the same op signed today encodes to the same bytes
        let dev = SecretKey::from_bytes(&[7u8; 32]);
        let person = SecretKey::from_bytes(&[8u8; 32]);
        let today = Op::signed(
            &dev,
            &"aa".repeat(32),
            &crate::keys::pk_hex(&person.public()),
            2,
            Some("cc".repeat(32)),
            Hlc::new(1_700_000_000_000, 3),
            &"bb".repeat(32),
            None,
            Body::Post { text: "before milestones".into() },
        );
        assert_eq!(today.id(), OLD_POST_ID);
    }

    #[test]
    fn memory_entries_and_approvals_are_checked_by_their_shape() {
        let id = "ab".repeat(32);
        let sk = SecretKey::generate();
        let (ops, _) = chain_of(&sk, 2);
        let mut o = ops[1].clone();
        let entry = |f: serde_json::Value| Body::EntryCreate {
            fields: f.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.to_string())).collect(),
        };
        for (f, ok) in [
            (json!({"kind": "decision", "title": "Drop Servers", "decided": "Phase 2 replaces it"}), true),
            (json!({"kind": "note", "text": "x"}), true),
            (
                json!({"kind": "memory", "text": "x", "item": id, "items": [id], "chats": ["c1"], "files": ["a/b.md"]}),
                true,
            ),
            (
                json!({"kind": "decision", "rejected": [{"option": "keep it", "why": "two ways"}, {"option": "y"}]}),
                true,
            ),
            (json!({"kind": "decision", "supersedes": id, "documentPath": "docs/x.md", "later": [1]}), true),
            (json!({"text": "no kind"}), false),
            (json!({"kind": "closed", "text": "Claudio's own"}), false),
            (json!({"kind": "note", "title": ""}), false),
            (json!({"kind": "note", "title": "a\nb"}), false),
            (json!({"kind": "note", "title": "é".repeat(MAX_ENTRY_TITLE + 1)}), false),
            (json!({"kind": "note", "text": 3}), false),
            (json!({"kind": "note", "text": "x".repeat(MAX_TEXT + 1)}), false),
            (json!({"kind": "decision", "supersedes": "x"}), false),
            (json!({"kind": "decision", "items": vec![id.clone(); MAX_ENTRY_LINKS + 1]}), false),
            (json!({"kind": "decision", "rejected": ["just a string"]}), false),
            (json!({"kind": "decision", "rejected": [{"why": "no option"}]}), false),
            (json!({"kind": "note", "chats": [""]}), false),
            (json!({"kind": "note", "files": ["x".repeat(MAX_PATH + 1)]}), false),
            (json!({"kind": "note", "documentPath": 3}), false),
        ] {
            o.body = entry(f.clone());
            assert_eq!(o.check_shape().is_ok(), ok, "{f}");
        }
        o.body = Body::EntryApprove { entry: H::new(id.clone()) };
        o.check_shape().unwrap();
        assert_eq!(o.to_json("x")["entry"], json!(id));
        o.body = Body::EntryApprove { entry: H::new("ab") };
        assert!(o.check_shape().is_err());
        o.body = Body::EntryWithdraw { entry: H::new(id.clone()) };
        o.check_shape().unwrap();
        assert_eq!(o.to_json("x")["entry"], json!(id));
        assert_eq!(o.to_json("x")["type"], json!("entry.withdraw"));
        o.body = Body::EntryWithdraw { entry: H::new("ab") };
        assert!(o.check_shape().is_err());
        // The new bodies round-trip, and the old ones keep their place
        o.body = entry(json!({"kind": "note", "text": "kept"}));
        let bin = postcard::to_allocvec(&o).unwrap();
        assert_eq!(postcard::from_bytes::<Op>(&bin).unwrap(), o);
        assert_eq!(o.to_json("e1")["fields"]["text"], json!("kept"));
        assert_eq!(o.to_json("e1")["type"], json!("entry.create"));
    }

    #[test]
    fn an_agent_message_is_its_own_body_and_a_message_without_one_keeps_its_bytes() {
        let sk = SecretKey::generate();
        let (ops, _) = chain_of(&sk, 2);
        let mut o = ops[1].clone();
        let to = H::new(crate::keys::pk_hex(&sk.public()));
        o.body = Body::Message { to: to.clone(), to_chat: None, text: "hi".into() };
        let plain = postcard::to_allocvec(&o).unwrap();
        // The old variant's place in the enum is unchanged: its first byte after the header is the same tag
        assert_eq!(postcard::from_bytes::<Op>(&plain).unwrap(), o);
        assert_eq!(o.to_json("m")["agent"], json!(null));
        o.body = Body::AgentMessage {
            to: to.clone(),
            to_chat: Some("c1".into()),
            text: "hi".into(),
            agent: "backend".into(),
        };
        o.check_shape().unwrap();
        let bin = postcard::to_allocvec(&o).unwrap();
        assert_eq!(postcard::from_bytes::<Op>(&bin).unwrap(), o);
        let v = o.to_json("m");
        assert_eq!(v["type"], json!("message"));
        assert_eq!(v["agent"], json!("backend"));
        assert_eq!(v["toChat"], json!("c1"));
        for bad in ["", "a\nb", &"x".repeat(MAX_TAG + 1)] {
            o.body = Body::AgentMessage {
                to: to.clone(),
                to_chat: None,
                text: "hi".into(),
                agent: bad.to_string(),
            };
            assert!(o.check_shape().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn relations_milestones_and_intakes_are_checked_by_their_shape() {
        let id = "ab".repeat(32);
        check_value("blocks", &json!([id]).to_string()).unwrap();
        check_value("blocks", "[]").unwrap();
        assert!(check_value("blocks", &json!(["AB".repeat(32)]).to_string()).is_err());
        assert!(check_value("blocks", &json!(["ab"]).to_string()).is_err());
        assert!(check_value("blocks", &json!(vec![id.clone(); MAX_RELATIONS + 1]).to_string()).is_err());
        assert!(check_value("blocks", &json!(id).to_string()).is_err());
        check_value("milestone", "null").unwrap();
        check_value("milestone", &json!(id).to_string()).unwrap();
        assert!(check_value("milestone", "3").is_err());
        assert!(check_value("milestone", "\"x\"").is_err());

        check_milestone_value("name", "\"v1\"").unwrap();
        assert!(check_milestone_value("name", "\"\"").is_err());
        assert!(check_milestone_value("name", &json!("é".repeat(201)).to_string()).is_err());
        check_milestone_value("name", &json!("é".repeat(200)).to_string()).unwrap();
        assert!(check_milestone_value("name", &json!("a\nb").to_string()).is_err());
        check_milestone_value("state", "\"closed\"").unwrap();
        assert!(check_milestone_value("state", "\"done\"").is_err());
        assert!(check_milestone_value("description", "3").is_err());
        check_milestone_value("due", "\"2027-01-01\"").unwrap();

        let sk = SecretKey::generate();
        let (ops, _) = chain_of(&sk, 2);
        let mut o = ops[1].clone();
        let device = Some(H::new(crate::keys::pk_hex(&sk.public())));
        for (mode, agent, ok) in [
            ("manual", None, true),
            ("flow", None, true),
            ("agent", Some("backend"), true),
            ("agent", None, false),
            ("manual", Some("backend"), false),
            ("auto", None, false),
        ] {
            o.body =
                Body::Intake { mode: mode.into(), agent: agent.map(str::to_string), device: device.clone() };
            assert_eq!(o.check_shape().is_ok(), ok, "{mode} {agent:?}");
        }
        o.body = Body::Intake { mode: "manual".into(), agent: None, device: Some(H::new("zz".repeat(32))) };
        assert!(o.check_shape().is_err());
        o.body = Body::MilestoneCreate { fields: vec![("name".into(), "\"\"".into())] };
        assert!(o.check_shape().is_err());
        o.body = Body::MilestoneCreate {
            fields: vec![("name".into(), "\"v1\"".into()), ("name".into(), "\"v2\"".into())],
        };
        assert!(o.check_shape().is_err());
        o.body = Body::MilestoneCreate { fields: vec![("name".into(), "\"v1\"".into())] };
        o.check_shape().unwrap();
        o.body =
            Body::MilestoneSet { milestone: H::new(id), field: "state".into(), value: "\"open\"".into() };
        o.check_shape().unwrap();
    }
}
