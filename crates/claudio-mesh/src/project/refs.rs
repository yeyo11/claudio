//! Durable sync through git refs (plan §7.3, §7.4, §7.6b): each device keeps its own log of a
//! project in one ref of the project's remote, sealed with age, and reads everyone else's.
//!
//! - **One writer per ref.** A device's ref is `refs/claudio/v1/<project>/<device>`, with opaque ids
//!   in both places (below). Only that device writes it, so a push is a fast-forward, except when the
//!   device itself starts the ref over (a new root), which it force-pushes.
//! - **A commit per batch.** Each commit's tree holds one blob, `batch`: a [`Batch`] sealed to the
//!   [`super::sync::Audience`]. A batch carries the device's new ops, the membership entries when
//!   they changed, and a roster of the members' devices with their certificates and addresses.
//! - **Re-keying.** A batch is sealed to every known device of every current member at the time it
//!   is written. A removed member's devices are left out of the next batch on: what they already
//!   fetched stays theirs (plan §7.4). When the audience gains a device (a new member, or a member's
//!   new device), the writer starts its ref over: a new root holding its whole log sealed to the new
//!   audience, so the newcomer reads the history too. Readers see that the old tip is no longer an
//!   ancestor and read the ref again from its root; taking ops is idempotent.
//! - **A round** ([`round`]) fetches the project's refs, reads what changed, takes it through the
//!   same checks as any peer's ops ([`crate::daemon::Daemon::project_ingest`]), then writes and
//!   pushes this device's new batch. Fetching first means a writer seals after it has heard of the
//!   latest removal the remote holds (plan §7.6b).
//! - **Revocations** ([`super::revocation`]) travel beside the device refs, under a namespace a
//!   daemon of 0.26.1 never fetches: one ref per person whose revocations they are,
//!   `refs/claudio/v1r/<project>/<person>` (opaque ids as below), each a single commit holding one
//!   blob sealed to the audience, which leaves the revoked devices out. The person's devices write
//!   it (force-pushed: it carries every record of theirs this device holds, and a device that finds
//!   records of its own missing from it writes it again); every member's daemon reads it each round,
//!   before the device refs, so their ops are judged under it.
//! - **Opaque names.** `<project>` and `<device>` in a ref's name are keyed hashes of the project
//!   id, and of the project and device ids: a reader of the remote who is not a member learns
//!   neither id, nor that one device writes to two projects (plan §7.6b). Commit authors, dates and
//!   messages are fixed ([`super::git`]); sequence ranges live inside the ciphertext.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::git::{self, Git, Pushed};
use super::members::Entry;
use super::op::{H, Op};
use super::seal;
use super::sync::{Refusal, RosterEntry};
use crate::daemon::{Daemon, RpcError};
use crate::keys::{FORMAT_VERSION, now_ms, pk_from_hex};

/// What a sealed batch starts with, once opened
const BATCH_MAGIC: &[u8] = b"claudio-mesh/batch\n";
const REF_PROJECT_CONTEXT: &str = "claudio-mesh 2026-12-18 ref name of a project";
const REF_DEVICE_CONTEXT: &str = "claudio-mesh 2026-12-18 ref name of a device in a project";
const REF_PERSON_CONTEXT: &str = "claudio-mesh 2026-12-26 ref name of a person's revocations in a project";
/// Rounds in a row that read a ref again because some of its ops could not be taken, before it
/// counts as read anyway
pub const MAX_REREADS: u32 = 3;

/// What one commit of a device's ref holds, sealed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Batch {
    pub v: u32,
    pub project: H,
    pub device: H,
    /// A new root: the device's whole log from seq 1
    pub root: bool,
    /// The seq before this batch's first op
    pub after_seq: u64,
    pub ops: Vec<Op>,
    /// Every membership entry the writer held, when they changed since its last batch
    pub entries: Vec<Entry>,
    pub roster: Vec<RosterEntry>,
}

impl Batch {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = BATCH_MAGIC.to_vec();
        out.extend(postcard::to_allocvec(self).expect("postcard encodes a batch"));
        out
    }

    pub fn decode(plain: &[u8]) -> Result<Batch> {
        let Some(body) = plain.strip_prefix(BATCH_MAGIC) else { bail!("not a batch") };
        let b: Batch = postcard::from_bytes(body)?;
        if b.v != FORMAT_VERSION {
            bail!("a batch of version {}", b.v);
        }
        Ok(b)
    }
}

fn opaque(context: &str, material: &[u8]) -> String {
    hex::encode(&blake3::derive_key(context, material)[..16])
}

/// Where every device's ref of a project lives on the remote.
pub fn remote_dir(project: &str) -> String {
    format!("refs/claudio/v1/{}", opaque(REF_PROJECT_CONTEXT, project.as_bytes()))
}

