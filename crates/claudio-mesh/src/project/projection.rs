//! The deterministic projection of a project's ops into items, the channel and messages (plan §7.2).
//!
//! It depends only on the set of ops held and the membership chain, never on the order they came
//! in: every rule below commutes.
//!
//! - **Fields** are last-writer-wins on `(hlc, device id, op id)`; every write is kept as the item's
//!   history. Two writes of one field by different devices within [`CONFLICT_WINDOW_MS`] with
//!   different values are shown as a conflict beside the winner (plan §7.6c: clocks drift by up to a
//!   second, so a silent winner that close would be a guess).
//! - **Order** is the `rank` field, set by `item.create` and `item.move`; ties break by item id.
//! - **Comments, posts and messages** are append-only, ordered by clock.
//! - **Claims** are last-writer-wins per item, device and chat between `claim` and `release`; their
//!   expiry is shown, not applied, so the projection does not depend on the time it is read.
//! - **Milestones** are last-writer-wins per field, as items are; **intakes** last-writer-wins per
//!   person.
//! - **Memory entries** (plan §6.2) are never edited. A decision or a memory entry is `approved` once
//!   as many approvers as the rule at its entry asks for have approved it, its author counting when
//!   they are one; `proposed` until then. A note needs no approval. An approved decision that
//!   `supersedes` another marks that one `superseded`. All of it is worked out when read, from the
//!   set of approvals held, so the order they came in does not matter.
//! - **Validation when applied** ([`verdict`]): an op counts only if its person was a member at the
//!   membership entry it names, with a role that writes, and, for an agent's op, did not set Done nor
//!   an intake nor write or approve memory. An `item.create` also follows the owner's intake policy at
//!   that entry, and an `entry.approve` the approval rule there. An authentic
//!   op that fails is kept in the log and left out here. After its person's removal, an op counts
//!   within the heads the removal recorded, or at most [`MAX_PAST_HEADS`] past one of them with a
//!   clock before the removal's.
//! - **Assignment on arrival.** An effective `item.create` without assignees is given the ones the
//!   policy at its entry names, as a write of the create itself (its clock, its author), so every
//!   replica assigns it alike.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::hlc::Hlc;
use super::members::{Arrival, Chain, Writer};
use super::op::{Body, Op};

