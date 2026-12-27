//! A shared project's membership chain (plan §3, §7.2, §7.6b) and its invites.
//!
//! - **One signer.** Every entry is signed by the owner's person key; the owner's devices that hold
//!   it write the chain. The genesis entry names the project and its owner, and the project's id is
//!   the genesis entry's id, so no one can claim another owner's project.
//! - **A chain, settled by hash.** Each entry names the entry before it. If two of the owner's devices
//!   append at once, the chain forks; at each fork the child with the lower entry id wins, and the
//!   ops that named an entry of the losing branch are validated at that branch's last canonical
//!   ancestor. Entries of a losing branch are kept, so every device holds the same set.
//! - **Entries.** `add {person, name, role}`, `remove {person, heads}`, `role {person, role}`,
//!   `policy {create, agents, arrival, heads}` and `approval {approvers, required, heads}`. A removal
//!   records the heads of the removed person's devices that the owner had seen: an op of theirs past those heads counts only with a clock before the
//!   removal's (that window trusts the member's clock, plan §7.6b). A policy is the owner's intake
//!   policy (plan §3.1) and an approval rule says who approves the project's decisions and memory
//!   entries, and how many approvals make one binding (plan §6.2). Both record every device's head
//!   as a removal does: an op is judged by the rule at the entry it names, or by a later one when it
//!   was written after that one ([`Cutoff`]), so naming an old entry does not bring an old rule back.
//! - **Invites** are tickets signed by the owner's person key: the chain so far (where the invitee's
//!   `add` already is), the invitee, the role, an expiry, the project's git remote and the owner's
//!   devices to reach. A ticket names its invitee, so a ticket that leaks admits no one else.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::net::SocketAddr;

use anyhow::{Result, anyhow, bail};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::hlc::Hlc;
use super::op::H;
use crate::keys::{
    FORMAT_VERSION, check_name, hexb, pk_from_hex, pk_hex, random_bytes, sign, signed_msg, verify,
};

const ENTRY_DOMAIN: &str = "claudio-mesh/project-member";
const ENTRY_ID_DOMAIN: &str = "claudio-mesh/project-member-id";
const TICKET_DOMAIN: &str = "claudio-mesh/project-invite";
pub const TICKET_PREFIX: &str = "claudio-invite:1:";
/// Entries one project's chain holds; far past any team's history of joins and leaves
pub const MAX_ENTRIES: usize = 4096;
/// Entries waiting for the entry before them
const MAX_WAITING: usize = 1024;
/// Entries one merge refuses before it stops looking at the rest of them
pub const MAX_BAD_ENTRIES: usize = 16;
/// A ticket's text, hex of its encoding
pub const MAX_TICKET: usize = 512 * 1024;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Role {
    Owner,
    /// Reads and writes items, comments, posts and messages
    Member,
    /// Reads only
    Viewer,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Owner => "owner",
            Role::Member => "member",
            Role::Viewer => "viewer",
        }
    }

    /// The roles an entry may give: there is one owner, the genesis's
    pub fn parse_given(s: &str) -> Result<Role> {
        match s {
            "member" => Ok(Role::Member),
            "viewer" => Ok(Role::Viewer),
            _ => bail!("a role is member or viewer"),
        }
    }

    pub fn writes(self) -> bool {
        matches!(self, Role::Owner | Role::Member)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub enum MemberBody {
    /// `nonce` makes two projects of one owner with one name two projects
    Genesis {
        name: String,
        owner_name: String,
        nonce: H,
    },
    Add {
        person: H,
        name: String,
        role: Role,
    },
    /// `heads`: the removed person's devices and the last seq of each the owner had seen
    Remove {
        person: H,
        heads: Vec<(H, u64)>,
    },
    Role {
        person: H,
        role: Role,
    },
    // Postcard numbers variants by their place: a new one goes after the last, never between
    /// The owner's intake policy (plan §3.1): who creates items, whether agents do, and whom a new
    /// item without assignees is assigned to. `heads`: every device's last seq the owner had seen,
    /// which says which ops were written before it ([`Cutoff`])
    Policy {
        create: CreateRule,
        agents: bool,
        arrival: Arrival,
        heads: Vec<(H, u64)>,
    },
    /// The owner's approval rule for the project's memory (plan §6.2): who approves a decision or a
    /// memory entry, and how many of them make it binding. `heads` as a policy's
    Approval {
        approvers: CreateRule,
        required: u8,
        heads: Vec<(H, u64)>,
    },
}

/// Who may create items in the project, or approve its memory.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub enum CreateRule {
    /// Every member who writes
    Members,
    Owner,
    /// The owner and these people
    People(Vec<H>),
}

/// Whom an item created without assignees is assigned to when it arrives.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub enum Arrival {
    Nobody,
    /// The person who created it
    Creator,
    /// These people, those of them who are members where the item's op names the chain
    People(Vec<H>),
}

/// People one policy lets create items, or one rule lets approve
pub const MAX_CREATORS: usize = 256;
/// Approvals a rule may ask for before an entry is binding
pub const MAX_REQUIRED: u8 = 16;
/// Devices whose heads one policy or approval rule records
pub const MAX_RULE_HEADS: usize = 1024;
/// Devices whose heads one removal records
const MAX_REMOVAL_HEADS: usize = 256;

impl CreateRule {
    /// Whether this person is among those the rule names; the owner always is.
    pub fn admits(&self, person: &str, owner: &str) -> bool {
        match self {
            CreateRule::Members => true,
            CreateRule::Owner => person == owner,
            CreateRule::People(list) => person == owner || list.iter().any(|p| p.0 == person),
        }
    }

