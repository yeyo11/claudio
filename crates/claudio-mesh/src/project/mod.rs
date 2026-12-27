//! Shared projects (plan §3, §7.2, §7.6b, §7.6c "Op log"): a membership chain signed by the owner,
//! one signed op log per device and project, and the deterministic projection of both into items,
//! the channel and messages. `docs/mesh-projects.md` describes the format and the rules.
//!
//! This module holds the data and its checks; moving ops between devices (iroh, git refs) builds on
//! [`Project::ingest`], [`Project::merge_entries`], [`Project::heads`] and [`Project::missing_for`].

pub mod git;
pub mod hlc;
pub mod live;
pub mod members;
pub mod op;
pub mod projection;
pub mod rank;
pub mod refs;
pub mod revocation;
pub mod seal;
pub mod store;
pub mod sync;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

use iroh::SecretKey;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use self::hlc::Hlc;
use self::members::{
    Approval, Arrival, Chain, CreateRule, Entry, MemberBody, Policy, Role, Ticket, TicketPeer,
};
use self::op::{
    Body, H, Op, RunCheck, check_entry_value, check_field, check_intake, check_milestone_value, check_status,
    check_value, linked, verify_run,
};
use self::projection::{Projection, Verdict, verdict};
use self::revocation::{Record, Revocations};
use self::store::{Disk, Meta};
use crate::daemon::RpcError;
use crate::keys::{DeviceCert, FORMAT_VERSION, check_name, now_ms, pk_from_hex};
use crate::writer::{Writer, Written};

/// The reason a method answers when it passed every check and must now sign with the person key,
/// which only a confirmation opens. It never leaves the daemon: the daemon turns it into a pending
/// signature (`crate::signing`) and calls the method again with the key once the person confirmed.
pub const NEEDS_PERSON_KEY: &str = "needs-person-key";

fn needs_person_key() -> RpcError {
    RpcError::app(NEEDS_PERSON_KEY, "signing this takes the person key, opened only by a confirmation")
}

/// Ops held back for an earlier op of their device, or for their person's `add` entry
pub const MAX_PENDING: usize = 8192;
/// What those ops may take in memory together ([`Op::weight`]): a peer that sends ops which can
/// never join (a stranger's, a gap that is never filled) fills this, not the daemon's memory
pub const MAX_PENDING_BYTES: usize = 64 << 20;
/// An op whose clock is further ahead of this device's wall clock is not taken yet. A device's
/// clock never runs more than [`hlc::MAX_DRIFT_MS`] ahead of its own wall clock, so this leaves
/// minutes for the skew between two devices; an op far in the future would otherwise win every
/// last-writer-wins field it touches for good, over the owner too and past its author's removal.
/// It is taken once the time comes, when it is offered again (a catch-up, the next refs round).
pub const MAX_FUTURE_MS: u64 = 10 * 60 * 1000;
/// Requests in one `project.append`
pub const MAX_APPEND: usize = 1024;
/// A claim's time to live when the caller names none
pub const DEFAULT_CLAIM_TTL_MS: u64 = 15 * 60 * 1000;
/// An invite's life when the caller names none, and the longest one
pub const DEFAULT_INVITE_TTL_MS: u64 = 7 * 24 * 3600 * 1000;
pub const MAX_INVITE_TTL_MS: u64 = 30 * 24 * 3600 * 1000;

/// This device as the project methods need it, taken apart from the daemon's locks.
pub struct Me {
    pub device_sk: SecretKey,
    pub device: String,
    pub cert: DeviceCert,
    pub person: String,
    pub person_name: Option<String>,
    /// Whether this device holds the person key, sealed: what the checks before signing ask
    pub holds_person_key: bool,
    /// The person key itself, opened only for a request the person confirmed on this device
    /// (`crate::signing`); `None` otherwise, and a method that must sign with it answers
    /// [`NEEDS_PERSON_KEY`] once every check passed, so the daemon asks for the confirmation
    pub person_sk: Option<SecretKey>,
    /// This person's devices and where they were last reachable, for an invite
    pub peers: Vec<TicketPeer>,
}

/// One device's log for one project, in seq order.
#[derive(Clone, Debug)]
struct DevLog {
    person: String,
    ops: Vec<Op>,
    ids: Vec<String>,
}

/// What taking ops or entries did.
#[derive(Debug, Default)]
pub struct Ingest {
    /// Ops new here, in the order taken: what live sync passes on
    pub added: Vec<Op>,
    /// Membership entries new here
    pub entries: Vec<Entry>,
    pub refused: Vec<String>,
    /// A run did not check out by its head and its ops were checked one by one: a peer that makes
    /// this happen is one to rate-limit
    pub fallback: bool,
    /// Items the new ops touched
    pub items: BTreeSet<String>,
    /// The membership chain changed and the projection was worked out again from every op
    pub rebuilt: bool,
}

impl Ingest {
    pub fn changed(&self) -> bool {
        !self.added.is_empty() || !self.entries.is_empty()
    }
}

#[derive(Clone, Debug)]
pub struct Project {
    id: String,
    pub meta: Meta,
    chain: Chain,
    logs: BTreeMap<String, DevLog>,
    index: HashSet<String>,
    pending: BTreeMap<(String, u64), Op>,
    /// The ops in `pending`, by [`Op::weight`]
    pending_bytes: usize,
    proj: Projection,
    disk: Option<Disk>,
    /// While a `project.append` runs: what it writes, held for one write at its end
    held: Option<Held>,
    /// Members' device revocations held for this project, and the cut each revoked device gets
    revocations: Revocations,
    /// Whether this device has caught up with the project since it joined it or this daemon started:
    /// it held every op a live peer announced, or read every device ref of the remote. Until then it
    /// gives no head of its own for a revoked device ([`Self::my_revocation`])
    caught_up: bool,
    /// Per peer, the heads its summary announced that this device did not hold yet
    behind: BTreeMap<String, BTreeMap<String, u64>>,
}

/// Peers whose announced heads are remembered until this device catches up with one of them
const MAX_BEHIND: usize = 64;

/// The writes of one `project.append`. Spike S2 measured 1,000 ops at 3.4–5.2 s (plan §7.6d): one
/// write and sync to disk, and one signature check, per op. This device's own ops still join the
/// log one at a time, so each request is checked against the ones before it, but their run is
/// checked once, by its head's signature, and every op is written in one go at the end.
#[derive(Clone, Debug, Default)]
struct Held {
    /// The device whose run is checked at the end rather than op by op: this one
    own: String,
    /// The last op id of its log before the call
    own_prev: Option<String>,
    /// Per device, the ops to write
    writes: BTreeMap<String, Vec<Op>>,
}

fn rpc_err(reason: &'static str) -> impl Fn(anyhow::Error) -> RpcError {
    move |e| RpcError::app(reason, format!("{e:#}"))
}

/// A 32-byte id given over the RPC: 64 hex digits, any case.
fn id_param(s: &str, what: &str) -> Result<String, RpcError> {
    let s = s.trim().to_ascii_lowercase();
    if s.len() != 64 || hex::decode(&s).is_err() {
        return Err(RpcError::params(format!("{what}: 64 hex digits")));
    }
    Ok(s)
}

impl Project {
    /// A project in memory only (tests), or on disk when `disk` is given.
    pub fn new(chain: Chain, meta: Meta, disk: Option<Disk>) -> Project {
        Project {
            id: chain.project().to_string(),
            meta,
            chain,
            logs: BTreeMap::new(),
            index: HashSet::new(),
            pending: BTreeMap::new(),
            pending_bytes: 0,
            proj: Projection::default(),
            disk,
            held: None,
            revocations: Revocations::default(),
            caught_up: false,
            behind: BTreeMap::new(),
        }
    }

    /// Reads a project's files back, every op through the same checks as a peer's.
    pub fn load(data_dir: &Path, id: &str) -> anyhow::Result<Project> {
        Self::load_with(data_dir, id, Writer::inline())
    }