/// Where this daemon's repository keeps what it fetched of them.
pub fn tracking_dir(project: &str) -> String {
    format!("refs/claudio-remote/v1/{}", opaque(REF_PROJECT_CONTEXT, project.as_bytes()))
}

fn device_part(project: &str, device: &str) -> String {
    opaque(REF_DEVICE_CONTEXT, format!("{project}/{device}").as_bytes())
}

/// A device's own ref, the same name here and on the remote.
pub fn own_ref(project: &str, device: &str) -> String {
    format!("{}/{}", remote_dir(project), device_part(project, device))
}

/// Where the revocation refs of a project live on the remote: a namespace 0.26.1 never fetches.
pub fn revocations_remote_dir(project: &str) -> String {
    format!("refs/claudio/v1r/{}", opaque(REF_PROJECT_CONTEXT, project.as_bytes()))
}

/// Where this daemon's repository keeps what it fetched of them.
pub fn revocations_tracking_dir(project: &str) -> String {
    format!("refs/claudio-remote/v1r/{}", opaque(REF_PROJECT_CONTEXT, project.as_bytes()))
}

fn person_part(project: &str, person: &str) -> String {
    opaque(REF_PERSON_CONTEXT, format!("{project}/{person}").as_bytes())
}

/// The ref of one person's revocations in a project, the same name here and on the remote.
pub fn revocations_ref(project: &str, person: &str) -> String {
    format!("{}/{}", revocations_remote_dir(project), person_part(project, person))
}

/// What a round did, as `project.sync` answers it.
#[derive(Debug, Default)]
struct Report {
    refs: usize,
    batches: usize,
    unreadable: usize,
    bad: usize,
    ops: usize,
    entries: usize,
    refused: usize,
    pushed: bool,
    rerooted: bool,
    /// This device's ref was missing or behind on the remote, and was pushed again
    repaired: bool,
    sealed_to: usize,
    /// Revocation records new here, refused, and whether this device wrote its person's ref
    revocations: usize,
    revocations_refused: usize,
    revocations_pushed: bool,
    /// Revocation refs not read this round: of no person the project names, over the size a blob
    /// of records may have, or past the round's budget for them
    revocations_unread: usize,
}

/// The largest blob of revocation records read: a record is the person's list (a few hundred bytes
/// an entry) and one is kept per publisher, so an honest blob is a few KiB. Anything larger is left
/// unread, whoever pushed it.
pub const MAX_REVOCATIONS_BLOB: usize = 4 << 20;
/// What one round reads of the revocation refs, all together, out of [`git::MAX_ROUND_READ`]
pub const MAX_REVOCATIONS_READ: usize = 16 << 20;

/// The largest sealed batch written (plan §7.6d): GitHub warns above 50 MB, and both forges refuse a
/// blob over 100 MiB, after the whole upload. A device's whole log, when its ref starts over, is
/// split into as many commits as it takes.
pub const MAX_BATCH: usize = 32 << 20;

/// The plaintext a sealed batch for `recipients` may hold to stay within `max_sealed`: age's header
/// takes about 100 bytes a recipient (with room for its grease stanza), and its payload 16 bytes of
/// tag per 64 KiB.
pub fn plain_budget(max_sealed: usize, recipients: usize) -> usize {
    let room = max_sealed.saturating_sub(1024 + 160 * recipients);
    room.saturating_sub(room.div_ceil(4096) + 16)
}

/// This device's batches for one push: `ops` (its log from `after_seq + 1`) cut into runs whose
/// batches each encode within [`plain_budget`]. The first carries the membership entries and the
/// roster, and is the root when `root`; the others carry ops only. At least one batch, which may
/// carry no op (the entries or the roster changed).
#[allow(clippy::too_many_arguments)]
pub fn split(
    project: &str,
    device: &str,
    root: bool,
    after_seq: u64,
    ops: &[Op],
    entries: Vec<Entry>,
    roster: &[RosterEntry],
    recipients: usize,
    max_sealed: usize,
) -> Result<Vec<Batch>, RpcError> {
    let budget = plain_budget(max_sealed, recipients);
    let mut cur = Batch {
        v: FORMAT_VERSION,
        project: H::new(project),
        device: H::new(device),
        root,
        after_seq,
        ops: Vec::new(),
        entries,
        roster: roster.to_vec(),
    };
    let rest = |after_seq: u64| Batch {
        v: FORMAT_VERSION,
        project: H::new(project),
        device: H::new(device),
        root: false,
        after_seq,
        ops: Vec::new(),
        entries: Vec::new(),
        roster: Vec::new(),
    };
    // The fixed part of a batch, and room for its ops' count to grow (a varint)
    let fixed = |b: &Batch| b.encode().len() + 10;
    let mut out = Vec::new();
    let mut size = fixed(&cur);
    if size > budget {
        return Err(RpcError::app("batch-too-large", "the membership entries and roster alone fill a batch"));
    }
    for (i, op) in ops.iter().enumerate() {
        let n = postcard::to_allocvec(op).map(|v| v.len()).unwrap_or(usize::MAX);
        if size.saturating_add(n) > budget && !cur.ops.is_empty() {
            out.push(cur);
            cur = rest(after_seq + i as u64);
            size = fixed(&cur);
        }
        if size.saturating_add(n) > budget {
            return Err(RpcError::app(
                "batch-too-large",
                format!("op {} alone fills a batch", after_seq + 1 + i as u64),
            ));
        }
        size += n;
        cur.ops.push(op.clone());
    }
    out.push(cur);
    Ok(out)
}