    fn to_json(&self) -> (&'static str, Vec<String>) {
        match self {
            CreateRule::Members => ("members", Vec::new()),
            CreateRule::Owner => ("owner", Vec::new()),
            CreateRule::People(l) => ("people", l.iter().map(|p| p.0.clone()).collect()),
        }
    }
}

/// People a policy or a rule names: valid person keys, bounded, each once.
fn check_people(list: &[H], max: usize, what: &str) -> Result<()> {
    if list.is_empty() || list.len() > max {
        bail!("{what}: 1 to {max} people");
    }
    let mut seen = HashSet::new();
    for p in list {
        pk_from_hex(&p.0)?;
        if !seen.insert(&p.0) {
            bail!("{what}: a person twice");
        }
    }
    Ok(())
}

/// The approval rule in force at one point of the chain (plan §6.2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Approval {
    pub approvers: CreateRule,
    /// How many approvers' approvals make an entry binding, its author's own included
    pub required: u8,
}

impl Default for Approval {
    /// A project's rule until its owner sets one: any member approves, and one approval is enough,
    /// so a member's own decision is binding when they write it
    fn default() -> Self {
        Approval { approvers: CreateRule::Members, required: 1 }
    }
}

impl Approval {
    pub fn check(&self) -> Result<()> {
        if self.required == 0 || self.required > MAX_REQUIRED {
            bail!("required: 1 to {MAX_REQUIRED} approvals");
        }
        if let CreateRule::People(list) = &self.approvers {
            check_people(list, MAX_CREATORS, "approvers")?;
        }
        Ok(())
    }

    pub fn may_approve(&self, person: &str, owner: &str) -> bool {
        self.approvers.admits(person, owner)
    }

    pub fn to_json(&self) -> Value {
        let (approvers, people) = self.approvers.to_json();
        json!({"approvers": approvers, "people": people, "required": self.required})
    }
}

/// The intake policy in force at one point of the chain.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Policy {
    pub create: CreateRule,
    pub agents: bool,
    pub arrival: Arrival,
}

impl Default for Policy {
    /// A project's policy until its owner sets one: what every project did before policies
    fn default() -> Self {
        Policy { create: CreateRule::Members, agents: true, arrival: Arrival::Nobody }
    }
}

impl Policy {
    /// Lists of valid person keys, bounded, each person once.
    pub fn check(&self) -> Result<()> {
        if let CreateRule::People(list) = &self.create {
            check_people(list, MAX_CREATORS, "creators")?;
        }
        if let Arrival::People(list) = &self.arrival {
            check_people(list, super::op::MAX_ASSIGNEES, "arrival")?;
        }
        Ok(())
    }

    /// Whether this person may create items; the owner always may.
    pub fn may_create(&self, person: &str, owner: &str) -> bool {
        self.create.admits(person, owner)
    }

    pub fn to_json(&self) -> Value {
        let ids = |l: &[H]| l.iter().map(|p| p.0.clone()).collect::<Vec<_>>();
        let (create, creators) = self.create.to_json();
        let (arrival, arrival_people) = match &self.arrival {
            Arrival::Nobody => ("nobody", Vec::new()),
            Arrival::Creator => ("creator", Vec::new()),
            Arrival::People(l) => ("people", ids(l)),
        };
        json!({
            "create": create,
            "creators": creators,
            "agents": self.agents,
            "arrival": arrival,
            "arrivalPeople": arrival_people,
        })
    }
}

impl MemberBody {
    pub fn kind(&self) -> &'static str {
        match self {
            MemberBody::Genesis { .. } => "genesis",
            MemberBody::Add { .. } => "member.add",
            MemberBody::Remove { .. } => "member.remove",
            MemberBody::Role { .. } => "member.role",
            MemberBody::Policy { .. } => "project.policy",
            MemberBody::Approval { .. } => "project.approval",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub v: u32,
    /// The owner's person key, the only signer
    pub owner: H,
    pub prev: Option<H>,
    pub at: Hlc,
    pub body: MemberBody,
    #[serde(with = "hexb")]
    pub sig: String,
}

impl Entry {
    pub fn signed(owner: &SecretKey, prev: Option<String>, at: Hlc, body: MemberBody) -> Entry {
        let mut e = Entry {
            v: FORMAT_VERSION,
            owner: H::new(pk_hex(&owner.public())),
            prev: prev.map(H),
            at,
            body,
            sig: String::new(),
        };
        e.sig = sign(owner, ENTRY_DOMAIN, &e);
        e
    }

    pub fn genesis(owner: &SecretKey, name: &str, owner_name: &str, at: Hlc) -> Entry {
        let nonce = H::new(hex::encode(random_bytes::<32>()));
        let body = MemberBody::Genesis { name: name.to_string(), owner_name: owner_name.to_string(), nonce };
        Entry::signed(owner, None, at, body)
    }

    pub fn id(&self) -> String {
        blake3::hash(&signed_msg(ENTRY_ID_DOMAIN, self)).to_hex().to_string()
    }