    /// [`Self::load`], the project's later writes going through `writer`.
    pub fn load_with(data_dir: &Path, id: &str, writer: Writer) -> anyhow::Result<Project> {
        let disk = Disk::at(data_dir, id, writer)?;
        let mut entries = disk.load_entries()?.into_iter();
        let genesis = entries.next().ok_or_else(|| anyhow::anyhow!("no membership chain"))?;
        let mut chain = Chain::from_genesis(genesis)?;
        if chain.project() != id {
            anyhow::bail!("the chain is another project's");
        }
        chain.merge(entries);
        let meta = disk.load_meta()?;
        let mut p = Project::new(chain, meta, None);
        // The revocations first, so the ops below are judged under them at once
        let stored = disk.load_revocations()?;
        if !stored.is_empty() {
            let t = p.revocations.take(id, stored, |person| p.chain.named(person));
            for r in t.refused {
                eprintln!("claudio-mesh: project {}: a stored revocation refused: {r}", &id[..8]);
            }
        }
        for file in disk.load_ops()? {
            let Some(device) = file.first().map(|o| o.device.0.clone()) else { continue };
            let n = file.len();
            // What this device stored was taken once: a wall clock set back since must not cut it
            let r = p.ingest_with(file, None);
            let held = p.logs.get(&device).map_or(0, |l| l.ops.len());
            // What did not check out leaves the file; what waits (for an entry the chain lost, say)
            // stays in memory and is written again once taken
            if held != n || !r.refused.is_empty() {
                eprintln!(
                    "claudio-mesh: project {}: kept {held} of {n} stored ops of {}",
                    &id[..8],
                    &device[..8]
                );
                let ops = p.logs.get(&device).map(|l| l.ops.clone()).unwrap_or_default();
                disk.rewrite_ops(&device, &ops)?;
            }
        }
        p.disk = Some(disk);
        Ok(p)
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn chain(&self) -> &Chain {
        &self.chain
    }

    pub fn projection(&self) -> &Projection {
        &self.proj
    }

    fn persist_meta(&self) {
        if let Some(d) = &self.disk
            && let Err(e) = d.save_meta(&self.meta)
        {
            eprintln!("claudio-mesh: could not save project {}: {e:#}", &self.id[..8]);
        }
    }

    /// Per device, the highest seq held and that op's id.
    pub fn heads(&self) -> BTreeMap<String, (u64, String)> {
        self.logs
            .iter()
            .filter_map(|(d, l)| Some((d.clone(), (l.ops.len() as u64, l.ids.last()?.clone()))))
            .collect()
    }

    pub fn heads_json(&self) -> Value {
        Value::Object(
            self.heads().into_iter().map(|(d, (seq, op))| (d, json!({"seq": seq, "op": op}))).collect(),
        )
    }

    pub fn hash(&self) -> String {
        self.proj.hash()
    }

    pub fn len(&self) -> usize {
        self.index.len()
    }

    pub fn is_empty(&self) -> bool {
        self.index.is_empty()
    }

    /// The ops a peer that holds `theirs` (seq per device) lacks, each device's in seq order.
    pub fn missing_for(&self, theirs: &BTreeMap<String, u64>) -> Vec<Op> {
        let mut out = Vec::new();
        for (d, l) in &self.logs {
            let from = theirs.get(d).copied().unwrap_or(0) as usize;
            out.extend(l.ops.iter().skip(from).cloned());
        }
        out
    }

    /// Whether an op of this device and seq needs no other look: its seq is held (this op, or
    /// another one, which it can never replace). What a refs round asks before it marks a commit
    /// read, so an op that waits or was turned away for now is read again in the next round.
    pub fn holds_seq(&self, device: &str, seq: u64) -> bool {
        self.logs.get(device).is_some_and(|l| seq <= l.ops.len() as u64)
    }

    /// Every membership entry held, parents first.
    pub fn entries(&self) -> Vec<Entry> {
        self.chain.entries()
    }

    /// Every device with a log here: its id, its person, and the certificate its first op carries.
    pub fn devices(&self) -> Vec<(String, String, Option<DeviceCert>)> {
        self.logs
            .iter()
            .map(|(d, l)| {
                let cert = match l.ops.first().map(|o| &o.body) {
                    Some(Body::Device { cert }) => Some(cert.clone()),
                    _ => None,
                };
                (d.clone(), l.person.clone(), cert)
            })
            .collect()
    }

    /// One device's ops after `after_seq`, in seq order.
    pub fn ops_of(&self, device: &str, after_seq: u64) -> Vec<Op> {
        self.logs
            .get(device)
            .map(|l| l.ops.iter().skip(after_seq as usize).cloned().collect())
            .unwrap_or_default()
    }

    /// Takes ops from anywhere (a peer, a ref, the disk): new, well-formed ops of this project whose
    /// device's earlier ops are held, whose person some `add` entry names, and whose run checks out.
    /// The others wait (bounded) or are refused.
    pub fn ingest(&mut self, ops: Vec<Op>) -> Ingest {
        self.ingest_with(ops, Some(now_ms()))
    }

    /// [`Self::ingest`], with `now` the wall clock that ops from the future are judged against
    /// (`None`: they are not, for ops read back from this device's own files).
    pub fn ingest_with(&mut self, ops: Vec<Op>, now: Option<u64>) -> Ingest {
        let mut rep = Ingest::default();
        // In slices, so a long log sent in order never fills the waiting room: each slice's runs
        // join the log before the next slice waits
        let mut ops = ops.into_iter().peekable();
        while ops.peek().is_some() {
            let slice: Vec<Op> = ops.by_ref().take(MAX_PENDING / 2).collect();
            self.ingest_slice(slice, now, &mut rep);
        }
        if !self.caught_up && !rep.added.is_empty() && self.behind.values().any(|t| self.covers(t)) {
            self.mark_caught_up();
        }
        rep
    }

    /// Whether this device holds every op of `theirs` (seq per device).
    fn covers(&self, theirs: &BTreeMap<String, u64>) -> bool {
        theirs.iter().all(|(d, seq)| self.holds_seq(d, *seq))
    }

    /// A live peer's summary: the heads it holds. This device has caught up once it holds them all,
    /// now or when the ops it lacked are taken.
    pub fn peer_heads(&mut self, peer: &str, theirs: &BTreeMap<String, u64>) {
        if self.caught_up {
            return;
        }
        if self.covers(theirs) {
            self.mark_caught_up();
        } else if self.behind.len() < MAX_BEHIND || self.behind.contains_key(peer) {
            self.behind.insert(peer.to_string(), theirs.clone());
        }
    }

    /// This device has caught up with the project (a peer's summary covered, a refs round that read
    /// every device ref to its tip, or a project it has just created).
    pub fn mark_caught_up(&mut self) {
        self.caught_up = true;
        self.behind.clear();
    }

    pub fn caught_up(&self) -> bool {
        self.caught_up
    }

    fn ingest_slice(&mut self, mut ops: Vec<Op>, now: Option<u64>, rep: &mut Ingest) {
        // Each device's ops in seq order, so a log that arrives whole joins in order (below)
        ops.sort_by(|a, b| (&a.device, a.seq).cmp(&(&b.device, b.seq)));
        // Per device, the seq that extends what is held and what waits without a gap
        let mut next: HashMap<String, u64> = HashMap::new();
        for op in ops {
            let short = op.device.0.get(..8).unwrap_or("?").to_string();
            if op.project.0 != self.id {
                rep.refused.push(format!("{short}#{}: another project's op", op.seq));
                continue;
            }
            if let Err(e) = op.check_shape() {
                rep.refused.push(format!("{short}#{}: {e:#}", op.seq));
                continue;
            }
            if let Some(l) = self.logs.get(&op.device.0)
                && op.seq <= l.ops.len() as u64
            {
                if l.ids[op.seq as usize - 1] != op.id() {
                    rep.refused.push(format!("{short}#{}: another op holds this seq", op.seq));
                }
                continue;
            }
            if let Some(now) = now
                && op.at.at_ms > now.saturating_add(MAX_FUTURE_MS)
            {
                rep.refused.push(format!("{short}#{}: its clock is ahead of this device's", op.seq));
                continue;
            }
            let slot = (op.device.0.clone(), op.seq);
            if let Some(held) = self.pending.get(&slot) {
                // Whoever sent an op first does not keep its slot: a forged op there would make the
                // device's real one a duplicate, dropped, and the forgery refused when its run is
                // checked, so the real op would be lost until offered again. Two signatures are
                // checked only when two ops claim one slot, and the peer that makes it happen pays
                // a strike for it.
                if held.id() != op.id() {
                    rep.fallback = true;
                    if held.verify_sig().is_err() && op.verify_sig().is_ok() {
                        self.unpend(&slot);
                        self.pend(op, true);
                    } else {
                        rep.refused.push(format!("{short}#{}: another op waits in this seq", op.seq));
                    }
                }
                continue;
            }
            let (dev, seq) = slot;
            let expected = match next.get(&dev) {
                Some(n) => *n,
                None => self.next_seq(&dev, self.logs.get(&dev).map_or(0, |l| l.ops.len() as u64) + 1),
            };
            // An op that extends its device's log in order leaves the room in the `drain` below,
            // so it needs none: whoever fills the room with ops that never join (a gap never
            // filled, a stranger's) keeps out only other ops that wait, never a log sent in order
            let in_order = seq == expected;
            if !self.pend(op, in_order) {
                rep.refused.push(format!("{short}#{seq}: too many ops wait"));
            } else if in_order {
                let n = self.next_seq(&dev, seq + 1);
                next.insert(dev, n);
            } else {
                next.insert(dev, expected);
            }
        }
        self.drain(rep);
    }

    /// The first seq from `from` on that is not waiting: what would extend a device's log.
    fn next_seq(&self, device: &str, from: u64) -> u64 {
        let mut n = from;
        let mut key = (device.to_string(), n);
        while self.pending.contains_key(&key) {
            n += 1;
            key.1 = n;
        }
        n
    }

    /// An op into the waiting room, if it has room for it or `anyway`.
    fn pend(&mut self, op: Op, anyway: bool) -> bool {
        let w = op.weight();
        if !anyway && (self.pending.len() >= MAX_PENDING || self.pending_bytes + w > MAX_PENDING_BYTES) {
            return false;
        }
        self.pending_bytes += w;
        self.pending.insert((op.device.0.clone(), op.seq), op);
        true
    }

    fn unpend(&mut self, slot: &(String, u64)) -> Option<Op> {
        let op = self.pending.remove(slot)?;
        self.pending_bytes -= op.weight();
        Some(op)
    }

    /// Moves every run that can now be checked from `pending` into the log.
    fn drain(&mut self, rep: &mut Ingest) {
        let devices: BTreeSet<String> = self.pending.keys().map(|(d, _)| d.clone()).collect();
        let mut new_ops: Vec<(Op, String)> = Vec::new();
        for dev in devices {
            let held = self.logs.get(&dev).map_or(0, |l| l.ops.len() as u64);
            let mut run = Vec::new();
            while let Some(op) = self.unpend(&(dev.clone(), held + 1 + run.len() as u64)) {
                run.push(op);
            }
            if run.is_empty() {
                continue;
            }
            let short = dev[..8].to_string();
            let person = match self.logs.get(&dev) {
                Some(l) => l.person.clone(),
                None => {
                    let Body::Device { cert } = &run[0].body else { unreachable!("checked by its shape") };
                    // Whom no `add` names waits unchecked: a stranger's certificates would
                    // otherwise cost a signature each on every drain, for as long as they wait
                    if !self.chain.named(&cert.person) {
                        self.put_back(run);
                        continue;
                    }
                    if let Err(e) = cert.verify() {
                        // A forged certificate costs a check: the peer that sent it pays a strike
                        rep.fallback = true;
                        rep.refused.push(format!("{short}#1: {e:#}"));
                        self.put_back(run.split_off(1));
                        continue;
                    }
                    cert.person.clone()
                }
            };
            if let Some(i) = run.iter().position(|o| o.person.0 != person) {
                rep.refused.push(format!("{short}#{}: not its certificate's person", run[i].seq));
                let rest = run.split_off(i);
                self.put_back(rest.into_iter().skip(1).collect());
            }
            if run.is_empty() {
                continue;
            }
            if !self.chain.named(&person) {
                self.put_back(run);
                continue;
            }
            let ids: Vec<String> = run.iter().map(Op::id).collect();
            let prev = self.logs.get(&dev).and_then(|l| l.ids.last()).cloned();
            // This device's own ops in a `project.append`: the chain here, the signature once the
            // call ends (`flush_held`)
            let RunCheck { ok, fallback, .. } = if self.held.as_ref().is_some_and(|h| h.own == dev) {
                RunCheck { ok: linked(&run, &ids, prev.as_deref()), fallback: false, checked: 0 }
            } else {
                verify_run(&run, &ids, prev.as_deref())
            };
            rep.fallback |= fallback;
            if ok < run.len() {
                rep.refused
                    .push(format!("{short}#{}: its signature or its chain does not check out", run[ok].seq));
                let rest = run.split_off(ok);
                self.put_back(rest.into_iter().skip(1).collect());
            }
            if run.is_empty() {
                continue;
            }
            if let Some(h) = &mut self.held {
                h.writes.entry(dev.clone()).or_default().extend(run.iter().cloned());
            } else if let Some(d) = &self.disk
                && let Err(e) = d.append_ops(&dev, &run)
            {
                eprintln!("claudio-mesh: could not store ops of project {}: {e:#}", &self.id[..8]);
            }
            let log = self.logs.entry(dev.clone()).or_insert_with(|| DevLog {
                person: person.clone(),
                ops: Vec::new(),
                ids: Vec::new(),
            });
            let now = now_ms();
            for (op, id) in run.into_iter().zip(ids) {
                self.meta.clock.observe(op.at, now);
                self.index.insert(id.clone());
                log.ops.push(op.clone());
                log.ids.push(id.clone());
                new_ops.push((op, id));
            }
        }
        for (op, id) in &new_ops {
            let v = self.judge(op);
            if let Some(item) = self.proj.apply(op, id, v, &self.chain) {
                rep.items.insert(item);
            }
        }
        rep.added.extend(new_ops.into_iter().map(|(op, _)| op));
    }

    fn put_back(&mut self, ops: Vec<Op>) {
        for op in ops {
            self.pend(op, false);
        }
    }

    /// Takes membership entries; any new one rebuilds the projection, and ops that waited
    /// for their person's `add` are tried again.
    pub fn merge_entries(&mut self, entries: Vec<Entry>) -> Ingest {
        let m = self.chain.merge(entries);
        // An entry refused is a forgery, or one past what a chain may hold: the peer that sent it
        // pays a strike, as for a run that fails
        let mut rep = Ingest { fallback: !m.refused.is_empty(), refused: m.refused, ..Default::default() };
        if let Some(d) = &self.disk
            && let Err(e) = d.append_entries(&m.added)
        {
            eprintln!("claudio-mesh: could not store the members of project {}: {e:#}", &self.id[..8]);
        }
        let now = now_ms();
        for e in &m.added {
            self.meta.clock.observe(e.at, now);
        }
        // Any new entry, canonical or not: an op that waited for an entry of a losing branch counts
        // now, at that branch's last canonical ancestor
        let rebuild = m.changed || !m.added.is_empty();
        rep.entries = m.added;
        if rebuild {
            self.rebuild();
            rep.rebuilt = true;
        }
        self.drain(&mut rep);
        rep
    }

    /// The projection worked out again from every op held.
    pub fn rebuild(&mut self) {
        let mut proj = Projection::default();
        for l in self.logs.values() {
            for (op, id) in l.ops.iter().zip(&l.ids) {
                proj.apply(op, id, self.judge(op), &self.chain);
            }
        }
        self.proj = proj;
    }

    // ---- local writes -------------------------------------------------------------------------

    fn sign_op(&mut self, me: &Me, chat: Option<String>, body: Body, now: u64) -> (Op, String) {
        let (seq, prev) = match self.logs.get(&me.device) {
            Some(l) => (l.ops.len() as u64 + 1, l.ids.last().cloned()),
            None => (1, None),
        };
        let at = self.meta.clock.tick(now);
        let op =
            Op::signed(&me.device_sk, &self.id, &me.person, seq, prev, at, self.chain.head(), chat, body);
        let id = op.id();
        (op, id)
    }

    /// A device that joins writes its certificate at once, so the members (the owner's list of pending
    /// invites first) see it joined before it writes anything else. Nothing for a device that has a log.
    fn announce_device(&mut self, me: &Me, now: u64, rep: &mut Ingest) -> Result<(), RpcError> {
        if self.logs.contains_key(&me.device) || self.chain.role_now(&me.person).is_none() {
            return Ok(());
        }
        let (op, _) = self.sign_op(me, None, Body::Device { cert: me.cert.clone() }, now);
        self.take_own(op, rep)
    }

    fn take_own(&mut self, op: Op, rep: &mut Ingest) -> Result<(), RpcError> {
        let r = self.ingest(vec![op]);
        if let Some(e) = r.refused.first() {
            return Err(RpcError::app("refused", format!("this device's own op was refused: {e}")));
        }
        rep.added.extend(r.added);
        rep.items.extend(r.items);
        Ok(())
    }

    fn item_param(&self, s: &str) -> Result<String, RpcError> {
        let id = id_param(s, "item")?;
        if !self.proj.has_item(&id) {
            return Err(RpcError::app("no-such-item", format!("no item {}", &id[..8])));
        }
        Ok(id)
    }

    fn milestone_param(&self, s: &str) -> Result<String, RpcError> {
        let id = id_param(s, "milestone")?;
        if !self.proj.has_milestone(&id) {
            return Err(RpcError::app("no-such-milestone", format!("no milestone {}", &id[..8])));
        }
        Ok(id)
    }

    fn entry_param(&self, s: &str) -> Result<String, RpcError> {
        let id = id_param(s, "entry")?;
        if !self.proj.has_entry(&id) {
            return Err(RpcError::app("no-such-entry", format!("no memory entry {}", &id[..8])));
        }
        Ok(id)
    }

    /// The approval rule a `project.approval` request asks for, checked.
    fn approval_of(&self, req: &ApprovalReq) -> Result<Approval, RpcError> {
        let given = req.people.as_ref().is_some_and(|l| !l.is_empty());
        let approvers = match req.approvers.as_str() {
            "members" | "owner" if given => {
                return Err(RpcError::params("people: only when approvers is people"));
            }
            "members" => CreateRule::Members,
            "owner" => CreateRule::Owner,
            "people" => CreateRule::People(
                req.people
                    .iter()
                    .flatten()
                    .map(|p| self.policy_person(p, "people"))
                    .collect::<Result<_, _>>()?,
            ),
            _ => return Err(RpcError::params("approvers: members, owner or people")),
        };
        let required = match req.required {
            None => 1,
            Some(n) => u8::try_from(n).map_err(|_| {
                RpcError::params(format!("required: 1 to {} approvals", members::MAX_REQUIRED))
            })?,
        };
        let rule = Approval { approvers, required };
        rule.check().map_err(|e| RpcError::params(format!("{e:#}")))?;
        // Checked only when this device signs a new rule, never when a peer's entry is taken: the
        // members can shrink after a rule is set, and a rule a removal left unmeetable must not make
        // the chain, or any op judged by it, invalid (docs/mesh-shared-projects.md).
        let able = self.chain.approvers_now(&rule);
        if usize::from(required) > able {
            return Err(RpcError::app(
                "unmeetable-rule",
                format!("required: {required} approvals, and only {able} of the members may approve"),
            ));
        }
        Ok(rule)
    }

    /// A person named by a policy: a valid key of someone who is a member now.
    fn policy_person(&self, s: &str, what: &str) -> Result<H, RpcError> {
        let person = id_param(s, what)?;
        pk_from_hex(&person).map_err(|e| RpcError::params(format!("{what}: {e}")))?;
        if self.chain.role_now(&person).is_none() {
            return Err(RpcError::app("not-a-member", format!("{what}: that person is not a member")));
        }
        Ok(H::new(person))
    }

    /// The policy a `project.policy` request asks for, checked.
    fn policy_of(&self, req: &PolicyReq) -> Result<Policy, RpcError> {
        // An empty list where none belongs is taken as no list: what a form with nothing picked sends
        let given = |l: &Option<Vec<String>>| l.as_ref().is_some_and(|l| !l.is_empty());
        let people = |l: &Option<Vec<String>>, what: &str| -> Result<Vec<H>, RpcError> {
            l.iter().flatten().map(|p| self.policy_person(p, what)).collect()
        };
        let create = match req.create.as_str() {
            "members" | "owner" if given(&req.creators) => {
                return Err(RpcError::params("creators: only when create is people"));
            }
            "members" => CreateRule::Members,
            "owner" => CreateRule::Owner,
            "people" => CreateRule::People(people(&req.creators, "creators")?),
            _ => return Err(RpcError::params("create: members, owner or people")),
        };
        let arrival = match req.arrival.as_deref().unwrap_or("nobody") {
            "nobody" | "creator" if given(&req.arrival_people) => {
                return Err(RpcError::params("arrivalPeople: only when arrival is people"));
            }
            "nobody" => Arrival::Nobody,
            "creator" => Arrival::Creator,
            "people" => Arrival::People(people(&req.arrival_people, "arrivalPeople")?),
            _ => return Err(RpcError::params("arrival: nobody, creator or people")),
        };
        let policy = Policy { create, agents: req.agents.unwrap_or(true), arrival };
        policy.check().map_err(|e| RpcError::params(format!("{e:#}")))?;
        Ok(policy)
    }

    /// The rank of an item dropped after `after` (`None`: at the top) in a status column.
    fn rank_after(
        &self,
        item: Option<&str>,
        status: Option<&str>,
        after: Option<&str>,
    ) -> Result<String, RpcError> {
        let column: Vec<(String, String)> =
            self.proj.column(status).into_iter().filter(|(_, id)| Some(id.as_str()) != item).collect();
        let (lo, hi) = match after {
            None => (None, column.first().map(|(r, _)| r.clone())),
            Some(a) => {
                let i = column.iter().position(|(_, id)| id == a).ok_or_else(|| {
                    RpcError::app("no-such-item", "after: no such item in the item's column".to_string())
                })?;
                (Some(column[i].0.clone()), column.get(i + 1).map(|(r, _)| r.clone()))
            }
        };
        // Neighbours with one rank have nothing between them: the item goes after both, and the
        // item id breaks the tie
        rank::between(lo.as_deref(), hi.as_deref())
            .or_else(|_| rank::between(lo.as_deref(), None))
            .map_err(|e| RpcError::app("refused", format!("{e:#}")))
    }

    /// `project.append`: signs each request as an op of this device (or, for `member.*` and
    /// `project.policy`, an entry signed by the owner's person key) and takes it in. Every request is checked before any is
    /// signed.
    pub fn append_local(
        &mut self,
        me: &Me,
        reqs: Vec<AppendReq>,
        chat: Option<String>,
        now: u64,
    ) -> Result<(Vec<Value>, Ingest), RpcError> {
        let own_prev = self.logs.get(&me.device).and_then(|l| l.ids.last()).cloned();
        self.held = Some(Held { own: me.device.clone(), own_prev, writes: BTreeMap::new() });
        let r = self.append_requests(me, reqs, chat, now);
        let flushed = self.flush_held();
        match (r, flushed) {
            (Ok(r), Ok(())) => Ok(r),
            (Err(e), _) | (_, Err(e)) => Err(e),
        }
    }

    /// The end of a `project.append`: this device's new run checked by its head's signature, then
    /// every op written in one go. Ops taken before a request was refused are kept, as they were
    /// when each was written on its own. A run that does not check out is never written: the
    /// project is read back from its files, as it was before the call.
    fn flush_held(&mut self) -> Result<(), RpcError> {
        let Some(held) = self.held.take() else { return Ok(()) };
        if let Some(run) = held.writes.get(&held.own) {
            let ids: Vec<String> = run.iter().map(Op::id).collect();
            if verify_run(run, &ids, held.own_prev.as_deref()).ok < run.len() {
                if let Some(disk) = &self.disk {
                    // The files must hold every earlier write before they are read back. A path
                    // that should never run, so waiting for the disk under the lock is accepted
                    disk.writer().flush_blocking();
                    let data_dir = disk.dir().parent().and_then(Path::parent).map(Path::to_path_buf);
                    let writer = disk.writer().clone();
                    if let Some(p) = data_dir.and_then(|dir| Project::load_with(&dir, &self.id, writer).ok())
                    {
                        *self = p;
                    }
                }
                return Err(RpcError::app("bad-state", "this device's own ops did not check out"));
            }
        }
        if let Some(d) = &self.disk {
            for (dev, ops) in &held.writes {
                if let Err(e) = d.append_ops(dev, ops) {
                    eprintln!("claudio-mesh: could not store ops of project {}: {e:#}", &self.id[..8]);
                }
            }
        }
        Ok(())
    }

    fn append_requests(
        &mut self,
        me: &Me,
        reqs: Vec<AppendReq>,
        chat: Option<String>,
        now: u64,
    ) -> Result<(Vec<Value>, Ingest), RpcError> {
        if reqs.is_empty() || reqs.len() > MAX_APPEND {
            return Err(RpcError::params(format!("ops: 1 to {MAX_APPEND} requests")));
        }
        if let Some(c) = &chat
            && (c.is_empty() || c.len() > op::MAX_TAG || c.chars().any(char::is_control))
        {
            return Err(RpcError::params("chat: 1 to 256 bytes, no control characters"));
        }
        let role = self
            .chain
            .role_now(&me.person)
            .ok_or_else(|| RpcError::app("not-a-member", "this person is not a member of the project"))?;
        // Check everything first: a refused request signs nothing
        for r in &reqs {
            match r {
                AppendReq::ProjectPolicy(req) => {
                    if chat.is_some() {
                        return Err(RpcError::app("forbidden", "an agent does not set the project's policy"));
                    }
                    if me.person != self.chain.owner() || !me.holds_person_key {
                        return Err(RpcError::app(
                            "not-owner",
                            "only the owner's person key sets the project's policy",
                        ));
                    }
                    self.policy_of(req)?;
                }
                AppendReq::ProjectApproval(req) => {
                    if chat.is_some() {
                        return Err(RpcError::app("forbidden", "an agent does not set the approval rule"));
                    }
                    if me.person != self.chain.owner() || !me.holds_person_key {
                        return Err(RpcError::app(
                            "not-owner",
                            "only the owner's person key sets the project's approval rule",
                        ));
                    }
                    self.approval_of(req)?;
                }
                AppendReq::MemberRemove { person } | AppendReq::MemberRole { person, .. } => {
                    if chat.is_some() {
                        return Err(RpcError::app("forbidden", "an agent does not change membership"));
                    }
                    if me.person != self.chain.owner() || !me.holds_person_key {
                        return Err(RpcError::app(
                            "not-owner",
                            "only the owner's person key changes membership",
                        ));
                    }
                    let person = id_param(person, "person")?;
                    if person == me.person {
                        return Err(RpcError::params("person: the owner's own membership does not change"));
                    }
                    if self.chain.role_now(&person).is_none() {
                        return Err(RpcError::app("not-a-member", "that person is not a member"));
                    }
                    if let AppendReq::MemberRole { role, .. } = r {
                        Role::parse_given(role).map_err(|e| RpcError::params(format!("role: {e}")))?;
                    }
                }
                other => {
                    if !role.writes() {
                        return Err(RpcError::app("forbidden", "a viewer writes nothing"));
                    }
                    other.check(self)?;
                    if chat.is_some() && other.sets_done() {
                        return Err(RpcError::app(
                            "forbidden",
                            "only a person sets an item Done, never an agent",
                        ));
                    }
                    if chat.is_some() && matches!(other, AppendReq::Intake { .. }) {
                        return Err(RpcError::app(
                            "forbidden",
                            "only the person sets their intake, never an agent",
                        ));
                    }
                    if matches!(other, AppendReq::ItemCreate { .. }) {
                        self.may_create(&me.person, op::by_agent(chat.as_deref()))?;
                    }
                    if chat.is_some()
                        && matches!(
                            other,
                            AppendReq::EntryCreate { .. }
                                | AppendReq::EntryApprove { .. }
                                | AppendReq::EntryWithdraw { .. }
                        )
                    {
                        return Err(RpcError::app(
                            "forbidden",
                            "an agent proposes memory to a person, and never writes, approves or withdraws it in the log",
                        ));
                    }
                    if matches!(other, AppendReq::EntryApprove { .. })
                        && !self.chain.approval_now().may_approve(&me.person, self.chain.owner())
                    {
                        return Err(RpcError::app(
                            "forbidden",
                            "the project's approval rule does not name this person among its approvers",
                        ));
                    }
                }
            }
        }
        // Every check passed: what the owner's person key signs waits for the person's confirmation
        if me.person_sk.is_none() && reqs.iter().any(AppendReq::is_member_op) {
            return Err(needs_person_key());
        }
        let mut rep = Ingest::default();
        let mut out = Vec::new();
        // Whatever it writes, a device with no log here announces itself first: an owner's device of a
        // project made before `create` announced it heals at its next write, member ops included
        self.announce_device(me, now, &mut rep)?;
        for r in reqs {
            let kind = r.kind();
            let body = match r {
                AppendReq::MemberRemove { person } => {
                    let person = id_param(&person, "person")?;
                    let heads: Vec<(H, u64)> = self
                        .logs
                        .iter()
                        .filter(|(_, l)| l.person == person)
                        .map(|(d, l)| (H::new(d.clone()), l.ops.len() as u64))
                        .collect();
                    let id = self.owner_entry(
                        me,
                        MemberBody::Remove { person: H::new(person), heads },
                        now,
                        &mut rep,
                    );
                    out.push(json!({"type": kind, "entry": id}));
                    continue;
                }
                AppendReq::MemberRole { person, role } => {
                    let person = id_param(&person, "person")?;
                    let role =
                        Role::parse_given(&role).map_err(|e| RpcError::params(format!("role: {e}")))?;
                    let id = self.owner_entry(
                        me,
                        MemberBody::Role { person: H::new(person), role },
                        now,
                        &mut rep,
                    );
                    out.push(json!({"type": kind, "entry": id}));
                    continue;
                }
                AppendReq::ProjectPolicy(req) => {
                    let Policy { create, agents, arrival } = self.policy_of(&req)?;
                    let heads = self.rule_heads()?;
                    let body = MemberBody::Policy { create, agents, arrival, heads };
                    let id = self.owner_entry(me, body, now, &mut rep);
                    out.push(json!({"type": kind, "entry": id}));
                    continue;
                }
                AppendReq::ProjectApproval(req) => {
                    let Approval { approvers, required } = self.approval_of(&req)?;
                    let heads = self.rule_heads()?;
                    let body = MemberBody::Approval { approvers, required, heads };
                    let id = self.owner_entry(me, body, now, &mut rep);
                    out.push(json!({"type": kind, "entry": id}));
                    continue;
                }
                AppendReq::EntryCreate { fields } => Body::EntryCreate {
                    fields: fields.into_iter().map(|(f, v)| (f, v.to_string())).collect(),
                },
                AppendReq::EntryApprove { entry } => {
                    Body::EntryApprove { entry: H::new(self.entry_param(&entry)?) }
                }
                AppendReq::EntryWithdraw { entry } => {
                    Body::EntryWithdraw { entry: H::new(self.entry_param(&entry)?) }
                }
                AppendReq::ItemCreate { fields } => {
                    let status = fields.get("status").and_then(Value::as_str).map(str::to_string);
                    let rank = match self.proj.column(status.as_deref()).last() {
                        Some((r, _)) => rank::between(Some(r), None),
                        None => rank::between(None, None),
                    }
                    .map_err(|e| RpcError::app("refused", format!("{e:#}")))?;
                    Body::ItemCreate {
                        fields: fields.into_iter().map(|(f, v)| (f, v.to_string())).collect(),
                        rank,
                    }
                }
                AppendReq::ItemSet { item, field, value } => {
                    Body::ItemSet { item: H::new(self.item_param(&item)?), field, value: value.to_string() }
                }
                AppendReq::ItemMove { item, after, status } => {
                    let item = self.item_param(&item)?;
                    let after = after.as_deref().map(|a| self.item_param(a)).transpose()?;
                    let col = match &status {
                        Some(s) => Some(s.clone()),
                        None => self.proj.field(&item, "status").and_then(|v| v.as_str().map(str::to_string)),
                    };
                    let rank = self.rank_after(Some(&item), col.as_deref(), after.as_deref())?;
                    Body::ItemMove { item: H::new(item), after: after.map(H::new), rank, status }
                }
                AppendReq::ItemComment { item, text } => {
                    Body::ItemComment { item: H::new(self.item_param(&item)?), text }
                }
                AppendReq::Claim { item, branch, ttl_ms } => Body::Claim {
                    item: H::new(self.item_param(&item)?),
                    branch,
                    ttl_ms: ttl_ms.unwrap_or(DEFAULT_CLAIM_TTL_MS),
                },
                AppendReq::Release { item } => Body::Release { item: H::new(self.item_param(&item)?) },
                AppendReq::Post { text } => Body::Post { text },
                AppendReq::Message { to, to_chat, text, agent } => {
                    let to = H::new(id_param(&to, "to")?);
                    match agent {
                        Some(agent) => Body::AgentMessage { to, to_chat, text, agent },
                        None => Body::Message { to, to_chat, text },
                    }
                }
                AppendReq::MilestoneCreate { fields } => Body::MilestoneCreate {
                    fields: fields.into_iter().map(|(f, v)| (f, v.to_string())).collect(),
                },
                AppendReq::MilestoneSet { milestone, field, value } => Body::MilestoneSet {
                    milestone: H::new(self.milestone_param(&milestone)?),
                    field,
                    value: value.to_string(),
                },
                AppendReq::Intake { mode, agent, device } => Body::Intake {
                    mode,
                    agent,
                    device: Some(H::new(match device {
                        Some(d) => id_param(&d, "device")?,
                        None => me.device.clone(),
                    })),
                },
            };
            let (op, id) = self.sign_op(me, chat.clone(), body, now);
            op.check_shape().map_err(|e| RpcError::params(format!("{e:#}")))?;
            let item = op.item(&id);
            let milestone = match &op.body {
                Body::MilestoneCreate { .. } => Some(id.clone()),
                Body::MilestoneSet { milestone, .. } => Some(milestone.0.clone()),
                _ => None,
            };
            let entry = match &op.body {
                Body::EntryCreate { .. } => Some(id.clone()),
                Body::EntryApprove { entry } | Body::EntryWithdraw { entry } => Some(entry.0.clone()),
                _ => None,
            };
            self.take_own(op, &mut rep)?;
            let mut v = json!({"type": kind, "op": id});
            if let Some(item) = item {
                v["item"] = json!(item);
            }
            if let Some(m) = milestone {
                v["milestone"] = json!(m);
            }
            if let Some(e) = entry {
                v["entry"] = json!(e);
            }
            out.push(v);
        }
        self.persist_meta();
        Ok((out, rep))
    }

    /// What a policy or an approval rule records: every device's last seq held here, so an op that
    /// names an older entry counts under the older rule only when it was written before this one
    /// (`members::Cutoff`).
    fn rule_heads(&self) -> Result<Vec<(H, u64)>, RpcError> {
        if self.logs.len() > members::MAX_RULE_HEADS {
            return Err(RpcError::app(
                "refused",
                format!("a rule records at most {} devices' heads", members::MAX_RULE_HEADS),
            ));
        }
        Ok(self.logs.iter().map(|(d, l)| (H::new(d.clone()), l.ops.len() as u64)).collect())
    }

    /// Whether the policy at the head lets this person (or their agent) create an item: what an
    /// `item.create` would be excluded for wherever it arrives.
    fn may_create(&self, person: &str, by_agent: bool) -> Result<(), RpcError> {
        let policy = self.chain.policy_now();
        if by_agent && !policy.agents {
            return Err(RpcError::app(
                "forbidden",
                "the project's policy lets no agent create items: a person creates them",
            ));
        }
        if !policy.may_create(person, self.chain.owner()) {
            let who = match &policy.create {
                CreateRule::People(_) => "only the owner and the people the owner named create items",
                _ => "only the owner creates items",
            };
            return Err(RpcError::app("forbidden", format!("the project's policy: {who}")));
        }
        Ok(())
    }

    fn owner_entry(&mut self, me: &Me, body: MemberBody, now: u64, rep: &mut Ingest) -> String {
        let owner = me.person_sk.as_ref().expect("checked before signing");
        let at = self.meta.clock.tick(now);
        let e = Entry::signed(owner, Some(self.chain.head().to_string()), at, body);
        let id = e.id();
        let r = self.merge_entries(vec![e]);
        rep.entries.extend(r.entries);
        rep.added.extend(r.added);
        rep.items.extend(r.items);
        rep.rebuilt |= r.rebuilt;
        id
    }

    // ---- reads ---------------------------------------------------------------------------------

    pub fn summary_json(&self, me: Option<&str>) -> Value {
        json!({
            "project": self.id,
            "name": self.chain.name(),
            "owner": self.chain.owner(),
            "ownerName": self.chain.owner_name(),
            "role": me.and_then(|p| self.chain.role_now(p)).map(Role::as_str),
            "remote": self.meta.remote,
            "ops": self.index.len(),
            "hash": self.hash(),
        })
    }

    /// `project.state`: the projection, with the heads it was worked out from.
    pub fn state_json(&self, me: Option<&str>) -> Value {
        let mut v = self.proj.to_json();
        let o = v.as_object_mut().expect("an object");
        o.insert("project".into(), json!(self.id));
        o.insert("name".into(), json!(self.chain.name()));
        o.insert("owner".into(), json!(self.chain.owner()));
        o.insert("role".into(), json!(me.and_then(|p| self.chain.role_now(p)).map(Role::as_str)));
        o.insert("members".into(), json!(self.chain.head()));
        o.insert("policy".into(), self.chain.policy_now().to_json());
        o.insert("approval".into(), self.chain.approval_now().to_json());
        o.insert("heads".into(), self.heads_json());
        o.insert("hash".into(), json!(self.hash()));
        o.insert(
            "counts".into(),
            json!({
                "ops": self.index.len(),
                "effective": self.proj.effective,
                "excluded": self.proj.excluded,
                "waiting": self.proj.waiting,
                "pending": self.pending.len(),
            }),
        );
        v
    }

    /// `project.members`: the people along the canonical chain, their devices, and the chain itself.
    pub fn members_json(&self) -> Value {
        let mut members = self.chain.members_json();
        for m in &mut members {
            let person = m["person"].as_str().unwrap_or_default().to_string();
            let devices: Vec<Value> = self
                .logs
                .iter()
                .filter(|(_, l)| l.person == person)
                .map(|(d, l)| {
                    let name = match l.ops.first().map(|o| &o.body) {
                        Some(Body::Device { cert }) => cert.device_name.clone(),
                        _ => String::new(),
                    };
                    let revoked = self.revocations.revoked(&person, d);
                    json!({"device": d, "name": name, "seq": l.ops.len(), "revoked": revoked})
                })
                .collect();
            m["devices"] = json!(devices);
        }
        let entries: Vec<Value> = self.chain.canonical_entries().iter().map(|e| e.to_json(&e.id())).collect();
        json!({
            "project": self.id,
            "owner": self.chain.owner(),
            "head": self.chain.head(),
            "members": members,
            "entries": entries,
            "offChain": self.chain.off_chain(),
        })
    }

    /// `project.log`: ops with their verdict, filtered by device, item or seq.
    pub fn log_json(&self, p: &LogParams) -> Result<Value, RpcError> {
        let device = p.device.as_deref().map(|d| id_param(d, "device")).transpose()?;
        let item = p.item.as_deref().map(|i| id_param(i, "item")).transpose()?;
        let limit = p.limit.unwrap_or(500).clamp(1, 10_000);
        let mut ops: Vec<(&Op, &String)> = self
            .logs
            .iter()
            .filter(|(d, _)| device.as_ref().is_none_or(|x| x == *d))
            .flat_map(|(_, l)| l.ops.iter().zip(&l.ids))
            .filter(|(o, _)| o.seq > p.after_seq.unwrap_or(0))
            .filter(|(o, id)| item.as_ref().is_none_or(|i| o.item(id).as_deref() == Some(i.as_str())))
            .collect();
        ops.sort_by(|a, b| (a.0.at, &a.0.device, a.1).cmp(&(b.0.at, &b.0.device, b.1)));
        let more = ops.len() > limit;
        let list: Vec<Value> = ops
            .into_iter()
            .take(limit)
            .map(|(o, id)| {
                let (status, reason) = self.judge(o).json();
                let mut v = o.to_json(id);
                v["status"] = json!(status);
                v["reason"] = json!(reason);
                v
            })
            .collect();
        let history = item.as_ref().map(|i| self.proj.history(i));
        Ok(
            json!({"project": self.id, "ops": list, "more": more, "heads": self.heads_json(), "history": history}),
        )
    }

    pub fn verdict_of(&self, op: &Op) -> Verdict {
        self.judge(op)
    }

    /// An op's verdict: the chain's, unless its person revoked its device and it is past the head
    /// the revocation records, whatever its clock (a revoked device gets no window: a thief sets the
    /// clock). A device's certificate still counts, so the log stays whole.
    fn judge(&self, op: &Op) -> Verdict {
        if !matches!(op.body, Body::Device { .. })
            && let Some(cut) = self.revocations.cut(&op.person.0, &op.device.0)
            && !cut.counts(op.seq)
        {
            return Verdict::Excluded("after-revocation");
        }
        verdict(op, &self.chain)
    }

    // ---- revocations ----------------------------------------------------------------------------

    /// Takes members' revocation records (checked one by one); a cut that changed works the
    /// projection out again, so a revocation that arrives after the ops it excludes leaves every
    /// daemon that holds it with the same board.
    pub fn take_revocations(&mut self, records: Vec<Record>) -> revocation::Taken {
        let chain = &self.chain;
        let t = self.revocations.take(&self.id, records, |person| chain.named(person));
        if !t.added.is_empty()
            && let Some(d) = &self.disk
            && let Err(e) = d.save_revocations(&self.revocations.records())
        {
            eprintln!("claudio-mesh: could not save the revocations of {}: {e:#}", &self.id[..8]);
        }
        if t.changed {
            self.rebuild();
        }
        t
    }

    /// Whether `person` revoked `device`, by a record this project holds.
    pub fn revoked_device(&self, person: &str, device: &str) -> bool {
        self.revocations.revoked(person, device)
    }

    pub fn revocations(&self) -> &Revocations {
        &self.revocations
    }

    /// This device's record of its person's revocations, for the person's whole `list`: `None` when
    /// the list revokes nothing, or when the record held already carries this list and every head
    /// this device can give.
    ///
    /// The head it gives a revoked device (mesh-1 and mesh-2 of the final review):
    /// 1. the one the project already cuts at, when some record gives one: never above it, so a
    ///    republish (the list grew) never reopens what was shut, and never below it, so this
    ///    device's own count (a log still partial) never cuts deeper than what a witness saw;
    /// 2. otherwise its own count of the device's log, but only as a witness: an entry enrolling
    ///    this device precedes the one revoking that device in the list, this device joined the
    ///    project before that revocation, and it has caught up with the project since it joined or
    ///    started ([`Self::caught_up`]);
    /// 3. otherwise none: a device that never saw the log, or holds part of it, erases nothing.
    pub fn my_revocation(&mut self, me: &Me, list: &crate::devlist::DeviceList) -> Option<Record> {
        let revoked = list.view().revoked;
        if revoked.is_empty() || list.person() != me.person {
            return None;
        }
        // Only a member publishes; whom the chain does not name is not heard
        self.chain.role_now(&me.person)?;
        let heads: BTreeMap<String, u64> =
            revoked.iter().filter_map(|d| Some((d.clone(), self.head_to_publish(me, list, d)?))).collect();
        if let Some(cur) = self.revocations.record_by(&me.person, &me.device) {
            let grew = list.len() > cur.entries.len();
            // A head it can give now and could not then (it caught up since): published again
            let more = list.len() == cur.entries.len()
                && heads.keys().any(|d| !cur.heads.iter().any(|(h, _)| h.0 == *d));
            if !grew && !more {
                return None;
            }
        }
        let at = self.meta.clock.tick(now_ms());
        self.persist_meta();
        Some(Record::publish(&me.device_sk, &me.cert, &self.id, list, at, |d| heads.get(d).copied()))
    }

    /// The head this device gives `device` in its record, by the rule of [`Self::my_revocation`].
    fn head_to_publish(&self, me: &Me, list: &crate::devlist::DeviceList, device: &str) -> Option<u64> {
        if let Some(head) = self.revocations.cut(&me.person, device).and_then(|c| c.head) {
            return Some(head);
        }
        if !self.caught_up {
            return None;
        }
        let revoked_ms = list.revoked_since_enrolled(&me.device, device)?;
        if self.meta.joined_ms > revoked_ms {
            return None;
        }
        Some(self.logs.get(device).map_or(0, |l| l.ops.len() as u64))
    }
}

/// One request of `project.append`, as the core sends it.
#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "type")]
pub enum AppendReq {
    #[serde(rename = "item.create")]
    ItemCreate {
        #[serde(default)]
        fields: Map<String, Value>,
    },
    #[serde(rename = "item.set")]
    ItemSet { item: String, field: String, value: Value },
    #[serde(rename = "item.move")]
    ItemMove {
        item: String,
        #[serde(default)]
        after: Option<String>,
        #[serde(default)]
        status: Option<String>,
    },
    #[serde(rename = "item.comment")]
    ItemComment { item: String, text: String },
    #[serde(rename = "claim")]
    Claim {
        item: String,
        #[serde(default)]
        branch: Option<String>,
        #[serde(default, rename = "ttlMs")]
        ttl_ms: Option<u64>,
    },
    #[serde(rename = "release")]
    Release { item: String },
    #[serde(rename = "post")]
    Post { text: String },
    #[serde(rename = "message")]
    Message {
        to: String,
        #[serde(default, rename = "toChat")]
        to_chat: Option<String>,
        text: String,
        /// The sending chat's agent, as Claudio names it: an `AgentMessage` op; without it, a `Message`
        #[serde(default)]
        agent: Option<String>,
    },
    #[serde(rename = "member.remove")]
    MemberRemove { person: String },
    #[serde(rename = "member.role")]
    MemberRole { person: String, role: String },
    #[serde(rename = "milestone.create")]
    MilestoneCreate {
        #[serde(default)]
        fields: Map<String, Value>,
    },
    #[serde(rename = "milestone.set")]
    MilestoneSet { milestone: String, field: String, value: Value },
    #[serde(rename = "intake")]
    Intake {
        mode: String,
        #[serde(default)]
        agent: Option<String>,
        #[serde(default)]
        device: Option<String>,
    },
    #[serde(rename = "project.policy")]
    ProjectPolicy(PolicyReq),
    #[serde(rename = "entry.create")]
    EntryCreate {
        #[serde(default)]
        fields: Map<String, Value>,
    },
    #[serde(rename = "entry.approve")]
    EntryApprove { entry: String },
    #[serde(rename = "entry.withdraw")]
    EntryWithdraw { entry: String },
    #[serde(rename = "project.approval")]
    ProjectApproval(ApprovalReq),
}

/// `project.approval`, as the core sends it.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalReq {
    pub approvers: String,
    #[serde(default)]
    pub people: Option<Vec<String>>,
    #[serde(default)]
    pub required: Option<u64>,
}