fn git_err(e: anyhow::Error) -> RpcError {
    RpcError::app("git-failed", format!("{e:#}"))
}

/// `project.sync`: one round now, after any round already running for the project.
pub async fn round(d: &Arc<Daemon>, project: &str) -> Result<Value, RpcError> {
    let project = project.trim().to_ascii_lowercase();
    if project.len() != 64 || hex::decode(&project).is_err() {
        return Err(RpcError::params("project: 64 hex digits"));
    }
    let guard = d.sync.round_lock(&project).lock_owned().await;
    round_locked(d, &project, guard).await
}

/// A round, with the project's round lock held.
pub async fn round_locked(
    d: &Arc<Daemon>,
    project: &str,
    _guard: tokio::sync::OwnedMutexGuard<()>,
) -> Result<Value, RpcError> {
    let r = run(d, project).await;
    match &r {
        Ok(v) => d.sync.record(project, true, v.clone()),
        Err(e) => {
            d.sync.record(project, false, json!({"reason": e.reason, "message": e.message}));
        }
    }
    r
}

/// A ref read in one round: its name, the commit it was read up to, and the (device, seq) of every
/// op it carried.
type MovedRef = (String, String, Vec<(String, u64)>);

/// What one ref's sealed batches held, once opened and decoded.
#[derive(Default)]
struct Opened {
    batches: usize,
    unreadable: usize,
    bad: usize,
    entries: Vec<Entry>,
    ops: Vec<Op>,
    roster: Vec<RosterEntry>,
    /// The device and seq of every op of this project the ref carried
    carried: Vec<(String, u64)>,
}

/// Opens and decodes a ref's batches: CPU only, for a blocking thread.
fn open_batches(identity: &age::x25519::Identity, project: &str, blobs: Vec<Vec<u8>>) -> Opened {
    let mut out = Opened::default();
    for blob in blobs {
        out.batches += 1;
        let plain = match seal::open(identity, &blob) {
            Ok(Some(p)) => p,
            Ok(None) => {
                out.unreadable += 1;
                continue;
            }
            Err(_) => {
                out.bad += 1;
                continue;
            }
        };
        match Batch::decode(&plain) {
            Ok(b) if b.project.0 == project => {
                out.entries.extend(b.entries);
                out.carried.extend(
                    b.ops
                        .iter()
                        .filter(|o| o.project.0 == project && o.check_shape().is_ok())
                        .map(|o| (o.device.0.clone(), o.seq)),
                );
                out.ops.extend(b.ops);
                out.roster.extend(b.roster);
            }
            _ => out.bad += 1,
        }
    }
    out
}