/// Two writes of one field this close are a conflict the person sees
pub const CONFLICT_WINDOW_MS: u64 = 2_000;
/// Ops of a removed person's device, past the head its removal recorded, that still count when their
/// clock is before the removal's: writes in flight when the owner removed them (plan §7.6b). The
/// clock is the writer's own, so without a bound a removed member who keeps theirs just before the
/// removal would write on for ever, from as many new devices as their person key certifies.
pub const MAX_PAST_HEADS: u64 = 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Effective,
    /// Kept in the log, left out of the projection for good (unless the chain itself changes)
    Excluded(&'static str),
    /// Kept in the log, left out until the membership entry it names arrives
    Waiting(&'static str),
}

impl Verdict {
    pub fn json(self) -> (&'static str, Option<&'static str>) {
        match self {
            Verdict::Effective => ("effective", None),
            Verdict::Excluded(r) => ("excluded", Some(r)),
            Verdict::Waiting(r) => ("waiting", Some(r)),
        }
    }
}

/// Whether an authentic op counts, against the membership chain at the point it names.
pub fn verdict(op: &Op, chain: &Chain) -> Verdict {
    if matches!(op.body, Body::Device { .. }) {
        return Verdict::Effective;
    }
    let Some(pos) = chain.position_of(&op.members.0) else {
        return Verdict::Waiting("unknown-members-entry");
    };
    let st = chain.standing(&op.person.0, pos);
    let Some(role) = st.role else { return Verdict::Excluded("not-a-member") };
    let writer = writer_of(op);
    // Past the head: only on a device the owner had seen, a bounded number of ops, each with a clock
    // before the removal's. A device the owner never saw gets no window at all.
    if let Some(rm) = st.removal_after
        && !rm.before(writer.device, writer.seq, writer.at)
    {
        return Verdict::Excluded("after-removal");
    }
    if !role.writes() {
        return Verdict::Excluded("viewer");
    }
    if op.chat.is_some() && op.sets_done() {
        return Verdict::Excluded("done-by-a-chat");
    }
    match &op.body {
        Body::Intake { .. } if op.chat.is_some() => Verdict::Excluded("intake-by-a-chat"),
        // Nothing an agent proposes enters shared memory until a person approves it (plan §6.2): an
        // agent's proposal stays on its device, and the person who approves it writes the entry
        Body::EntryCreate { .. } if op.chat.is_some() => Verdict::Excluded("memory-by-a-chat"),
        Body::EntryApprove { .. } if op.chat.is_some() => Verdict::Excluded("approval-by-a-chat"),
        Body::EntryWithdraw { .. } if op.chat.is_some() => Verdict::Excluded("withdrawal-by-a-chat"),
        Body::EntryApprove { .. } => {
            if chain.approval_for(pos, &writer).may_approve(&op.person.0, chain.owner()) {
                Verdict::Effective
            } else {
                Verdict::Excluded("not-an-approver")
            }
        }
        Body::ItemCreate { .. } => {
            let policy = chain.policy_for(pos, &writer);
            if !policy.agents && super::op::by_agent(op.chat.as_deref()) {
                return Verdict::Excluded("intake-agents");
            }
            if !policy.may_create(&op.person.0, chain.owner()) {
                return Verdict::Excluded("intake-closed");
            }
            Verdict::Effective
        }
        _ => Verdict::Effective,
    }
}

/// The assignees an item created by `op` without any is given on arrival, by the policy at the
/// entry the op names: only members there, in the policy's order.
fn arrival_assignees(op: &Op, chain: &Chain) -> Vec<String> {
    let Some(pos) = chain.position_of(&op.members.0) else { return Vec::new() };
    match chain.policy_for(pos, &writer_of(op)).arrival {
        Arrival::Nobody => Vec::new(),
        Arrival::Creator => vec![op.person.0.clone()],
        Arrival::People(list) => {
            list.into_iter().filter(|p| chain.standing(&p.0, pos).role.is_some()).map(|p| p.0).collect()
        }
    }
}

fn writer_of(op: &Op) -> Writer<'_> {
    Writer { device: &op.device.0, seq: op.seq, at: op.at }
}

/// Whether an `item.create`'s fields name at least one assignee.
fn names_assignees(fields: &[(String, String)]) -> bool {
    fields.iter().any(|(f, v)| f == "assignees" && parse(v).as_array().is_some_and(|l| !l.is_empty()))
}

/// The order of last-writer-wins and of every list: clock, then device, then op id.
type Key = (Hlc, String, String);

#[derive(Clone, Debug)]
struct Author {
    person: String,
    device: String,
    chat: Option<String>,
}

impl Author {
    fn of(op: &Op) -> Self {
        Author { person: op.person.0.clone(), device: op.device.0.clone(), chat: op.chat.clone() }
    }

    fn json(&self) -> Value {
        json!({"person": self.person, "device": self.device, "chat": self.chat})
    }
}

#[derive(Clone, Debug)]
struct Write {
    value: String,
    author: Author,
}

#[derive(Clone, Debug, Default)]
struct ItemAcc {
    created: Option<(Key, Author)>,
    /// Every write of every field, `rank` included, by key
    fields: BTreeMap<String, BTreeMap<Key, Write>>,
    comments: BTreeMap<Key, (Author, String)>,
}

#[derive(Clone, Debug, Default)]
struct MilestoneAcc {
    created: Option<(Key, Author)>,
    /// The winning write of each field
    fields: BTreeMap<String, (Key, String)>,
}

#[derive(Clone, Debug)]
struct IntakeReg {
    key: Key,
    mode: String,
    agent: Option<String>,
    device: Option<String>,
}

#[derive(Clone, Debug)]
struct EntryMade {
    key: Key,
    author: Author,
    fields: Vec<(String, String)>,
    /// The author is an approver at the entry their op names: writing it is their approval
    approves: bool,
    /// Approvals the rule there asks for
    required: u8,
}