/// `project.policy`, as the core sends it.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PolicyReq {
    pub create: String,
    #[serde(default)]
    pub creators: Option<Vec<String>>,
    #[serde(default)]
    pub agents: Option<bool>,
    #[serde(default)]
    pub arrival: Option<String>,
    #[serde(default)]
    pub arrival_people: Option<Vec<String>>,
}

impl AppendReq {
    fn kind(&self) -> &'static str {
        match self {
            AppendReq::ItemCreate { .. } => "item.create",
            AppendReq::ItemSet { .. } => "item.set",
            AppendReq::ItemMove { .. } => "item.move",
            AppendReq::ItemComment { .. } => "item.comment",
            AppendReq::Claim { .. } => "claim",
            AppendReq::Release { .. } => "release",
            AppendReq::Post { .. } => "post",
            AppendReq::Message { .. } => "message",
            AppendReq::MemberRemove { .. } => "member.remove",
            AppendReq::MemberRole { .. } => "member.role",
            AppendReq::MilestoneCreate { .. } => "milestone.create",
            AppendReq::MilestoneSet { .. } => "milestone.set",
            AppendReq::Intake { .. } => "intake",
            AppendReq::ProjectPolicy(_) => "project.policy",
            AppendReq::EntryCreate { .. } => "entry.create",
            AppendReq::EntryApprove { .. } => "entry.approve",
            AppendReq::EntryWithdraw { .. } => "entry.withdraw",
            AppendReq::ProjectApproval(_) => "project.approval",
        }
    }

    /// Signed by the owner's person key as a membership entry, not as an op of this device
    fn is_member_op(&self) -> bool {
        matches!(
            self,
            AppendReq::MemberRemove { .. }
                | AppendReq::MemberRole { .. }
                | AppendReq::ProjectPolicy(_)
                | AppendReq::ProjectApproval(_)
        )
    }

    fn sets_done(&self) -> bool {
        let done = |v: Option<&Value>| v.and_then(Value::as_str) == Some(op::DONE);
        match self {
            AppendReq::ItemCreate { fields } => done(fields.get("status")),
            AppendReq::ItemSet { field, value, .. } => field == "status" && done(Some(value)),
            AppendReq::ItemMove { status, .. } => status.as_deref() == Some(op::DONE),
            _ => false,
        }
    }

    /// What can be checked before signing: shapes, and that the items named exist.
    fn check(&self, p: &Project) -> Result<(), RpcError> {
        let bad = |e: anyhow::Error| RpcError::params(format!("{e:#}"));
        match self {
            AppendReq::ItemCreate { fields } => check_create(fields, check_value)?,
            AppendReq::MilestoneCreate { fields } => check_create(fields, check_milestone_value)?,
            AppendReq::MilestoneSet { milestone, field, value } => {
                p.milestone_param(milestone)?;
                check_field(field).map_err(bad)?;
                check_milestone_value(field, &value.to_string()).map_err(bad)?;
            }
            AppendReq::Intake { mode, agent, device } => {
                check_intake(mode, agent.as_deref()).map_err(bad)?;
                if let Some(d) = device {
                    pk_from_hex(&id_param(d, "device")?).map_err(bad)?;
                }
            }
            AppendReq::ItemSet { item, field, value } => {
                p.item_param(item)?;
                check_field(field).map_err(bad)?;
                check_value(field, &value.to_string()).map_err(bad)?;
            }
            AppendReq::ItemMove { item, after, status } => {
                p.item_param(item)?;
                if let Some(a) = after {
                    p.item_param(a)?;
                }
                if let Some(s) = status {
                    check_status(s).map_err(bad)?;
                }
            }
            AppendReq::ItemComment { item, text } => {
                p.item_param(item)?;
                check_len(text)?;
            }
            AppendReq::Claim { item, branch, ttl_ms } => {
                p.item_param(item)?;
                if let Some(b) = branch
                    && (b.is_empty() || b.len() > op::MAX_TAG || b.chars().any(char::is_control))
                {
                    return Err(RpcError::params("branch: 1 to 256 bytes, no control characters"));
                }
                if ttl_ms.is_some_and(|t| t == 0 || t > op::MAX_CLAIM_TTL_MS) {
                    return Err(RpcError::params("ttlMs: 1 ms to 24 h"));
                }
            }
            AppendReq::Release { item } => {
                p.item_param(item)?;
            }
            AppendReq::Post { text } => check_len(text)?,
            AppendReq::Message { to, to_chat, text, agent } => {
                pk_from_hex(&id_param(to, "to")?).map_err(bad)?;
                if let Some(c) = to_chat
                    && (c.is_empty() || c.len() > op::MAX_TAG || c.chars().any(char::is_control))
                {
                    return Err(RpcError::params("toChat: 1 to 256 bytes, no control characters"));
                }
                if let Some(a) = agent
                    && (a.is_empty() || a.len() > op::MAX_TAG || a.chars().any(char::is_control))
                {
                    return Err(RpcError::params("agent: 1 to 256 bytes, no control characters"));
                }
                check_len(text)?;
            }
            AppendReq::EntryCreate { fields } => {
                check_create(fields, check_entry_value)?;
                if !fields.contains_key("kind") {
                    return Err(RpcError::params("fields: an entry names its kind"));
                }
                if let Some(Value::String(i)) = fields.get("item") {
                    p.item_param(i)?;
                }
                for i in fields.get("items").and_then(Value::as_array).into_iter().flatten() {
                    p.item_param(i.as_str().unwrap_or_default())?;
                }
                if let Some(Value::String(old)) = fields.get("supersedes") {
                    if fields.get("kind").and_then(Value::as_str) != Some("decision") {
                        return Err(RpcError::params("supersedes: only a decision supersedes"));
                    }
                    let old = p.entry_param(old)?;
                    if p.proj.entry_kind(&old).as_deref() != Some("decision") {
                        return Err(RpcError::params("supersedes: a decision supersedes a decision"));
                    }
                }
            }
            AppendReq::EntryApprove { entry } => {
                let entry = p.entry_param(entry)?;
                if p.proj.entry_kind(&entry).as_deref() == Some("note") {
                    return Err(RpcError::params("entry: a note needs no approval"));
                }
            }
            AppendReq::EntryWithdraw { entry } => {
                let entry = p.entry_param(entry)?;
                if p.proj.entry_kind(&entry).as_deref() == Some("note") {
                    return Err(RpcError::params("entry: a note is not a proposal"));
                }
                if let Some(why) = p.proj.entry_unwithdrawable(&entry) {
                    return Err(RpcError::app("not-proposed", why));
                }
            }
            AppendReq::MemberRemove { .. }
            | AppendReq::MemberRole { .. }
            | AppendReq::ProjectPolicy(_)
            | AppendReq::ProjectApproval(_) => {}
        }
        Ok(())
    }
}