async fn run(d: &Arc<Daemon>, project: &str) -> Result<Value, RpcError> {
    let me = d.project_me()?;
    let remote = d
        .with_projects(|ps| ps.get(project).map(|p| p.meta.remote.clone()))
        .ok_or_else(|| RpcError::app("no-such-project", format!("no project {}", &project[..8])))?
        .ok_or_else(|| RpcError::app("no-remote", "the project has no git remote"))?;
    git::check_url(&remote).map_err(|e| RpcError::app("bad-remote", format!("{e:#}")))?;
    let git = Git::open(&d.sync.project_dir(project).join("git")).await.map_err(git_err)?;
    let (rdir, tdir, mine) = (remote_dir(project), tracking_dir(project), own_ref(project, &me.device));
    let mut rep = Report::default();

    // ---- read: every ref that moved since it was read last ----
    git.fetch(&remote, &rdir, &tdir).await.map_err(git_err)?;
    let identity = seal::identity(&me.device_sk).map_err(|e| RpcError::app("bad-state", format!("{e:#}")))?;
    // The revocations first, so the ops read below are judged under them
    let (mine_on_remote, revocations_read) = if d.revocations_on() {
        read_revocations(d, &git, &remote, project, &me.person, &identity, &mut rep).await?
    } else {
        (None, 0)
    };
    let (read, rereads) = d.sync.with_state(project, |s| (s.read.clone(), s.rereads.clone()));
    // Per ref, its entries: each ref's are merged apart, so the forgeries one writer sends cost
    // that writer's entries their check, never another's (see `Chain::merge`)
    let mut entries: Vec<Vec<Entry>> = Vec::new();
    let mut ops: Vec<Op> = Vec::new();
    let mut roster: Vec<RosterEntry> = Vec::new();
    // Per ref read: the commit it was read up to, and the device and seq of every op it carried
    let mut moved: Vec<MovedRef> = Vec::new();
    // The revocation refs read this round count against the same budget
    let mut budget = git::MAX_ROUND_READ.saturating_sub(revocations_read);
    let mut refs = git.refs(&tdir).await.map_err(git_err)?;
    // Refs whose ops could not all be taken last round are read after the others: whoever can push
    // to the remote must not take the round's read budget from everyone else's refs (a stable
    // sort, so the rest keep their order)
    refs.sort_by_key(|(name, _)| rereads.get(name).copied().unwrap_or(0));
    let present: BTreeSet<String> = refs.iter().map(|(name, _)| name.clone()).collect();
    let tips: Vec<(String, String)> = refs.clone();
    for (name, tip) in refs {
        if read.get(&name) == Some(&tip) {
            continue;
        }
        let (commits, _rerooted) =
            git.commits(&tip, read.get(&name).map(String::as_str)).await.map_err(git_err)?;
        let blobs = git.batches(&commits, &mut budget).await.map_err(git_err)?;
        let Some(upto) = blobs.len().checked_sub(1).map(|i| commits[i].clone()) else { continue };
        rep.refs += 1;
        // Opening and decoding hundreds of MiB takes seconds of CPU: on a runtime worker it would
        // stall every task and the I/O driver with it, and the core kills a daemon that does not
        // answer its liveness probe (CLAUDIO-3)
        let (identity, project_id) = (identity.clone(), project.to_string());
        let opened = tokio::task::spawn_blocking(move || open_batches(&identity, &project_id, blobs))
            .await
            .map_err(|e| RpcError::app("bad-state", format!("reading the refs failed: {e}")))?;
        rep.batches += opened.batches;
        rep.unreadable += opened.unreadable;
        rep.bad += opened.bad;
        ops.extend(opened.ops);
        roster.extend(opened.roster);
        let (its_entries, carried) = (opened.entries, opened.carried);
        entries.push(its_entries);
        moved.push((name, upto, carried));
    }
    // Every ref's ops at once, entries first: an op that needs an entry another ref carries waits
    // for it inside one ingest, never across rounds
    if entries.iter().any(|e| !e.is_empty()) || !ops.is_empty() {
        let mut dedup = BTreeSet::new();
        for group in &mut entries {
            group.retain(|e| dedup.insert(e.id()));
        }
        entries.retain(|g| !g.is_empty());
        // The same for taking them in: merging and projecting a large log is seconds of CPU
        let (d2, project_id) = (d.clone(), project.to_string());
        let ingested = tokio::task::spawn_blocking(move || d2.project_ingest_from(&project_id, entries, ops))
            .await
            .map_err(|e| RpcError::app("bad-state", format!("taking the refs' ops in failed: {e}")))?;
        if let Some(r) = ingested {
            rep.ops = r.added.len();
            rep.entries = r.entries.len();
            rep.refused = r.refused.len();
            d.sync.after_ingest(d, project, &r, None);
        }
    }
    d.sync.absorb_roster(d, project, roster);
    // A ref counts as read only once every op it carried is held, and stored: one that waits (for
    // an entry, an earlier op, its time), was turned away for room, or is in memory only because
    // its log could not be written is read again next round, rather than lost to this device's
    // refs for good. Taking an op twice is a no-op.
    let stored = d.stored().await.is_ok();
    let outcome: Vec<(String, String, bool)> = d.with_projects(|ps| {
        let Some(p) = ps.get(project) else { return Vec::new() };
        moved
            .into_iter()
            .map(|(name, upto, carried)| {
                let settled = stored && carried.iter().all(|(dev, seq)| p.holds_seq(dev, *seq));
                (name, upto, settled)
            })
            .collect()
    });
    let caught_up = d.sync.with_state_saved(project, |s| {
        s.rereads.retain(|name, _| present.contains(name));
        for (name, upto, settled) in outcome {
            if settled {
                s.rereads.remove(&name);
                s.read.insert(name, upto);
                continue;
            }
            // Not for ever, though: ops that can never be taken (a stranger's, a gap never filled,
            // signatures that fail) would make every round read the ref, open it and check it again.
            // After a few rounds it counts as read: what waits stays in memory until what it needs
            // arrives, and the ref is read again when it moves, once, and after the others.
            let n = s.rereads.entry(name.clone()).or_insert(0);
            *n = n.saturating_add(1);
            if *n >= MAX_REREADS {
                s.read.insert(name, upto);
            }
        }
        // Every device ref read to its tip: this device has caught up with the remote
        // (`Project::my_revocation` waits for it, or for a live peer's summary)
        tips.iter().all(|(name, tip)| s.read.get(name) == Some(tip))
    });
    if caught_up {
        d.with_projects(|ps| {
            if let Some(p) = ps.get_mut(project) {
                p.mark_caught_up();
            }
        });
    }

    // ---- write: this device's new batches, sealed to the audience ----
    let aud = d
        .sync
        .audience(d, project)
        .ok_or_else(|| RpcError::app("no-such-project", format!("no project {}", &project[..8])))?;
    let (held, all_entries) = d
        .with_projects(|ps| ps.get(project).map(|p| (p.ops_of(&me.device, 0), p.entries())))
        .ok_or_else(|| RpcError::app("no-such-project", format!("no project {}", &project[..8])))?;
    // What is pushed is stored here first: an op lost in a crash after the push would be signed
    // again with the same seq
    d.stored().await?;
    let st = d.sync.with_state(project, |s| {
        s.dirty_since = None;
        s.clone()
    });
    let local_tip = git.resolve(&mine).await.map_err(git_err)?;
    let own_tracking = format!("{tdir}/{}", device_part(project, &me.device));
    let devices: BTreeSet<String> = aud.devices.keys().cloned().collect();
    let roster_hash =
        blake3::hash(&postcard::to_allocvec(&aud.roster).unwrap_or_default()).to_hex().to_string();
    let reroot = local_tip.is_none() || local_tip != st.tip || !devices.is_subset(&st.sealed_to);
    let nothing_new = !reroot
        && held.len() as u64 == st.pushed_seq
        && all_entries.len() == st.pushed_entries
        && Some(&roster_hash) == st.roster_hash.as_ref();
    // What a push would carry: the host that refused it is not asked again until it changes
    let what = format!(
        "{}:{}:{roster_hash}:{}",
        held.len(),
        all_entries.len(),
        blake3::hash(&postcard::to_allocvec(&devices).unwrap_or_default()).to_hex()
    );
    if let Some(r) = st.refused.as_ref().filter(|r| r.what == what) {
        return Err(RpcError::app("push-refused", r.message.clone()));
    }
    // A failed push leaves this device's local ref where the last push that went through left it,
    // so the next round adds to what the remote holds instead of starting the ref over
    let failed = |e: RpcError| {
        let git = &git;
        let mine = &mine;
        let tip = st.tip.clone();
        async move {
            if let Err(e) = git.set_ref(mine, tip.as_deref()).await {
                eprintln!("claudio-mesh: project {}: could not reset its ref: {e:#}", &project[..8]);
            }
            match e.reason {
                Some("push-refused") => {
                    d.sync.with_state_saved(project, |s| {
                        s.refused =
                            Some(Refusal { what: what.clone(), message: e.message.clone(), at_ms: now_ms() });
                    });
                }
                _ => d.sync.mark_dirty(project),
            }
            Err::<Value, _>(e)
        }
    };
    let mut tip = st.tip.clone();
    if !nothing_new {
        let recipients: Vec<_> =
            devices.iter().filter_map(|dev| seal::recipient(&pk_from_hex(dev).ok()?).ok()).collect();
        let max = MAX_BATCH;
        let write = |root: bool| {
            let (git, mine, recipients, held, aud, device) =
                (&git, &mine, &recipients, &held, &aud, &me.device);
            let parent = if root { None } else { local_tip.clone() };
            let (after_seq, ops) =
                if root { (0, &held[..]) } else { (st.pushed_seq, &held[st.pushed_seq as usize..]) };
            let entries =
                if root || all_entries.len() != st.pushed_entries { all_entries.clone() } else { Vec::new() };
            async move {
                let batches = split(
                    project,
                    device,
                    root,
                    after_seq,
                    ops,
                    entries,
                    &aud.roster,
                    recipients.len(),
                    max,
                )?;
                let mut parent = parent;
                for b in batches {
                    let sealed = seal::seal(recipients, &b.encode())
                        .map_err(|e| RpcError::app("bad-state", format!("{e:#}")))?;
                    if sealed.len() > max {
                        return Err(RpcError::app(
                            "batch-too-large",
                            format!("a sealed batch of {} bytes, over {max}", sealed.len()),
                        ));
                    }
                    parent = Some(git.write_batch(mine, parent.as_deref(), &sealed).await.map_err(git_err)?);
                }
                Ok::<_, RpcError>(parent.expect("at least one batch"))
            }
        };
        let mut commit = match write(reroot).await {
            Ok(c) => c,
            Err(e) => return failed(e).await,
        };
        rep.rerooted = reroot;
        let refused = |m: String| RpcError::app("push-refused", format!("the host refused the push: {m}"));
        match git.push(&remote, &mine, reroot).await {
            Ok(Pushed::Ok) => {}
            // The remote holds another history of this device's ref (this device's data was restored
            // from an older copy, say): what it held was read above, so the device starts it over.
            // Only another history does: a push the host refused would be refused again.
            Ok(Pushed::Rejected(_)) if !reroot => {
                commit = match write(true).await {
                    Ok(c) => c,
                    Err(e) => return failed(e).await,
                };
                rep.rerooted = true;
                match git.push(&remote, &mine, true).await {
                    Ok(Pushed::Ok) => {}
                    Ok(Pushed::Rejected(line)) => {
                        return failed(RpcError::app("git-failed", format!("the push was refused: {line}")))
                            .await;
                    }
                    Ok(Pushed::Refused(m)) => return failed(refused(m)).await,
                    Err(e) => return failed(git_err(e)).await,
                }
            }
            Ok(Pushed::Rejected(line)) => {
                return failed(RpcError::app("git-failed", format!("the push was refused: {line}"))).await;
            }
            Ok(Pushed::Refused(m)) => return failed(refused(m)).await,
            Err(e) => return failed(git_err(e)).await,
        }
        rep.pushed = true;
        tip = Some(commit.clone());
        d.sync.with_state_saved(project, |s| {
            s.tip = Some(commit.clone());
            s.pushed_seq = held.len() as u64;
            s.pushed_entries = all_entries.len();
            s.sealed_to = devices.clone();
            s.roster_hash = Some(roster_hash.clone());
            s.refused = None;
            s.read.insert(own_tracking, commit);
        });
    } else if let Some(mine_tip) = st.tip.clone() {
        // ---- repair: this device's ref missing or behind on the remote ----
        // Hosts protect none of these refs (plan §7.6d): anyone who may push may delete or rewind
        // one. Readers keep what they read, but a device that joins later could not read this one's
        // history until its next write, so the ref goes back now. Only missing or behind: a ref
        // ahead of this device's state is another history, which the next write's push meets.
        let on_remote = git.resolve(&own_tracking).await.map_err(git_err)?;
        let behind = match &on_remote {
            None => true,
            Some(c) if *c == mine_tip => false,
            Some(c) => git.is_ancestor(c, &mine_tip).await.map_err(git_err)?,
        };
        if behind {
            match git.push(&remote, &mine, false).await {
                Ok(Pushed::Ok) => {
                    rep.repaired = true;
                    d.sync.with_state_saved(project, |s| {
                        s.read.insert(own_tracking, mine_tip);
                    });
                }
                Ok(Pushed::Rejected(line)) => {
                    return failed(RpcError::app("git-failed", format!("the push was refused: {line}")))
                        .await;
                }
                Ok(Pushed::Refused(m)) => {
                    return failed(RpcError::app("push-refused", format!("the host refused the push: {m}")))
                        .await;
                }
                Err(e) => return failed(git_err(e)).await,
            }
        }
    }
    rep.sealed_to = devices.len();
    if d.revocations_on() {
        write_revocations(d, &git, &remote, project, &me.person, &devices, mine_on_remote, &mut rep).await;
    }
    let hash = d.with_projects(|ps| ps.get(project).map(|p| p.hash())).unwrap_or_default();
    Ok(json!({
        "project": project,
        "refs": rep.refs,
        "batches": rep.batches,
        "unreadable": rep.unreadable,
        "bad": rep.bad,
        "ops": rep.ops,
        "entries": rep.entries,
        "refused": rep.refused,
        "pushed": rep.pushed,
        "rerooted": rep.rerooted,
        "repaired": rep.repaired,
        "sealedTo": rep.sealed_to,
        "revocations": rep.revocations,
        "revocationsRefused": rep.revocations_refused,
        "revocationsPushed": rep.revocations_pushed,
        "revocationsUnread": rep.revocations_unread,
        "tip": tip,
        "hash": hash,
    }))
}