    /// Shape and the owner's signature.
    pub fn check(&self) -> Result<()> {
        if self.v != FORMAT_VERSION {
            bail!("membership entry of version {}", self.v);
        }
        match (&self.prev, &self.body) {
            (None, MemberBody::Genesis { name, owner_name, nonce }) => {
                check_name(name)?;
                check_name(owner_name)?;
                nonce.check("nonce")?;
            }
            (None, _) => bail!("only the genesis entry has no prev"),
            (Some(_), MemberBody::Genesis { .. }) => bail!("a genesis entry has no prev"),
            (Some(p), body) => {
                p.check("prev")?;
                match body {
                    MemberBody::Add { person, name, role } => {
                        pk_from_hex(&person.0)?;
                        check_name(name)?;
                        if *role == Role::Owner {
                            bail!("a project has one owner");
                        }
                    }
                    MemberBody::Remove { person, heads } => {
                        pk_from_hex(&person.0)?;
                        check_heads(heads, MAX_REMOVAL_HEADS)?;
                    }
                    MemberBody::Role { person, role } => {
                        pk_from_hex(&person.0)?;
                        if *role == Role::Owner {
                            bail!("a project has one owner");
                        }
                    }
                    MemberBody::Policy { create, agents, arrival, heads } => {
                        Policy { create: create.clone(), agents: *agents, arrival: arrival.clone() }
                            .check()?;
                        check_heads(heads, MAX_RULE_HEADS)?;
                    }
                    MemberBody::Approval { approvers, required, heads } => {
                        Approval { approvers: approvers.clone(), required: *required }.check()?;
                        check_heads(heads, MAX_RULE_HEADS)?;
                    }
                    MemberBody::Genesis { .. } => unreachable!(),
                }
                if let MemberBody::Add { person, .. }
                | MemberBody::Remove { person, .. }
                | MemberBody::Role { person, .. } = body
                    && person == &self.owner
                {
                    bail!("the owner's own membership does not change");
                }
            }
        }
        verify(&self.owner.0, ENTRY_DOMAIN, &Entry { sig: String::new(), ..self.clone() }, &self.sig)
    }

    pub fn to_json(&self, id: &str) -> Value {
        let mut out = json!({
            "entry": id,
            "type": self.body.kind(),
            "prev": self.prev.as_ref().map(|p| p.0.clone()),
            "atMs": self.at.at_ms,
        });
        let body = match &self.body {
            MemberBody::Genesis { name, owner_name, .. } => json!({"name": name, "ownerName": owner_name}),
            MemberBody::Add { person, name, role } => {
                json!({"person": person.0, "name": name, "role": role.as_str()})
            }
            MemberBody::Remove { person, heads } => json!({
                "person": person.0,
                "heads": heads_json(heads),
            }),
            MemberBody::Role { person, role } => json!({"person": person.0, "role": role.as_str()}),
            MemberBody::Policy { create, agents, arrival, heads } => {
                let mut j =
                    Policy { create: create.clone(), agents: *agents, arrival: arrival.clone() }.to_json();
                j["heads"] = heads_json(heads);
                j
            }
            MemberBody::Approval { approvers, required, heads } => {
                let mut j = Approval { approvers: approvers.clone(), required: *required }.to_json();
                j["heads"] = heads_json(heads);
                j
            }
        };
        if let (Some(o), Value::Object(b)) = (out.as_object_mut(), body) {
            o.extend(b);
        }
        out
    }
}

/// What happened to one person along the canonical chain.
#[derive(Clone, Debug)]
enum Event {
    Add { pos: usize, name: String, role: Role, at: Hlc },
    Role { pos: usize, role: Role },
    Remove { pos: usize, removal: Cutoff },
}

impl Event {
    fn pos(&self) -> usize {
        match self {
            Event::Add { pos, .. } | Event::Role { pos, .. } | Event::Remove { pos, .. } => *pos,
        }
    }
}

/// Where an entry of the owner's starts to hold for ops that name an entry before it (plan §7.6b): a
/// removal, a policy or an approval rule. The ops the owner had seen when signing it were written
/// before it; so were a bounded number past those heads with a clock before the entry's (writes in
/// flight, a window that trusts the writer's clock). A device the owner never saw gets no window: its
/// person key certifies as many new devices as it likes.
#[derive(Clone, Debug)]
pub struct Cutoff {
    pub at: Hlc,
    pub heads: HashMap<String, u64>,
}

impl Cutoff {
    fn new(at: Hlc, heads: &[(H, u64)]) -> Self {
        Cutoff { at, heads: heads.iter().map(|(d, s)| (d.0.clone(), *s)).collect() }
    }

    /// Whether an op of `device` at `seq`, with clock `at`, was written before the entry.
    pub fn before(&self, device: &str, seq: u64, at: Hlc) -> bool {
        let Some(head) = self.heads.get(device).copied() else { return false };
        seq <= head || (seq <= head.saturating_add(super::projection::MAX_PAST_HEADS) && at < self.at)
    }
}

/// The op a rule of the chain is looked up for: the entry it names, and where its own device stands.
#[derive(Clone, Copy, Debug)]
pub struct Writer<'a> {
    pub device: &'a str,
    pub seq: u64,
    pub at: Hlc,
}

/// The rule in force for an op that names position `pos`: the last rule at or before it, unless a
/// later one already held when the op was written. Without the second half, a member who names an
/// old entry would be judged by a rule the owner has replaced since.
fn in_force<'a, T>(rules: &'a [(usize, T, Cutoff)], pos: usize, w: &Writer<'_>) -> Option<&'a T> {
    rules.iter().rev().find(|(p, _, cut)| *p <= pos || !cut.before(w.device, w.seq, w.at)).map(|(_, r, _)| r)
}

/// Devices' heads as an entry records them: valid device keys, each once, bounded.
fn check_heads(heads: &[(H, u64)], max: usize) -> Result<()> {
    if heads.len() > max {
        bail!("at most {max} devices' heads");
    }
    let mut seen = HashSet::new();
    for (d, _) in heads {
        pk_from_hex(&d.0)?;
        if !seen.insert(&d.0) {
            bail!("a device's head twice");
        }
    }
    Ok(())
}

fn heads_json(heads: &[(H, u64)]) -> Value {
    json!(heads.iter().map(|(d, s)| json!({"device": d.0, "seq": s})).collect::<Vec<_>>())
}