/// The fields of an `item.create` or a `milestone.create`, as an op's shape will check them.
fn check_create(
    fields: &Map<String, Value>,
    value: fn(&str, &str) -> anyhow::Result<Value>,
) -> Result<(), RpcError> {
    let bad = |e: anyhow::Error| RpcError::params(format!("{e:#}"));
    if fields.len() > op::MAX_FIELDS {
        return Err(RpcError::params(format!("fields: at most {}", op::MAX_FIELDS)));
    }
    let mut total = 0;
    for (f, v) in fields {
        check_field(f).map_err(bad)?;
        let text = v.to_string();
        value(f, &text).map_err(bad)?;
        total += f.len() + text.len();
    }
    if total > op::MAX_CREATE {
        return Err(RpcError::params(format!("fields: at most {} bytes together", op::MAX_CREATE)));
    }
    Ok(())
}

fn check_len(text: &str) -> Result<(), RpcError> {
    if text.is_empty() || text.len() > op::MAX_TEXT {
        return Err(RpcError::params(format!("text: 1 to {} bytes", op::MAX_TEXT)));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateParams {
    pub name: String,
    #[serde(default)]
    pub remote: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InviteParams {
    pub project: String,
    pub person: String,
    pub name: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JoinParams {
    pub ticket: String,
    /// The git remote as this device reaches it, when it differs from the owner's
    #[serde(default)]
    pub remote: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TicketParams {
    pub ticket: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppendParams {
    pub project: String,
    pub ops: Vec<AppendReq>,
    #[serde(default)]
    pub chat: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectParams {
    pub project: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogParams {
    pub project: String,
    #[serde(default)]
    pub device: Option<String>,
    #[serde(default)]
    pub item: Option<String>,
    #[serde(default)]
    pub after_seq: Option<u64>,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// A change to tell the core about: `project.changed`.
#[derive(Debug, Clone)]
pub struct Changed {
    pub project: String,
    pub hash: String,
    pub items: Vec<String>,
    pub rebuilt: bool,
    /// What was new here, for the sync layer to pass on (not in the event)
    pub ops: Vec<Op>,
    pub entries: Vec<Entry>,
}

impl Changed {
    pub fn of(p: &Project, rep: &Ingest) -> Option<Changed> {
        if !rep.changed() {
            return None;
        }
        Some(Changed {
            project: p.id.clone(),
            hash: p.hash(),
            items: rep.items.iter().cloned().collect(),
            rebuilt: rep.rebuilt,
            ops: rep.added.clone(),
            entries: rep.entries.clone(),
        })
    }

    pub fn json(&self) -> Value {
        json!({"project": self.project, "hash": self.hash, "items": self.items, "rebuilt": self.rebuilt})
    }
}

/// Every shared project this device holds.
pub struct Projects {
    data_dir: PathBuf,
    map: BTreeMap<String, Project>,
    writer: Writer,
}

pub type Answer = Result<(Value, Option<Changed>), RpcError>;

fn params<T: for<'de> Deserialize<'de>>(v: Value) -> Result<T, RpcError> {
    let v = if v.is_null() { json!({}) } else { v };
    serde_json::from_value(v).map_err(|e| RpcError::params(e.to_string()))
}

impl Projects {
    /// Every project under the data directory; one that does not load is logged and left out.
    /// Writes happen in the caller.
    pub fn open(data_dir: &Path) -> Projects {
        Self::open_with(data_dir, Writer::inline())
    }

    /// [`Self::open`], every write going through `writer` (the daemon's thread).
    pub fn open_with(data_dir: &Path, writer: Writer) -> Projects {
        let mut map = BTreeMap::new();
        for id in Disk::list(data_dir) {
            match Project::load_with(data_dir, &id, writer.clone()) {
                Ok(p) => {
                    map.insert(id, p);
                }
                Err(e) => eprintln!("claudio-mesh: project {} was not loaded: {e:#}", &id[..8]),
            }
        }
        Projects { data_dir: data_dir.to_path_buf(), map, writer }
    }

    pub fn get(&self, id: &str) -> Option<&Project> {
        self.map.get(id)
    }

    pub fn get_mut(&mut self, id: &str) -> Option<&mut Project> {
        self.map.get_mut(id)
    }

    pub fn ids(&self) -> Vec<String> {
        self.map.keys().cloned().collect()
    }

    fn project(&self, id: &str) -> Result<&Project, RpcError> {
        let id = id_param(id, "project")?;
        self.map.get(&id).ok_or_else(|| RpcError::app("no-such-project", format!("no project {}", &id[..8])))
    }

    fn project_mut(&mut self, id: &str) -> Result<&mut Project, RpcError> {
        let id = id_param(id, "project")?;
        self.map
            .get_mut(&id)
            .ok_or_else(|| RpcError::app("no-such-project", format!("no project {}", &id[..8])))
    }

    /// The `project.*` methods. `me` is `None` while this device is locked or not enrolled: reads
    /// still answer, writes are refused.
    pub fn call(&mut self, method: &str, p: Value, me: Result<&Me, RpcError>, now: u64) -> Answer {
        match method {
            "project.list" => {
                let person = me.ok().map(|m| m.person.as_str());
                let list: Vec<Value> = self.map.values().map(|p| p.summary_json(person)).collect();
                Ok((json!({"projects": list}), None))
            }
            "project.state" => {
                let p: ProjectParams = params(p)?;
                Ok((self.project(&p.project)?.state_json(me.ok().map(|m| m.person.as_str())), None))
            }
            "project.members" => {
                let p: ProjectParams = params(p)?;
                Ok((self.project(&p.project)?.members_json(), None))
            }
            "project.log" => {
                let p: LogParams = params(p)?;
                Ok((self.project(&p.project)?.log_json(&p)?, None))
            }
            "project.create" => self.create(me?, params(p)?, now),
            "project.invite" => self.invite(me?, params(p)?, now),
            "project.join" => self.join(me?, params(p)?, now),
            "project.ticket" => {
                let p: TicketParams = params(p)?;
                Ok((self.ticket(me.ok().map(|m| m.person.as_str()), &p.ticket, now)?, None))
            }
            "project.append" => {
                let me = me?;
                let p: AppendParams = params(p)?;
                let proj = self.project_mut(&p.project)?;
                let (ops, rep) = proj.append_local(me, p.ops, p.chat, now)?;
                Ok((json!({"ops": ops, "hash": proj.hash()}), Changed::of(proj, &rep)))
            }
            _ => Err(RpcError::not_found(method)),
        }
    }

    fn create(&mut self, me: &Me, p: CreateParams, now: u64) -> Answer {
        if !me.holds_person_key {
            return Err(RpcError::app("no-person-key", "creating a project takes the person key"));
        }
        let name = check_name(&p.name).map_err(|e| RpcError::params(format!("name: {e}")))?;
        let remote = p.remote.map(|r| check_remote(&r)).transpose()?;
        let person_sk = me.person_sk.as_ref().ok_or_else(needs_person_key)?;
        let owner_name = me.person_name.clone().unwrap_or_else(|| "Owner".into());
        let mut clock = Hlc::default();
        let genesis = Entry::genesis(person_sk, &name, &owner_name, clock.tick(now));
        let chain = Chain::from_genesis(genesis.clone()).map_err(rpc_err("bad-state"))?;
        let id = chain.project().to_string();
        let disk = Disk::at(&self.data_dir, &id, self.writer.clone()).map_err(rpc_err("bad-state"))?;
        disk.append_entries(&[genesis]).map_err(rpc_err("bad-state"))?;
        let meta = Meta { v: 1, remote, peers: Vec::new(), clock, joined_ms: now };
        let mut proj = Project::new(chain, meta, Some(disk));
        // A project it has just made: nobody holds anything of it this device does not
        proj.mark_caught_up();
        // The creating device writes its certificate at once, as a joiner's does: until it has a log
        // the members list the owner with no device (the run of 2026-12-20, defect 6)
        let mut rep = Ingest::default();
        proj.announce_device(me, now, &mut rep)?;
        proj.persist_meta();
        let answer = proj.summary_json(Some(&me.person));
        let changed = Changed {
            project: id.clone(),
            hash: proj.hash(),
            items: Vec::new(),
            rebuilt: false,
            ops: rep.added,
            entries: Vec::new(),
        };
        self.map.insert(id, proj);
        Ok((answer, Some(changed)))
    }

    fn invite(&mut self, me: &Me, p: InviteParams, now: u64) -> Answer {
        let proj = self.project_mut(&p.project)?;
        if !me.holds_person_key || me.person != proj.chain.owner() {
            return Err(RpcError::app("not-owner", "only the owner's person key invites"));
        }
        let person = id_param(&p.person, "person")?;
        pk_from_hex(&person).map_err(|e| RpcError::params(format!("person: {e}")))?;
        let name = check_name(&p.name).map_err(|e| RpcError::params(format!("name: {e}")))?;
        // The owner's own person: a ticket for the owner's other devices, which join as the owner.
        // The owner is in from the genesis, so it signs no entry and changes no role; only a device
        // certified by the owner's person key is that person, so only such a device redeems it
        let own = person == me.person;
        let role = match (own, p.role.as_deref()) {
            (true, None) => Role::Owner,
            (true, Some(_)) => {
                return Err(RpcError::params("role: the owner's own devices join as the owner"));
            }
            (false, given) => Role::parse_given(given.unwrap_or("member"))
                .map_err(|e| RpcError::params(format!("role: {e}")))?,
        };
        let ttl = p.ttl_ms.unwrap_or(DEFAULT_INVITE_TTL_MS);
        if ttl == 0 || ttl > MAX_INVITE_TTL_MS {
            return Err(RpcError::params("ttlMs: 1 ms to 30 days"));
        }
        let owner = me.person_sk.clone().ok_or_else(needs_person_key)?;
        let mut rep = Ingest::default();
        // An owner's device of a project made before `create` announced it heals here too
        proj.announce_device(me, now, &mut rep)?;
        // Invited again with the same role: the same membership, a new ticket
        // The owner's role is `owner` from the genesis on, so the owner's own ticket signs no entry
        let body = match proj.chain.role_now(&person) {
            Some(r) if r == role => None,
            Some(_) => Some(MemberBody::Role { person: H::new(person.clone()), role }),
            None => Some(MemberBody::Add { person: H::new(person.clone()), name, role }),
        };
        let entry = body.map(|b| proj.owner_entry(me, b, now, &mut rep));
        let expires_ms = now + ttl;
        // The owner's own ticket is shown as a QR on a screen and cannot be revoked: it names only
        // the device that issued it (`me.peers` starts with this device). The joining device is the
        // owner's and reaches the owner's other devices on its own device sessions; a member's
        // ticket names them all, so the member reaches whichever is up (L4 of the 2026-12-27 review)
        let peers = if own { me.peers.iter().take(1).cloned().collect() } else { me.peers.clone() };
        let ticket = Ticket {
            v: FORMAT_VERSION,
            chain: proj.chain.canonical_entries(),
            invitee: H::new(person),
            role,
            remote: proj.meta.remote.as_deref().map(shareable_remote),
            peers,
            issued_ms: now,
            expires_ms,
            sig: String::new(),
        }
        .sign(&owner);
        proj.persist_meta();
        let changed = Changed::of(proj, &rep);
        Ok((json!({"ticket": ticket.encode(), "expiresMs": expires_ms, "entry": entry}), changed))
    }

    /// `project.ticket`: what an invite holds, checked as `project.join` checks it, without joining.
    /// The core reads it to find the local checkout of the invite's repository before it joins.
    fn ticket(&self, me: Option<&str>, text: &str, now: u64) -> Result<Value, RpcError> {
        let opened = Ticket::open(text).map_err(rpc_err("bad-ticket"))?;
        let t = &opened.ticket;
        let invitee_name = opened
            .chain
            .members_json()
            .into_iter()
            .find(|m| m["person"].as_str() == Some(t.invitee.0.as_str()))
            .and_then(|m| m["name"].as_str().map(str::to_string))
            .unwrap_or_default();
        Ok(json!({
            "project": opened.chain.project(),
            "name": opened.chain.name(),
            "owner": opened.chain.owner(),
            "ownerName": opened.chain.owner_name(),
            "invitee": t.invitee.0,
            "inviteeName": invitee_name,
            "role": t.role.as_str(),
            "remote": t.remote,
            "issuedMs": t.issued_ms,
            "expiresMs": t.expires_ms,
            "expired": t.expires_ms < now,
            "forMe": me.map(|p| p == t.invitee.0),
            "joined": self.map.contains_key(opened.chain.project()),
        }))
    }

    /// `project.leave`: this device forgets a project it is a member of: its replica, its log and
    /// the daemon's repository of its refs. The membership chain is the owner's to sign, so the
    /// person stays listed until the owner removes them. The caller holds the project's round lock,
    /// so no refs round writes into the directory meanwhile.
    ///
    /// An owner's device leaves only when another device of the owner holds the project and is not
    /// revoked (`me.peers` lists the person's live devices), and when it does not hold the person
    /// key: the project must keep a device that changes its membership. Another device "holds the
    /// project" when its ops are in this replica, or when it issued the ticket this device joined
    /// with (the ticket's first peer), which an owner's device that joined has before any op arrives.
    ///
    /// The files go through the writer, after what it holds for them; the caller waits for
    /// [`Written`] once the lock is released.
    pub fn leave(&mut self, me: &Me, project: &str) -> Result<(Value, Written), RpcError> {
        let id = id_param(project, "project")?;
        let proj = self.project(&id)?;
        if proj.chain.owner() == me.person {
            if me.holds_person_key {
                return Err(RpcError::app(
                    "forbidden",
                    "this device holds the owner's person key: the project would be left with no device that changes its members",
                ));
            }
            let live = |d: &str| d != me.device && me.peers.iter().any(|p| p.device.0 == d);
            let issuer = proj.meta.peers.first().map(|p| p.device.0.as_str());
            let other =
                issuer.is_some_and(live) || proj.logs.iter().any(|(d, l)| l.person == me.person && live(d));
            if !other {
                return Err(RpcError::app(
                    "forbidden",
                    "this is the owner's last device in the project: the owner does not leave it",
                ));
            }
        }
        self.map.remove(&id);
        let dir = self.data_dir.join(store::PROJECTS_DIR).join(&id);
        let (now, removed) = self.writer.run(dir.clone(), move || match std::fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        });
        now.map_err(|e| RpcError::app("bad-state", format!("the project's files were not removed: {e:#}")))?;
        Ok((json!({"project": id}), removed))
    }

    fn join(&mut self, me: &Me, p: JoinParams, now: u64) -> Answer {
        let opened = Ticket::open(&p.ticket).map_err(rpc_err("bad-ticket"))?;
        if opened.ticket.invitee.0 != me.person {
            return Err(RpcError::app("not-invitee", "the invite is for another person"));
        }
        if opened.ticket.expires_ms < now {
            return Err(RpcError::app("ticket-expired", "the invite has expired"));
        }
        let remote = match p.remote {
            Some(r) => Some(check_remote(&r)?),
            None => opened.ticket.remote.clone(),
        };
        let id = opened.chain.project().to_string();
        let entries = opened.chain.canonical_entries();
        if let Some(proj) = self.map.get_mut(&id) {
            // Joined already (another invite, or the owner's own device): take what the ticket adds
            let mut rep = proj.merge_entries(entries);
            proj.announce_device(me, now, &mut rep)?;
            for peer in opened.ticket.peers {
                if !proj.meta.peers.iter().any(|x| x.device == peer.device) {
                    proj.meta.peers.push(peer);
                }
            }
            if remote.is_some() {
                proj.meta.remote = remote;
            }
            proj.persist_meta();
            let changed = Changed::of(proj, &rep);
            return Ok((proj.summary_json(Some(&me.person)), changed));
        }
        let disk = Disk::at(&self.data_dir, &id, self.writer.clone()).map_err(rpc_err("bad-state"))?;
        disk.append_entries(&opened.chain.entries()).map_err(rpc_err("bad-state"))?;
        let mut clock = Hlc::default();
        for e in &entries {
            clock.observe(e.at, now);
        }
        let meta = Meta { v: 1, remote, peers: opened.ticket.peers.clone(), clock, joined_ms: now };
        let mut proj = Project::new(opened.chain, meta, Some(disk));
        let mut rep = Ingest::default();
        proj.announce_device(me, now, &mut rep)?;
        proj.persist_meta();
        let answer = proj.summary_json(Some(&me.person));
        let changed = Changed {
            project: id.clone(),
            hash: proj.hash(),
            items: Vec::new(),
            rebuilt: false,
            ops: rep.added,
            entries: Vec::new(),
        };
        self.map.insert(id, proj);
        Ok((answer, Some(changed)))
    }
}

/// A git remote as given: a URL or a path, at most 2 KiB, no control characters.
fn check_remote(r: &str) -> Result<String, RpcError> {
    let r = r.trim();
    if r.is_empty() || r.len() > 2048 || r.chars().any(char::is_control) {
        return Err(RpcError::params("remote: 1 to 2048 bytes, no control characters"));
    }
    Ok(r.to_string())
}

/// A remote as an invite hands it on: a URL without the password or token its user info may carry
/// (`https://<token>@host/…`), which are this person's, never the invitee's; the invitee's own
/// credential helper or keys answer for them. An SSH URL keeps its user name, which is not a secret
/// (`ssh://git@host/…`); scp-like remotes and paths are left as they are.
fn shareable_remote(r: &str) -> String {
    let Some((scheme, rest)) = r.split_once("://") else { return r.to_string() };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, path) = rest.split_at(end);
    let Some((user_info, host)) = authority.rsplit_once('@') else { return r.to_string() };
    // `ssh://`, `git+ssh://`, `ssh+git://`
    let ssh = scheme.to_ascii_lowercase().contains("ssh");
    match user_info.split_once(':').map_or(user_info, |(user, _)| user) {
        user if ssh && !user.is_empty() => format!("{scheme}://{user}@{host}{path}"),
        _ => format!("{scheme}://{host}{path}"),
    }
}

#[cfg(test)]
mod tests;