/// What this device's person's revocation ref held on the remote, as read this round: its commit,
/// and the ids of the records it carried (none when it could not be opened here).
type MineOnRemote = Option<(String, Option<BTreeSet<String>>)>;

/// Fetches the project's revocation refs and takes every record they carry. Anyone who can push to
/// the remote decides what the namespace holds (M3 of the 2026-12-27 review): only the ref of a
/// person the project names is read, a blob over [`MAX_REVOCATIONS_BLOB`] is left unread, the refs
/// share [`MAX_REVOCATIONS_READ`] a round, and a tip read once is not read again. Records are
/// checked before the projects' lock is taken, so a forgery costs its check once per tip and holds
/// no RPC up. Answers this device's person's ref as read, and the bytes read.
async fn read_revocations(
    d: &Arc<Daemon>,
    git: &Git,
    remote: &str,
    project: &str,
    person: &str,
    identity: &age::x25519::Identity,
    rep: &mut Report,
) -> Result<(MineOnRemote, usize), RpcError> {
    let (vr, vt) = (revocations_remote_dir(project), revocations_tracking_dir(project));
    git.fetch(remote, &vr, &vt).await.map_err(git_err)?;
    let mine = format!("{vt}/{}", person_part(project, person));
    let expected: BTreeSet<String> = d
        .with_projects(|ps| {
            ps.get(project).map(|p| {
                p.chain().named_persons().map(|n| format!("{vt}/{}", person_part(project, n))).collect()
            })
        })
        .unwrap_or_default();
    let memo = d.sync.with_state(project, |s| s.revocations_read.clone());
    let mut read_now: BTreeMap<String, (String, Option<BTreeSet<String>>)> = BTreeMap::new();
    let mut mine_on_remote = None;
    let mut records = Vec::new();
    let mut budget = MAX_REVOCATIONS_READ;
    for (name, tip) in git.refs(&vt).await.map_err(git_err)? {
        if !expected.contains(&name) {
            rep.revocations_unread += 1;
            continue;
        }
        if let Some((read_tip, ids)) = memo.get(&name)
            && *read_tip == tip
        {
            if name == mine {
                mine_on_remote = Some((tip.clone(), ids.clone()));
            }
            read_now.insert(name, (tip, ids.clone()));
            continue;
        }
        let mut allowed = budget.min(MAX_REVOCATIONS_BLOB);
        let before = allowed;
        let blobs = git.batches(std::slice::from_ref(&tip), &mut allowed).await.map_err(git_err)?;
        budget -= before - allowed;
        let Some(blob) = blobs.first().filter(|b| !b.is_empty()) else {
            // Too large, or past the round's budget: read again at a later round only if it moves
            // or the budget allows, so it is not remembered as read
            rep.revocations_unread += 1;
            continue;
        };
        let opened = seal::open(identity, blob)
            .ok()
            .flatten()
            .and_then(|plain| super::revocation::decode_blob(&plain).ok());
        let ids: Option<BTreeSet<String>> = opened.as_ref().map(|rs| rs.iter().map(|r| r.id()).collect());
        if name == mine {
            mine_on_remote = Some((tip.clone(), ids.clone()));
        }
        read_now.insert(name, (tip, ids));
        // One sealed before this device joined the audience is read once its writer seals it again
        records.extend(opened.unwrap_or_default());
    }
    // Checked here, outside the projects' lock: what does not check out never reaches it
    let mut checked = Vec::with_capacity(records.len());
    for r in records {
        match r.check(project) {
            Ok(_) => checked.push(r),
            Err(e) => {
                rep.revocations_refused += 1;
                let short = r.publisher.device.get(..8).unwrap_or("?").to_string();
                eprintln!("claudio-mesh: project {}: refused a revocation: {short}: {e:#}", &project[..8]);
            }
        }
    }
    if !checked.is_empty()
        && let Some((added, refused, _)) = d.project_revocations_in(project, checked, None)
    {
        rep.revocations += added;
        rep.revocations_refused += refused;
    }
    d.sync.with_state_saved(project, |s| s.revocations_read = read_now);
    Ok((mine_on_remote, MAX_REVOCATIONS_READ - budget))
}