#[derive(Clone, Debug, Default)]
struct EntryAcc {
    created: Option<EntryMade>,
    /// Each approver's first approval
    approvals: BTreeMap<String, (Key, Author)>,
    /// The earliest withdrawal; whether it counts is worked out when read (see [`EntryAcc::withdrawal`])
    withdrawal: Option<(Key, Author)>,
}

impl EntryAcc {
    fn field(&self, f: &str) -> Option<Value> {
        let made = self.created.as_ref()?;
        made.fields.iter().find(|(k, _)| k == f).map(|(_, v)| parse(v))
    }

    fn kind(&self) -> Option<String> {
        self.field("kind").and_then(|v| v.as_str().map(str::to_string))
    }

    /// Who approved it, oldest first: its author when they approve, then every other approver.
    /// Approvals after an effective withdrawal do not count.
    fn approvers(&self) -> Vec<(&Key, &Author)> {
        self.approvers_before(self.withdrawal().map(|(k, _)| k))
    }

    /// The approvers whose approval is before `until` (all of them when it is `None`)
    fn approvers_before(&self, until: Option<&Key>) -> Vec<(&Key, &Author)> {
        let Some(made) = &self.created else { return Vec::new() };
        let before = |k: &Key| until.is_none_or(|u| k < u);
        let mut out: Vec<(&Key, &Author)> = Vec::new();
        if made.approves && before(&made.key) {
            out.push((&made.key, &made.author));
        }
        let mut rest: Vec<(&Key, &Author)> = self
            .approvals
            .iter()
            .filter(|(person, _)| !(made.approves && **person == made.author.person))
            .map(|(_, (k, a))| (k, a))
            .filter(|(k, _)| before(k))
            .collect();
        rest.sort_by(|a, b| a.0.cmp(b.0));
        out.extend(rest);
        out
    }

    /// The withdrawal that took effect. Only the earliest one can: it counts when the approvals
    /// before it did not reach `required`, and a later one has at least as many approvals before it, so
    /// if the earliest does not count, none does. That depends on the ops held and their clocks,
    /// never on the order they arrived in. A note is never withdrawn.
    fn withdrawal(&self) -> Option<(&Key, &Author)> {
        let made = self.created.as_ref()?;
        if self.kind().as_deref() == Some("note") {
            return None;
        }
        let (key, author) = self.withdrawal.as_ref()?;
        (self.approvers_before(Some(key)).len() < usize::from(made.required)).then_some((key, author))
    }

    fn approved(&self) -> bool {
        match &self.created {
            None => false,
            Some(_) if self.kind().as_deref() == Some("note") => true,
            Some(_) if self.withdrawal().is_some() => false,
            Some(made) => self.approvers().len() >= usize::from(made.required),
        }
    }
}

#[derive(Clone, Debug)]
struct ClaimReg {
    key: Key,
    claim: Option<(Option<String>, u64)>,
}