/// A person's standing at one point of the chain.
#[derive(Debug, Default)]
pub struct Standing<'a> {
    /// `None`: not a member there
    pub role: Option<Role>,
    /// The first removal after that point, if any
    pub removal_after: Option<&'a Cutoff>,
}

#[derive(Debug, Default)]
pub struct ChainMerge {
    pub added: Vec<Entry>,
    pub refused: Vec<String>,
    /// The canonical chain is another one now: the projection is rebuilt
    pub changed: bool,
}

#[derive(Clone, Debug)]
pub struct Chain {
    project: String,
    owner: String,
    genesis: Entry,
    entries: HashMap<String, Entry>,
    children: HashMap<String, BTreeSet<String>>,
    canonical: Vec<String>,
    pos: HashMap<String, usize>,
    people: BTreeMap<String, Vec<Event>>,
    /// The policy entries along the canonical chain, by position, with where each starts to hold
    policies: Vec<(usize, Policy, Cutoff)>,
    /// The approval rules along the canonical chain, by position, with where each starts to hold
    approvals: Vec<(usize, Approval, Cutoff)>,
    /// Everyone an `add` entry names, canonical or not: whose devices' ops are taken into the log
    named: HashSet<String>,
    waiting: HashMap<String, Vec<Entry>>,
    waiting_n: usize,
}

impl Chain {
    pub fn from_genesis(genesis: Entry) -> Result<Chain> {
        genesis.check()?;
        if !matches!(genesis.body, MemberBody::Genesis { .. }) {
            bail!("a chain starts with its genesis entry");
        }
        let id = genesis.id();
        let owner = genesis.owner.0.clone();
        let mut c = Chain {
            project: id.clone(),
            owner: owner.clone(),
            genesis: genesis.clone(),
            entries: HashMap::from([(id.clone(), genesis)]),
            children: HashMap::new(),
            canonical: Vec::new(),
            pos: HashMap::new(),
            people: BTreeMap::new(),
            policies: Vec::new(),
            approvals: Vec::new(),
            named: HashSet::from([owner]),
            waiting: HashMap::new(),
            waiting_n: 0,
        };
        c.settle();
        Ok(c)
    }

    pub fn project(&self) -> &str {
        &self.project
    }

    pub fn owner(&self) -> &str {
        &self.owner
    }

    pub fn name(&self) -> &str {
        match &self.genesis.body {
            MemberBody::Genesis { name, .. } => name,
            _ => "",
        }
    }

    pub fn owner_name(&self) -> &str {
        match &self.genesis.body {
            MemberBody::Genesis { owner_name, .. } => owner_name,
            _ => "",
        }
    }