/// Writes this device's person's revocation ref when the remote lacks a record of theirs this device
/// holds, or when the blob this device pushed last was sealed to another audience. A failure is
/// reported, not raised: the round's own push went through.
#[allow(clippy::too_many_arguments)]
async fn write_revocations(
    d: &Arc<Daemon>,
    git: &Git,
    remote: &str,
    project: &str,
    person: &str,
    devices: &BTreeSet<String>,
    on_remote: MineOnRemote,
    rep: &mut Report,
) {
    let records =
        d.with_projects(|ps| ps.get(project).map(|p| p.revocations().records_of(person))).unwrap_or_default();
    if records.is_empty() {
        return;
    }
    let ids: BTreeSet<String> = records.iter().map(|r| r.id()).collect();
    let (last_tip, last_sealed) =
        d.sync.with_state(project, |s| (s.revocations_tip.clone(), s.revocations_sealed_to.clone()));
    let needed = match &on_remote {
        None | Some((_, None)) => true,
        Some((tip, Some(held))) => {
            !ids.is_subset(held) || (Some(tip) == last_tip.as_ref() && *devices != last_sealed)
        }
    };
    if !needed {
        return;
    }
    let name = revocations_ref(project, person);
    let recipients: Vec<_> =
        devices.iter().filter_map(|dev| seal::recipient(&pk_from_hex(dev).ok()?).ok()).collect();
    let r = async {
        let sealed = seal::seal(&recipients, &super::revocation::encode_blob(&records))?;
        let commit = git.write_batch(&name, None, &sealed).await?;
        match git.push(remote, &name, true).await? {
            Pushed::Ok => Ok(commit),
            Pushed::Rejected(m) | Pushed::Refused(m) => bail!("the push was refused: {m}"),
        }
    }
    .await;
    match r {
        Ok(commit) => {
            rep.revocations_pushed = true;
            d.sync.with_state_saved(project, |s| {
                s.revocations_tip = Some(commit);
                s.revocations_sealed_to = devices.clone();
            });
        }
        Err(e) => eprintln!("claudio-mesh: project {}: revocations not pushed: {e:#}", &project[..8]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ref_names_are_opaque_and_one_per_device_and_project() {
        let p1 = "ab".repeat(32);
        let p2 = "cd".repeat(32);
        let dev = "ef".repeat(32);
        let a = own_ref(&p1, &dev);
        let b = own_ref(&p2, &dev);
        assert!(a.starts_with(&format!("{}/", remote_dir(&p1))));
        assert!(!a.contains(&p1) && !a.contains(&dev), "{a}");
        // One device in two projects: nothing in the names ties the two
        assert_ne!(a.rsplit('/').next(), b.rsplit('/').next());
        assert_eq!(a, own_ref(&p1, &dev));
        assert_eq!(remote_dir(&p1).replace("refs/claudio/", "refs/claudio-remote/"), tracking_dir(&p1));
    }

    #[test]
    fn a_log_over_the_cap_is_split_and_each_sealed_batch_stays_under_it() {
        use crate::project::hlc::Hlc;
        use crate::project::op::Body;
        let device = iroh::SecretKey::generate();
        let dev = crate::keys::pk_hex(&device.public());
        let (project, person, members) = ("ab".repeat(32), "cd".repeat(32), "ef".repeat(32));
        let mut ops: Vec<Op> = Vec::new();
        for seq in 1..=40u64 {
            let prev = ops.last().map(Op::id);
            let body = Body::Post { text: "x".repeat(10_000) };
            ops.push(Op::signed(
                &device,
                &project,
                &person,
                seq,
                prev,
                Hlc::new(seq, 0),
                &members,
                None,
                body,
            ));
        }
        let to: Vec<_> =
            (0..3).map(|_| seal::recipient(&iroh::SecretKey::generate().public()).unwrap()).collect();
        // 400 KB of ops against a cap of 64 KiB: several batches, each sealed within it, in order
        let max = 64 << 10;
        let batches = split(&project, &dev, true, 0, &ops, Vec::new(), &[], to.len(), max).unwrap();
        assert!(batches.len() >= 7, "{}", batches.len());
        assert!(batches[0].root && batches[1..].iter().all(|b| !b.root));
        let mut seq = 0;
        for b in &batches {
            assert_eq!(b.after_seq, seq);
            assert!(!b.ops.is_empty());
            seq += b.ops.len() as u64;
            let sealed = seal::seal(&to, &b.encode()).unwrap();
            assert!(sealed.len() <= max, "{} over {max}", sealed.len());
        }
        assert_eq!(seq, 40);
        let back: Vec<Op> = batches.into_iter().flat_map(|b| b.ops).collect();
        assert_eq!(back, ops);
        // Under the cap, one batch; with no op, one batch still (entries or roster changed)
        assert_eq!(
            split(&project, &dev, false, 40, &ops[..2], Vec::new(), &[], 3, MAX_BATCH).unwrap().len(),
            1
        );
        assert_eq!(split(&project, &dev, false, 40, &[], Vec::new(), &[], 3, MAX_BATCH).unwrap().len(), 1);
        // An op that alone fills a batch cannot be written
        let e = split(&project, &dev, true, 0, &ops, Vec::new(), &[], 3, 8 << 10).unwrap_err();
        assert_eq!(e.reason, Some("batch-too-large"));
    }

    #[test]
    fn a_batch_round_trips_and_a_foreign_blob_is_refused() {
        let b = Batch {
            v: FORMAT_VERSION,
            project: H::new("ab".repeat(32)),
            device: H::new("cd".repeat(32)),
            root: true,
            after_seq: 0,
            ops: Vec::new(),
            entries: Vec::new(),
            roster: Vec::new(),
        };
        assert_eq!(Batch::decode(&b.encode()).unwrap(), b);
        assert!(Batch::decode(b"something else").is_err());
    }
}