/// A message to a person, or to one of their chats; `agent` names the sending chat's agent when its op did
#[derive(Clone, Debug)]
struct MessageReg {
    author: Author,
    to: String,
    to_chat: Option<String>,
    text: String,
    agent: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct Projection {
    items: BTreeMap<String, ItemAcc>,
    channel: BTreeMap<Key, (Author, String)>,
    messages: BTreeMap<Key, MessageReg>,
    claims: BTreeMap<(String, String, Option<String>), ClaimReg>,
    milestones: BTreeMap<String, MilestoneAcc>,
    /// Per person
    intake: BTreeMap<String, IntakeReg>,
    /// The project's memory entries, by id
    entries: BTreeMap<String, EntryAcc>,
    pub effective: usize,
    pub excluded: usize,
    pub waiting: usize,
}

fn parse(v: &str) -> Value {
    serde_json::from_str(v).unwrap_or(Value::Null)
}

impl Projection {
    /// Counts an op under its verdict, and applies it when it is effective. Returns the item it
    /// changed, if any. `chain` is what the verdict was reached against: an item's assignees on
    /// arrival follow its policy.
    pub fn apply(&mut self, op: &Op, id: &str, v: Verdict, chain: &Chain) -> Option<String> {
        match v {
            Verdict::Effective => self.effective += 1,
            Verdict::Excluded(_) => {
                self.excluded += 1;
                return None;
            }
            Verdict::Waiting(_) => {
                self.waiting += 1;
                return None;
            }
        }
        let key: Key = (op.at, op.device.0.clone(), id.to_string());
        let author = Author::of(op);
        let write = |acc: &mut ItemAcc, field: &str, value: String| {
            acc.fields
                .entry(field.to_string())
                .or_default()
                .insert(key.clone(), Write { value, author: author.clone() });
        };
        match &op.body {
            Body::Device { .. } => None,
            Body::ItemCreate { fields, rank } => {
                let acc = self.items.entry(id.to_string()).or_default();
                acc.created = Some((key.clone(), author.clone()));
                for (f, v) in fields {
                    write(acc, f, v.clone());
                }
                write(acc, "rank", json!(rank).to_string());
                if !names_assignees(fields) {
                    let people = arrival_assignees(op, chain);
                    // Under the create's own key: it replaces an empty list the create wrote
                    if !people.is_empty() {
                        write(acc, "assignees", json!(people).to_string());
                    }
                }
                Some(id.to_string())
            }
            Body::ItemSet { item, field, value } => {
                write(self.items.entry(item.0.clone()).or_default(), field, value.clone());
                Some(item.0.clone())
            }
            Body::ItemMove { item, rank, status, .. } => {
                let acc = self.items.entry(item.0.clone()).or_default();
                write(acc, "rank", json!(rank).to_string());
                if let Some(s) = status {
                    write(acc, "status", json!(s).to_string());
                }
                Some(item.0.clone())
            }
            Body::ItemComment { item, text } => {
                self.items.entry(item.0.clone()).or_default().comments.insert(key, (author, text.clone()));
                Some(item.0.clone())
            }
            Body::Claim { item, branch, ttl_ms } => {
                self.claim(item.0.clone(), &author, key, Some((branch.clone(), *ttl_ms)));
                Some(item.0.clone())
            }
            Body::Release { item } => {
                self.claim(item.0.clone(), &author, key, None);
                Some(item.0.clone())
            }
            Body::Post { text } => {
                self.channel.insert(key, (author, text.clone()));
                None
            }
            Body::Message { to, to_chat, text } => {
                let reg = MessageReg {
                    author,
                    to: to.0.clone(),
                    to_chat: to_chat.clone(),
                    text: text.clone(),
                    agent: None,
                };
                self.messages.insert(key, reg);
                None
            }
            Body::AgentMessage { to, to_chat, text, agent } => {
                let reg = MessageReg {
                    author,
                    to: to.0.clone(),
                    to_chat: to_chat.clone(),
                    text: text.clone(),
                    agent: Some(agent.clone()),
                };
                self.messages.insert(key, reg);
                None
            }
            Body::MilestoneCreate { fields } => {
                let acc = self.milestones.entry(id.to_string()).or_default();
                acc.created = Some((key.clone(), author));
                for (f, v) in fields {
                    Self::set_milestone(acc, f, &key, v);
                }
                None
            }
            Body::MilestoneSet { milestone, field, value } => {
                let acc = self.milestones.entry(milestone.0.clone()).or_default();
                Self::set_milestone(acc, field, &key, value);
                None
            }
            Body::EntryCreate { fields } => {
                let rule = chain
                    .position_of(&op.members.0)
                    .map(|pos| chain.approval_for(pos, &writer_of(op)))
                    .unwrap_or_default();
                let approves = rule.may_approve(&op.person.0, chain.owner());
                self.entries.entry(id.to_string()).or_default().created = Some(EntryMade {
                    key,
                    author,
                    fields: fields.clone(),
                    approves,
                    required: rule.required,
                });
                None
            }
            Body::EntryApprove { entry } => {
                let acc = self.entries.entry(entry.0.clone()).or_default();
                match acc.approvals.get(&op.person.0) {
                    Some((old, _)) if *old <= key => {}
                    _ => {
                        acc.approvals.insert(op.person.0.clone(), (key, author));
                    }
                }
                None
            }
            Body::EntryWithdraw { entry } => {
                let acc = self.entries.entry(entry.0.clone()).or_default();
                match &acc.withdrawal {
                    Some((old, _)) if *old <= key => {}
                    _ => acc.withdrawal = Some((key, author)),
                }
                None
            }
            Body::Intake { mode, agent, device } => {
                let reg = IntakeReg {
                    key,
                    mode: mode.clone(),
                    agent: agent.clone(),
                    device: device.as_ref().map(|d| d.0.clone()),
                };
                match self.intake.get(&op.person.0) {
                    Some(old) if old.key >= reg.key => {}
                    _ => {
                        self.intake.insert(op.person.0.clone(), reg);
                    }
                }
                None
            }
        }
    }