    pub fn head(&self) -> &str {
        self.canonical.last().map(String::as_str).unwrap_or(&self.project)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn contains(&self, id: &str) -> bool {
        self.entries.contains_key(id)
    }

    /// Whether some `add` entry held here names this person (or they own the project).
    pub fn named(&self, person: &str) -> bool {
        self.named.contains(person)
    }

    /// Every person some `add` entry held here names, the owner among them.
    pub fn named_persons(&self) -> impl Iterator<Item = &String> {
        self.named.iter()
    }

    /// Every entry held, parents before children: what is stored and what a peer is sent.
    pub fn entries(&self) -> Vec<Entry> {
        let mut out = Vec::with_capacity(self.entries.len());
        let mut stack = vec![self.project.clone()];
        while let Some(id) = stack.pop() {
            if let Some(e) = self.entries.get(&id) {
                out.push(e.clone());
            }
            if let Some(kids) = self.children.get(&id) {
                stack.extend(kids.iter().rev().cloned());
            }
        }
        out
    }

    /// The canonical chain, genesis first: what an invite carries.
    pub fn canonical_entries(&self) -> Vec<Entry> {
        self.canonical.iter().filter_map(|id| self.entries.get(id).cloned()).collect()
    }

    /// Takes new entries signed by the owner whose parents are known (or arrive in the same call);
    /// the others wait for their parent.
    pub fn merge(&mut self, incoming: impl IntoIterator<Item = Entry>) -> ChainMerge {
        let mut report = ChainMerge::default();
        let before = self.canonical.clone();
        let mut incoming = incoming.into_iter();
        while let Some(e) = incoming.next() {
            let id = e.id();
            if self.entries.contains_key(&id) {
                continue;
            }
            let short = id[..8].to_string();
            // One sender's entries come in one call: past a few forgeries, the rest of what it sent
            // is not worth a signature check each (a frame holds over 20,000 entries)
            if report.refused.len() >= MAX_BAD_ENTRIES {
                report.refused.push(format!("{short}: and {} more, not checked", incoming.count()));
                break;
            }
            if e.owner.0 != self.owner {
                report.refused.push(format!("{short}: not signed by the project's owner"));
                continue;
            }
            if let Err(err) = e.check() {
                report.refused.push(format!("{short}: {err:#}"));
                continue;
            }
            let Some(prev) = e.prev.as_ref().map(|p| p.0.clone()) else {
                report.refused.push(format!("{short}: a second genesis"));
                continue;
            };
            if !self.entries.contains_key(&prev) {
                if self.waiting_n < MAX_WAITING
                    && !self.waiting.get(&prev).is_some_and(|w| w.iter().any(|x| x.id() == id))
                {
                    self.waiting.entry(prev).or_default().push(e);
                    self.waiting_n += 1;
                }
                continue;
            }
            self.insert(e, id, &mut report);
        }
        self.settle();
        report.changed = self.canonical != before;
        report
    }

    fn insert(&mut self, e: Entry, id: String, report: &mut ChainMerge) {
        let mut queue = vec![(e, id)];
        while let Some((e, id)) = queue.pop() {
            if self.entries.contains_key(&id) {
                continue;
            }
            if self.entries.len() >= MAX_ENTRIES {
                report.refused.push(format!("{}: the chain holds {MAX_ENTRIES} entries", &id[..8]));
                continue;
            }
            let prev = e.prev.as_ref().map(|p| p.0.clone()).unwrap_or_default();
            self.children.entry(prev).or_default().insert(id.clone());
            if let MemberBody::Add { person, .. } = &e.body {
                self.named.insert(person.0.clone());
            }
            if let Some(kids) = self.waiting.remove(&id) {
                self.waiting_n -= kids.len();
                queue.extend(kids.into_iter().map(|k| {
                    let kid = k.id();
                    (k, kid)
                }));
            }
            report.added.push(e.clone());
            self.entries.insert(id, e);
        }
    }

    /// Works the canonical chain out again: from the genesis, the child with the lower id at each fork.
    fn settle(&mut self) {
        let mut chain = vec![self.project.clone()];
        while let Some(next) = self.children.get(chain.last().expect("never empty")).and_then(|k| k.first()) {
            chain.push(next.clone());
        }
        self.pos = chain.iter().enumerate().map(|(i, id)| (id.clone(), i)).collect();
        self.people.clear();
        self.policies.clear();
        self.approvals.clear();
        for (pos, id) in chain.iter().enumerate() {
            let Some(e) = self.entries.get(id) else { continue };
            let (person, ev) = match &e.body {
                MemberBody::Genesis { .. } => continue,
                // A policy names people but changes no one's membership
                MemberBody::Policy { create, agents, arrival, heads } => {
                    let policy = Policy { create: create.clone(), agents: *agents, arrival: arrival.clone() };
                    self.policies.push((pos, policy, Cutoff::new(e.at, heads)));
                    continue;
                }
                MemberBody::Approval { approvers, required, heads } => {
                    let rule = Approval { approvers: approvers.clone(), required: *required };
                    self.approvals.push((pos, rule, Cutoff::new(e.at, heads)));
                    continue;
                }
                MemberBody::Add { person, name, role } => {
                    (person, Event::Add { pos, name: name.clone(), role: *role, at: e.at })
                }
                MemberBody::Role { person, role } => (person, Event::Role { pos, role: *role }),
                MemberBody::Remove { person, heads } => {
                    (person, Event::Remove { pos, removal: Cutoff::new(e.at, heads) })
                }
            };
            self.people.entry(person.0.clone()).or_default().push(ev);
        }
        self.canonical = chain;
    }

    /// Where an entry stands on the canonical chain: its own place, or, for an entry of a losing
    /// branch, its last canonical ancestor's. `None` for an entry not held.
    pub fn position_of(&self, id: &str) -> Option<usize> {
        let mut cur = id;
        loop {
            if let Some(p) = self.pos.get(cur) {
                return Some(*p);
            }
            cur = self.entries.get(cur)?.prev.as_ref().map(|p| p.0.as_str())?;
        }
    }

    pub fn standing(&self, person: &str, pos: usize) -> Standing<'_> {
        if person == self.owner {
            return Standing { role: Some(Role::Owner), removal_after: None };
        }
        let mut st = Standing::default();
        for ev in self.people.get(person).into_iter().flatten() {
            if ev.pos() <= pos {
                match ev {
                    Event::Add { role, .. } => st.role = Some(*role),
                    Event::Role { role, .. } if st.role.is_some() => st.role = Some(*role),
                    Event::Role { .. } => {}
                    Event::Remove { .. } => st.role = None,
                }
            } else if let Event::Remove { removal, .. } = ev
                && st.removal_after.is_none()
            {
                st.removal_after = Some(removal);
            }
        }
        st
    }

    /// The intake policy at one point of the canonical chain: the last policy entry at or before it.
    pub fn policy_at(&self, pos: usize) -> Policy {
        let i = self.policies.partition_point(|(p, _, _)| *p <= pos);
        i.checked_sub(1).and_then(|i| self.policies.get(i)).map(|(_, p, _)| p.clone()).unwrap_or_default()
    }

    /// The intake policy an op that names `pos` is judged by ([`in_force`]).
    pub fn policy_for(&self, pos: usize, w: &Writer<'_>) -> Policy {
        in_force(&self.policies, pos, w).cloned().unwrap_or_default()
    }

    /// The intake policy at the head.
    pub fn policy_now(&self) -> Policy {
        self.policy_at(self.canonical.len().saturating_sub(1))
    }

    /// The approval rule at one point of the canonical chain: the last rule at or before it.
    pub fn approval_at(&self, pos: usize) -> Approval {
        let i = self.approvals.partition_point(|(p, _, _)| *p <= pos);
        i.checked_sub(1).and_then(|i| self.approvals.get(i)).map(|(_, a, _)| a.clone()).unwrap_or_default()
    }

    /// The approval rule an op that names `pos` is judged by ([`in_force`]).
    pub fn approval_for(&self, pos: usize, w: &Writer<'_>) -> Approval {
        in_force(&self.approvals, pos, w).cloned().unwrap_or_default()
    }

    /// The approval rule at the head.
    pub fn approval_now(&self) -> Approval {
        self.approval_at(self.canonical.len().saturating_sub(1))
    }

    /// The person's role at the head; `None` when not a member now.
    pub fn role_now(&self, person: &str) -> Option<Role> {
        self.standing(person, self.canonical.len().saturating_sub(1)).role
    }

    /// How many people a rule lets approve at the head: the owner and the members it admits, never a
    /// viewer, who writes nothing.
    pub fn approvers_now(&self, rule: &Approval) -> usize {
        let head = self.canonical.len().saturating_sub(1);
        let members = self
            .people
            .keys()
            .filter(|p| p.as_str() != self.owner)
            .filter(|p| self.standing(p, head).role == Some(Role::Member))
            .filter(|p| rule.may_approve(p, &self.owner))
            .count();
        members + 1
    }

    /// Everyone who is or was a member along the canonical chain, as `project.members` shows them.
    pub fn members_json(&self) -> Vec<Value> {
        let mut out = vec![json!({
            "person": self.owner,
            "name": self.owner_name(),
            "role": "owner",
            "addedMs": self.genesis.at.at_ms,
            "removedMs": null,
        })];
        let head = self.canonical.len().saturating_sub(1);
        for (person, events) in &self.people {
            let mut name = String::new();
            let mut added = None;
            let mut removed = None;
            for ev in events {
                match ev {
                    Event::Add { name: n, at, .. } => {
                        name = n.clone();
                        added = Some(at.at_ms);
                        removed = None;
                    }
                    Event::Remove { removal, .. } => removed = Some(removal.at.at_ms),
                    Event::Role { .. } => {}
                }
            }
            let Some(added) = added else { continue };
            let role = self.standing(person, head).role;
            out.push(json!({
                "person": person,
                "name": name,
                "role": role.map(Role::as_str),
                "addedMs": added,
                "removedMs": removed,
            }));
        }
        out
    }

    /// Entries held off the canonical chain (the losers of forks).
    pub fn off_chain(&self) -> usize {
        self.entries.len() - self.canonical.len()
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct TicketPeer {
    pub device: H,
    pub addrs: Vec<SocketAddr>,
    pub relay: Option<String>,
}

/// An invite: signed by the owner's person key, for one person.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Ticket {
    pub v: u32,
    /// The canonical chain when it was made, genesis first; the invitee's `add` is in it
    pub chain: Vec<Entry>,
    pub invitee: H,
    pub role: Role,
    /// The project's git remote, where the refs of the members' logs live
    pub remote: Option<String>,
    /// Devices of the owner to reach for the log
    pub peers: Vec<TicketPeer>,
    pub issued_ms: u64,
    pub expires_ms: u64,
    #[serde(with = "hexb")]
    pub sig: String,
}

/// What a ticket that checked out says.
#[derive(Debug)]
pub struct Opened {
    pub ticket: Ticket,
    pub chain: Chain,
}

impl Ticket {
    pub fn sign(mut self, owner: &SecretKey) -> Ticket {
        self.sig = String::new();
        self.sig = sign(owner, TICKET_DOMAIN, &self);
        self
    }

    pub fn encode(&self) -> String {
        TICKET_PREFIX.to_string()
            + &hex::encode(postcard::to_allocvec(self).expect("postcard encodes a ticket"))
    }