    fn set_milestone(acc: &mut MilestoneAcc, field: &str, key: &Key, value: &str) {
        match acc.fields.get(field) {
            Some((old, _)) if old >= key => {}
            _ => {
                acc.fields.insert(field.to_string(), (key.clone(), value.to_string()));
            }
        }
    }

    /// Whether a memory entry was written by an op that counts.
    pub fn has_entry(&self, entry: &str) -> bool {
        self.entries.get(entry).is_some_and(|a| a.created.is_some())
    }

    /// A memory entry's kind, once it was written by an op that counts.
    pub fn entry_kind(&self, entry: &str) -> Option<String> {
        self.entries.get(entry).and_then(EntryAcc::kind)
    }

    /// Why a memory entry can no longer be withdrawn, when it cannot: it already binds, or it was
    /// withdrawn. Judged on what this device holds, so a withdrawal that races an approval is settled
    /// by the projection, not here.
    pub fn entry_unwithdrawable(&self, entry: &str) -> Option<&'static str> {
        let acc = self.entries.get(entry)?;
        if acc.withdrawal().is_some() {
            Some("the entry was already withdrawn")
        } else if acc.approved() {
            Some("the entry is approved, it can no longer be withdrawn")
        } else {
            None
        }
    }

    /// The project's memory entries as JSON, in the order they were written, each with its status.
    fn entries_json(&self) -> Vec<Value> {
        // An approved decision supersedes the decision it names
        let mut superseded: BTreeMap<&str, Vec<(&Key, &str)>> = BTreeMap::new();
        for (id, acc) in &self.entries {
            let Some(made) = &acc.created else { continue };
            if acc.kind().as_deref() != Some("decision") || !acc.approved() {
                continue;
            }
            if let Some(Value::String(old)) = acc.field("supersedes")
                && old != *id
                && self.entry_kind(&old).as_deref() == Some("decision")
            {
                let (k, _) = self.entries.get_key_value(old.as_str()).expect("checked above");
                superseded.entry(k.as_str()).or_default().push((&made.key, id.as_str()));
            }
        }
        let mut out: Vec<(&Key, Value)> = self
            .entries
            .iter()
            .filter_map(|(id, acc)| {
                let made = acc.created.as_ref()?;
                let note = acc.kind().as_deref() == Some("note");
                let by = superseded.get(id.as_str()).map(|l| {
                    let mut l = l.clone();
                    l.sort();
                    l.into_iter().map(|(_, i)| i.to_string()).collect::<Vec<_>>()
                });
                let withdrawal = acc.withdrawal();
                let status = match (&by, acc.approved(), &withdrawal) {
                    (_, _, Some(_)) => "withdrawn",
                    (Some(_), _, _) => "superseded",
                    (None, true, _) => "approved",
                    (None, false, _) => "proposed",
                };
                let approvals: Vec<Value> = if note {
                    Vec::new()
                } else {
                    acc.approvers()
                        .into_iter()
                        .map(|(k, a)| {
                            json!({"person": a.person, "device": a.device, "atMs": k.0.at_ms, "op": k.2})
                        })
                        .collect()
                };
                let fields: serde_json::Map<String, Value> =
                    made.fields.iter().map(|(f, v)| (f.clone(), parse(v))).collect();
                Some((
                    &made.key,
                    json!({
                        "id": id,
                        "fields": fields,
                        "createdBy": made.author.json(),
                        "createdMs": made.key.0.at_ms,
                        "status": status,
                        "required": if note { 0 } else { made.required },
                        "approvals": approvals,
                        "supersededBy": by.unwrap_or_default(),
                        "withdrawal": withdrawal.map(|(k, a)| json!({
                            "person": a.person, "device": a.device, "atMs": k.0.at_ms, "op": k.2,
                        })),
                    }),
                ))
            })
            .collect();
        out.sort_by(|a, b| a.0.cmp(b.0));
        out.into_iter().map(|(_, v)| v).collect()
    }