    /// Decodes and checks a ticket: the owner's signature, the chain it carries, and that the
    /// invitee is a member with the ticket's role at that chain's head. The expiry and who reads it
    /// are the caller's to check.
    pub fn open(text: &str) -> Result<Opened> {
        let text = text.trim();
        let hex_part =
            text.strip_prefix(TICKET_PREFIX).ok_or_else(|| anyhow!("not an invite of this version"))?;
        if hex_part.len() > MAX_TICKET {
            bail!("an invite of over {MAX_TICKET} characters");
        }
        let bytes = hex::decode(hex_part).map_err(|_| anyhow!("an invite is hex after its prefix"))?;
        let ticket: Ticket = postcard::from_bytes(&bytes).map_err(|e| anyhow!("not an invite: {e}"))?;
        if ticket.v != FORMAT_VERSION {
            bail!("an invite of version {}", ticket.v);
        }
        let genesis = ticket.chain.first().cloned().ok_or_else(|| anyhow!("an invite carries its chain"))?;
        let mut chain = Chain::from_genesis(genesis)?;
        verify(chain.owner(), TICKET_DOMAIN, &Ticket { sig: String::new(), ..ticket.clone() }, &ticket.sig)
            .map_err(|_| anyhow!("the invite is not signed by the project's owner"))?;
        let m = chain.merge(ticket.chain[1..].iter().cloned());
        if let Some(r) = m.refused.first() {
            bail!("the invite's chain has a bad entry: {r}");
        }
        if chain.len() != ticket.chain.len() {
            bail!("the invite's chain is not whole");
        }
        pk_from_hex(&ticket.invitee.0)?;
        if chain.role_now(&ticket.invitee.0) != Some(ticket.role) {
            bail!("the invite's chain does not make its invitee a {}", ticket.role.as_str());
        }
        Ok(Opened { ticket, chain })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(sk: &SecretKey) -> H {
        H::new(pk_hex(&sk.public()))
    }

    #[test]
    fn the_chain_follows_adds_roles_and_removals() {
        let owner = SecretKey::generate();
        let (ana, bea) = (SecretKey::generate(), SecretKey::generate());
        let g = Entry::genesis(&owner, "Board", "Jose", Hlc::new(1, 0));
        let mut c = Chain::from_genesis(g.clone()).unwrap();
        assert_eq!(c.project(), g.id());
        let add_ana = Entry::signed(
            &owner,
            Some(c.head().into()),
            Hlc::new(2, 0),
            MemberBody::Add { person: h(&ana), name: "Ana".into(), role: Role::Member },
        );
        let add_bea = Entry::signed(
            &owner,
            Some(add_ana.id()),
            Hlc::new(3, 0),
            MemberBody::Add { person: h(&bea), name: "Bea".into(), role: Role::Viewer },
        );
        let rm_ana = Entry::signed(
            &owner,
            Some(add_bea.id()),
            Hlc::new(4, 0),
            MemberBody::Remove { person: h(&ana), heads: vec![] },
        );
        // Children before parents: they wait, then join
        let m = c.merge([rm_ana.clone(), add_bea.clone(), add_ana.clone()]);
        assert!(m.refused.is_empty(), "{:?}", m.refused);
        assert!(m.changed);
        assert_eq!(c.head(), rm_ana.id());
        assert_eq!(c.standing(&h(&ana).0, 1).role, Some(Role::Member));
        assert!(c.standing(&h(&ana).0, 1).removal_after.is_some());
        assert_eq!(c.role_now(&h(&ana).0), None);
        assert_eq!(c.role_now(&h(&bea).0), Some(Role::Viewer));
        assert_eq!(c.role_now(&pk_hex(&owner.public())), Some(Role::Owner));
        assert!(c.named(&h(&ana).0));

        // Another person's key, a second genesis, and an owner entry about the owner are refused
        let stranger = SecretKey::generate();
        let forged = Entry::signed(
            &stranger,
            Some(c.head().into()),
            Hlc::new(5, 0),
            MemberBody::Add { person: h(&stranger), name: "X".into(), role: Role::Member },
        );
        let self_remove = Entry::signed(
            &owner,
            Some(c.head().into()),
            Hlc::new(5, 0),
            MemberBody::Remove { person: h(&owner), heads: vec![] },
        );
        let m = c.merge([forged, Entry::genesis(&owner, "Other", "Jose", Hlc::new(5, 0)), self_remove]);
        assert_eq!(m.refused.len(), 3, "{:?}", m.refused);
    }

    #[test]
    fn a_fork_is_settled_by_the_lower_entry_id_whatever_the_order() {
        let owner = SecretKey::generate();
        let g = Entry::genesis(&owner, "Board", "Jose", Hlc::new(1, 0));
        let people: Vec<SecretKey> = (0..4).map(|_| SecretKey::generate()).collect();
        let a = Entry::signed(
            &owner,
            Some(g.id()),
            Hlc::new(2, 0),
            MemberBody::Add { person: h(&people[0]), name: "A".into(), role: Role::Member },
        );
        let b = Entry::signed(
            &owner,
            Some(g.id()),
            Hlc::new(2, 1),
            MemberBody::Add { person: h(&people[1]), name: "B".into(), role: Role::Member },
        );
        let b2 = Entry::signed(
            &owner,
            Some(b.id()),
            Hlc::new(3, 0),
            MemberBody::Add { person: h(&people[2]), name: "C".into(), role: Role::Member },
        );
        let winner = if a.id() < b.id() { a.id() } else { b.id() };
        let mut x = Chain::from_genesis(g.clone()).unwrap();
        x.merge([a.clone(), b.clone(), b2.clone()]);
        let mut y = Chain::from_genesis(g.clone()).unwrap();
        y.merge([b2.clone()]);
        y.merge([b.clone()]);
        y.merge([a.clone()]);
        assert_eq!(x.head(), y.head());
        assert_eq!(x.canonical_entries()[1].id(), winner);
        assert_eq!(x.entries().len(), 4);
        assert_eq!(x.off_chain(), if winner == a.id() { 2 } else { 1 });
        // An entry of the losing branch stands at its last canonical ancestor
        if winner == a.id() {
            assert_eq!(x.position_of(&b2.id()), Some(0));
            assert!(!x.named(&h(&people[3]).0));
            assert!(x.named(&h(&people[2]).0));
        }
    }

    #[test]
    fn a_flood_of_forged_entries_costs_a_few_signature_checks() {
        let owner = SecretKey::generate();
        let forger = SecretKey::generate();
        let g = Entry::genesis(&owner, "Board", "Jose", Hlc::new(1, 0));
        let mut c = Chain::from_genesis(g.clone()).unwrap();
        // Entries that claim the owner and carry another key's signature: each costs a check
        let forged: Vec<Entry> = (0..2_000)
            .map(|i| {
                let mut e = Entry::signed(
                    &forger,
                    Some(g.id()),
                    Hlc::new(2 + i, 0),
                    MemberBody::Add { person: h(&forger), name: "Eve".into(), role: Role::Member },
                );
                e.owner = h(&owner);
                e
            })
            .collect();
        let t = std::time::Instant::now();
        let m = c.merge(forged);
        let took = t.elapsed();
        assert!(m.added.is_empty());
        assert_eq!(m.refused.len(), MAX_BAD_ENTRIES + 1, "{:?}", m.refused.last());
        assert!(m.refused.last().unwrap().contains("not checked"), "{:?}", m.refused.last());
        assert_eq!(c.len(), 1);
        // A real entry in a call of its own still goes in
        let add = Entry::signed(
            &owner,
            Some(g.id()),
            Hlc::new(3, 0),
            MemberBody::Add { person: h(&forger), name: "Eve".into(), role: Role::Member },
        );
        assert!(c.merge([add]).refused.is_empty());
        assert_eq!(c.len(), 2);
        eprintln!("TIMING forged-entries-2000 {:.1}", took.as_secs_f64() * 1000.0);
    }

    #[test]
    fn a_ticket_opens_only_whole_and_signed_by_the_owner() {
        let owner = SecretKey::generate();
        let guest = SecretKey::generate();
        let g = Entry::genesis(&owner, "Board", "Jose", Hlc::new(1, 0));
        let add = Entry::signed(
            &owner,
            Some(g.id()),
            Hlc::new(2, 0),
            MemberBody::Add { person: h(&guest), name: "Guest".into(), role: Role::Member },
        );
        let t = Ticket {
            v: FORMAT_VERSION,
            chain: vec![g.clone(), add.clone()],
            invitee: h(&guest),
            role: Role::Member,
            remote: Some("file:///tmp/x.git".into()),
            peers: vec![],
            issued_ms: 1,
            expires_ms: 2,
            sig: String::new(),
        }
        .sign(&owner);
        let opened = Ticket::open(&t.encode()).unwrap();
        assert_eq!(opened.chain.head(), add.id());
        // Signed by someone else
        let forged = t.clone().sign(&guest);
        assert!(Ticket::open(&forged.encode()).is_err());
        // A role the chain does not give
        let viewer = Ticket { role: Role::Viewer, ..t.clone() }.sign(&owner);
        assert!(Ticket::open(&viewer.encode()).is_err());
        // The chain cut short of the invitee's add
        let short = Ticket { chain: vec![g], ..t.clone() }.sign(&owner);
        assert!(Ticket::open(&short.encode()).is_err());
        assert!(Ticket::open("claudio-invite:1:zz").is_err());
    }

    fn policy(owner: &SecretKey, prev: &str, at: u64, create: CreateRule, arrival: Arrival) -> Entry {
        Entry::signed(
            owner,
            Some(prev.into()),
            Hlc::new(at, 0),
            MemberBody::Policy { create, agents: false, arrival, heads: Vec::new() },
        )
    }

    #[test]
    fn a_policy_holds_from_its_place_on_the_chain_and_travels_in_a_ticket() {
        let owner = SecretKey::generate();
        let (ana, bea) = (SecretKey::generate(), SecretKey::generate());
        let g = Entry::genesis(&owner, "Board", "Jose", Hlc::new(1, 0));
        let add = Entry::signed(
            &owner,
            Some(g.id()),
            Hlc::new(2, 0),
            MemberBody::Add { person: h(&ana), name: "Ana".into(), role: Role::Member },
        );
        let p1 = policy(&owner, &add.id(), 3, CreateRule::Owner, Arrival::Creator);
        let add_bea = Entry::signed(
            &owner,
            Some(p1.id()),
            Hlc::new(4, 0),
            MemberBody::Add { person: h(&bea), name: "Bea".into(), role: Role::Viewer },
        );
        let p2 = policy(
            &owner,
            &add_bea.id(),
            5,
            CreateRule::People(vec![h(&ana)]),
            Arrival::People(vec![h(&bea)]),
        );
        let mut c = Chain::from_genesis(g.clone()).unwrap();
        let m = c.merge([p2.clone(), add_bea.clone(), p1.clone(), add.clone()]);
        assert!(m.refused.is_empty(), "{:?}", m.refused);
        assert_eq!(c.policy_at(0), Policy::default());
        assert_eq!(c.policy_at(1), Policy::default());
        assert_eq!(c.policy_at(2).create, CreateRule::Owner);
        assert_eq!(c.policy_at(3).arrival, Arrival::Creator);
        assert_eq!(c.policy_now().create, CreateRule::People(vec![h(&ana)]));
        assert!(!c.policy_now().agents);
        // A policy changes no one's membership
        assert_eq!(c.role_now(&h(&ana).0), Some(Role::Member));
        assert_eq!(c.members_json().len(), 3);
        let j = p2.to_json(&p2.id());
        assert_eq!(j["type"], json!("project.policy"));
        assert_eq!(j["create"], json!("people"));
        assert_eq!(j["creators"], json!([h(&ana).0]));
        assert_eq!(j["agents"], json!(false));
        assert_eq!(j["arrival"], json!("people"));
        assert_eq!(j["arrivalPeople"], json!([h(&bea).0]));

        // Bad lists are refused, signed by the owner or not
        let next = c.head().to_string();
        let empty = policy(&owner, &next, 6, CreateRule::People(vec![]), Arrival::Nobody);
        let twice = policy(&owner, &next, 6, CreateRule::Members, Arrival::People(vec![h(&ana), h(&ana)]));
        let many = policy(&owner, &next, 6, CreateRule::Members, Arrival::People(vec![h(&ana); 33]));
        let junk = policy(&owner, &next, 6, CreateRule::People(vec![H::new("abcd")]), Arrival::Nobody);
        for bad in [empty, twice, many, junk] {
            assert!(bad.check().is_err(), "{:?}", bad.body);
        }

        // An invite carries the canonical chain, its policies too
        let t = Ticket {
            v: FORMAT_VERSION,
            chain: c.canonical_entries(),
            invitee: h(&bea),
            role: Role::Viewer,
            remote: None,
            peers: vec![],
            issued_ms: 1,
            expires_ms: 2,
            sig: String::new(),
        }
        .sign(&owner);
        let opened = Ticket::open(&t.encode()).unwrap();
        assert_eq!(opened.chain.policy_now(), c.policy_now());
        assert_eq!(opened.chain.policy_at(2), c.policy_at(2));
    }

    /// A `member.role` entry encoded before policies were added to [`MemberBody`]: person key `[8; 32]`
    const OLD_ROLE: &str = "01201398f62c6d1a457c51ba6a4b5f3dbd2f69fca93216218dc8997e416bd17d93ca0120dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd81d095ffbc31000320ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c01404b418c57bc73975c9994fc1af144e5f77686af78ddd95110e658c9ee2bd0cec193a4c7bc3a7c55903307c696369c7b4d89679e7e070c13394a92498cbab59c04";
    const OLD_ROLE_ID: &str = "dc6f63121d23db5efa8ffa38acf5cb97779ced1f95d960669d3ba792dc4d0c63";

    #[test]
    fn an_entry_encoded_before_policies_decodes_with_the_same_id() {
        let bytes = hex::decode(OLD_ROLE).unwrap();
        let e: Entry = postcard::from_bytes(&bytes).unwrap();
        assert!(matches!(e.body, MemberBody::Role { role: Role::Member, .. }));
        assert_eq!(e.id(), OLD_ROLE_ID);
        e.check().unwrap();
        assert_eq!(postcard::to_allocvec(&e).unwrap(), bytes);
    }
}