    /// Whether a milestone was created by an op that counts.
    pub fn has_milestone(&self, milestone: &str) -> bool {
        self.milestones.get(milestone).is_some_and(|a| a.created.is_some())
    }

    fn claim(&mut self, item: String, author: &Author, key: Key, claim: Option<(Option<String>, u64)>) {
        let slot = (item, author.device.clone(), author.chat.clone());
        match self.claims.get(&slot) {
            Some(old) if old.key >= key => {}
            _ => {
                self.claims.insert(slot, ClaimReg { key, claim });
            }
        }
    }

    /// Whether an item was created by an op that counts.
    pub fn has_item(&self, item: &str) -> bool {
        self.items.get(item).is_some_and(|a| a.created.is_some())
    }

    fn winner<'a>(acc: &'a ItemAcc, field: &str) -> Option<(&'a Key, &'a Write)> {
        acc.fields.get(field).and_then(|w| w.iter().next_back())
    }

    /// The item's value of one field, as JSON.
    pub fn field(&self, item: &str, field: &str) -> Option<Value> {
        let acc = self.items.get(item)?;
        Self::winner(acc, field).map(|(_, w)| parse(&w.value))
    }

    /// The items of one status column in order, `(rank, id)`: what a move works its rank out from.
    pub fn column(&self, status: Option<&str>) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self
            .items
            .iter()
            .filter(|(_, a)| a.created.is_some())
            .filter(|(_, a)| {
                status.is_none_or(|s| {
                    Self::winner(a, "status").map(|(_, w)| parse(&w.value)) == Some(Value::String(s.into()))
                })
            })
            .filter_map(|(id, a)| {
                let rank = Self::winner(a, "rank")
                    .and_then(|(_, w)| parse(&w.value).as_str().map(str::to_string))?;
                Some((rank, id.clone()))
            })
            .collect();
        out.sort();
        out
    }

    fn conflicts(acc: &ItemAcc) -> Vec<Value> {
        let mut out = Vec::new();
        for (field, writes) in &acc.fields {
            let Some((wk, w)) = writes.iter().next_back() else { continue };
            let rival = writes
                .iter()
                .rev()
                .skip(1)
                .take_while(|(k, _)| wk.0.at_ms - k.0.at_ms <= CONFLICT_WINDOW_MS)
                .find(|(_, x)| x.author.device != w.author.device && x.value != w.value);
            if let Some((k, x)) = rival {
                out.push(json!({
                    "field": field,
                    "value": parse(&x.value),
                    "by": x.author.json(),
                    "atMs": k.0.at_ms,
                    "op": k.2,
                }));
            }
        }
        out
    }

    /// Every write of one item, oldest first: its history.
    pub fn history(&self, item: &str) -> Vec<Value> {
        let Some(acc) = self.items.get(item) else { return Vec::new() };
        let mut all: Vec<(&Key, &str, &Write)> =
            acc.fields.iter().flat_map(|(f, ws)| ws.iter().map(move |(k, w)| (k, f.as_str(), w))).collect();
        all.sort_by(|a, b| a.0.cmp(b.0).then(a.1.cmp(b.1)));
        all.into_iter()
            .map(|(k, f, w)| {
                json!({"op": k.2, "field": f, "value": parse(&w.value), "by": w.author.json(), "atMs": k.0.at_ms})
            })
            .collect()
    }

    /// The projection as JSON, the same on every device that holds the same ops and chain.
    pub fn to_json(&self) -> Value {
        let mut items: Vec<(String, String, Value)> = Vec::new();
        for (id, acc) in &self.items {
            let Some((ck, cauthor)) = &acc.created else { continue };
            let mut fields = serde_json::Map::new();
            let mut updated = ck.0.at_ms;
            for (f, ws) in &acc.fields {
                if let Some((k, w)) = ws.iter().next_back() {
                    updated = updated.max(k.0.at_ms);
                    if f != "rank" {
                        fields.insert(f.clone(), parse(&w.value));
                    }
                }
            }
            let rank = Self::winner(acc, "rank")
                .and_then(|(_, w)| parse(&w.value).as_str().map(str::to_string))
                .unwrap_or_default();
            let comments: Vec<Value> = acc
                .comments
                .iter()
                .map(|(k, (a, t))| json!({"op": k.2, "by": a.json(), "atMs": k.0.at_ms, "text": t}))
                .collect();
            let claims: Vec<Value> = self
                .claims
                .range((id.clone(), String::new(), None)..)
                .take_while(|((i, _, _), _)| i == id)
                .filter_map(|((_, device, chat), reg)| {
                    let (branch, ttl) = reg.claim.as_ref()?;
                    Some(json!({
                        "device": device,
                        "chat": chat,
                        "branch": branch,
                        "atMs": reg.key.0.at_ms,
                        "expiresMs": reg.key.0.at_ms.saturating_add(*ttl),
                        "op": reg.key.2,
                    }))
                })
                .collect();
            let item = json!({
                "id": id,
                "rank": rank,
                "fields": fields,
                "createdBy": cauthor.json(),
                "createdMs": ck.0.at_ms,
                "updatedMs": updated,
                "conflicts": Self::conflicts(acc),
                "comments": comments,
                "claims": claims,
            });
            items.push((rank, id.clone(), item));
        }
        items.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
        let channel: Vec<Value> = self
            .channel
            .iter()
            .map(|(k, (a, t))| json!({"op": k.2, "by": a.json(), "atMs": k.0.at_ms, "text": t}))
            .collect();
        let messages: Vec<Value> = self
            .messages
            .iter()
            .map(|(k, m)| {
                json!({
                    "op": k.2, "by": m.author.json(), "to": m.to, "toChat": m.to_chat, "atMs": k.0.at_ms,
                    "text": m.text, "agent": m.agent,
                })
            })
            .collect();
        let mut milestones: Vec<(&Key, Value)> = self
            .milestones
            .iter()
            .filter_map(|(id, acc)| {
                let (ck, author) = acc.created.as_ref()?;
                let fields: serde_json::Map<String, Value> =
                    acc.fields.iter().map(|(f, (_, v))| (f.clone(), parse(v))).collect();
                let updated = acc.fields.values().map(|(k, _)| k.0.at_ms).fold(ck.0.at_ms, u64::max);
                Some((
                    ck,
                    json!({
                        "id": id,
                        "fields": fields,
                        "createdBy": author.json(),
                        "createdMs": ck.0.at_ms,
                        "updatedMs": updated,
                    }),
                ))
            })
            .collect();
        milestones.sort_by(|a, b| a.0.cmp(b.0));
        let intake: serde_json::Map<String, Value> = self
            .intake
            .iter()
            .map(|(person, r)| {
                (
                    person.clone(),
                    json!({"mode": r.mode, "agent": r.agent, "device": r.device, "atMs": r.key.0.at_ms, "op": r.key.2}),
                )
            })
            .collect();
        json!({
            "items": items.into_iter().map(|(_, _, v)| v).collect::<Vec<_>>(),
            "channel": channel,
            "messages": messages,
            "milestones": milestones.into_iter().map(|(_, v)| v).collect::<Vec<_>>(),
            "intake": intake,
            "memory": self.entries_json(),
        })
    }

    /// The BLAKE3 hash of [`Projection::to_json`]: equal on two devices exactly when they show the same.
    pub fn hash(&self) -> String {
        blake3::hash(&serde_json::to_vec(&self.to_json()).expect("JSON encodes")).to_hex().to_string()
    }

    /// The items an op set may have touched, for the change event.
    pub fn items_of(ops: &[(Op, String)]) -> BTreeSet<String> {
        ops.iter().filter_map(|(op, id)| op.item(id)).collect()
    }
}
