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
//! - **Opaque names.** `<project>` and `<device>` in a ref's name are keyed hashes of the project
//!   id, and of the project and device ids: a reader of the remote who is not a member learns
//!   neither id, nor that one device writes to two projects (plan §7.6b). Commit authors, dates and
//!   messages are fixed ([`super::git`]); sequence ranges live inside the ciphertext.

use std::collections::BTreeSet;
use std::sync::Arc;

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::git::{self, Git, Pushed};
use super::members::Entry;
use super::op::{H, Op};
use super::seal;
use super::sync::RosterEntry;
use crate::daemon::{Daemon, RpcError};
use crate::keys::{FORMAT_VERSION, pk_from_hex};

/// What a sealed batch starts with, once opened
const BATCH_MAGIC: &[u8] = b"claudio-mesh/batch\n";
const REF_PROJECT_CONTEXT: &str = "claudio-mesh 2026-12-18 ref name of a project";
const REF_DEVICE_CONTEXT: &str = "claudio-mesh 2026-12-18 ref name of a device in a project";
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
    sealed_to: usize,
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
    let (read, rereads) = d.sync.with_state(project, |s| (s.read.clone(), s.rereads.clone()));
    // Per ref, its entries: each ref's are merged apart, so the forgeries one writer sends cost
    // that writer's entries their check, never another's (see `Chain::merge`)
    let mut entries: Vec<Vec<Entry>> = Vec::new();
    let mut ops: Vec<Op> = Vec::new();
    let mut roster: Vec<RosterEntry> = Vec::new();
    // Per ref read: the commit it was read up to, and the device and seq of every op it carried
    let mut moved: Vec<MovedRef> = Vec::new();
    let mut budget = git::MAX_ROUND_READ;
    let mut refs = git.refs(&tdir).await.map_err(git_err)?;
    // Refs whose ops could not all be taken last round are read after the others: whoever can push
    // to the remote must not take the round's read budget from everyone else's refs (a stable
    // sort, so the rest keep their order)
    refs.sort_by_key(|(name, _)| rereads.get(name).copied().unwrap_or(0));
    let present: BTreeSet<String> = refs.iter().map(|(name, _)| name.clone()).collect();
    for (name, tip) in refs {
        if read.get(&name) == Some(&tip) {
            continue;
        }
        let (commits, _rerooted) =
            git.commits(&tip, read.get(&name).map(String::as_str)).await.map_err(git_err)?;
        let blobs = git.batches(&commits, &mut budget).await.map_err(git_err)?;
        let Some(upto) = blobs.len().checked_sub(1).map(|i| commits[i].clone()) else { continue };
        rep.refs += 1;
        let mut carried = Vec::new();
        let mut its_entries = Vec::new();
        for blob in blobs {
            rep.batches += 1;
            let plain = match seal::open(&identity, &blob) {
                Ok(Some(p)) => p,
                Ok(None) => {
                    rep.unreadable += 1;
                    continue;
                }
                Err(_) => {
                    rep.bad += 1;
                    continue;
                }
            };
            match Batch::decode(&plain) {
                Ok(b) if b.project.0 == project => {
                    its_entries.extend(b.entries);
                    carried.extend(
                        b.ops
                            .iter()
                            .filter(|o| o.project.0 == project && o.check_shape().is_ok())
                            .map(|o| (o.device.0.clone(), o.seq)),
                    );
                    ops.extend(b.ops);
                    roster.extend(b.roster);
                }
                _ => rep.bad += 1,
            }
        }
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
        if let Some(r) = d.project_ingest_from(project, entries, ops) {
            rep.ops = r.added.len();
            rep.entries = r.entries.len();
            rep.refused = r.refused.len();
            d.sync.after_ingest(d, project, &r, None);
        }
    }
    d.sync.absorb_roster(d, project, roster);
    // A ref counts as read only once every op it carried is held: one that waits (for an entry, an
    // earlier op, its time) or was turned away for room is read again next round, rather than lost
    // to this device's refs for good. Taking an op twice is a no-op.
    let outcome: Vec<(String, String, bool)> = d.with_projects(|ps| {
        let Some(p) = ps.get(project) else { return Vec::new() };
        moved
            .into_iter()
            .map(|(name, upto, carried)| {
                let settled = carried.iter().all(|(dev, seq)| p.holds_seq(dev, *seq));
                (name, upto, settled)
            })
            .collect()
    });
    d.sync.with_state_saved(project, |s| {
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
    });

    // ---- write: this device's new batch, sealed to the audience ----
    let aud = d
        .sync
        .audience(d, project)
        .ok_or_else(|| RpcError::app("no-such-project", format!("no project {}", &project[..8])))?;
    let (held, all_entries) = d
        .with_projects(|ps| ps.get(project).map(|p| (p.ops_of(&me.device, 0), p.entries())))
        .ok_or_else(|| RpcError::app("no-such-project", format!("no project {}", &project[..8])))?;
    let st = d.sync.with_state(project, |s| {
        s.dirty_since = None;
        s.clone()
    });
    let local_tip = git.resolve(&mine).await.map_err(git_err)?;
    let devices: BTreeSet<String> = aud.devices.keys().cloned().collect();
    let roster_hash =
        blake3::hash(&postcard::to_allocvec(&aud.roster).unwrap_or_default()).to_hex().to_string();
    let reroot = local_tip.is_none() || local_tip != st.tip || !devices.is_subset(&st.sealed_to);
    let nothing_new = !reroot
        && held.len() as u64 == st.pushed_seq
        && all_entries.len() == st.pushed_entries
        && Some(&roster_hash) == st.roster_hash.as_ref();
    let mut tip = st.tip.clone();
    if !nothing_new {
        let recipients: Vec<_> =
            devices.iter().filter_map(|dev| seal::recipient(&pk_from_hex(dev).ok()?).ok()).collect();
        let batch = |root: bool| Batch {
            v: FORMAT_VERSION,
            project: H::new(project),
            device: H::new(me.device.clone()),
            root,
            after_seq: if root { 0 } else { st.pushed_seq },
            ops: if root {
                held.clone()
            } else {
                held.iter().skip(st.pushed_seq as usize).cloned().collect()
            },
            entries: if root || all_entries.len() != st.pushed_entries {
                all_entries.clone()
            } else {
                Vec::new()
            },
            roster: aud.roster.clone(),
        };
        let write = |root: bool| {
            let git = &git;
            let mine = &mine;
            let recipients = &recipients;
            let parent = if root { None } else { local_tip.clone() };
            let b = batch(root);
            async move {
                let sealed = seal::seal(recipients, &b.encode())
                    .map_err(|e| RpcError::app("bad-state", format!("{e:#}")))?;
                git.write_batch(mine, parent.as_deref(), &sealed).await.map_err(git_err)
            }
        };
        let mut commit = write(reroot).await?;
        rep.rerooted = reroot;
        match git.push(&remote, &mine, reroot).await {
            Ok(Pushed::Ok) => {}
            // The remote holds another history of this device's ref (this device's data was restored
            // from an older copy, say): what it held was read above, so the device starts it over
            Ok(Pushed::Rejected(_)) if !reroot => {
                commit = write(true).await?;
                rep.rerooted = true;
                if let Pushed::Rejected(line) = git.push(&remote, &mine, true).await.map_err(git_err)? {
                    d.sync.mark_dirty(project);
                    return Err(RpcError::app("git-failed", format!("the push was refused: {line}")));
                }
            }
            Ok(Pushed::Rejected(line)) => {
                d.sync.mark_dirty(project);
                return Err(RpcError::app("git-failed", format!("the push was refused: {line}")));
            }
            Err(e) => {
                d.sync.mark_dirty(project);
                return Err(git_err(e));
            }
        }
        rep.pushed = true;
        tip = Some(commit.clone());
        let own_tracking = format!("{tdir}/{}", device_part(project, &me.device));
        d.sync.with_state_saved(project, |s| {
            s.tip = Some(commit.clone());
            s.pushed_seq = held.len() as u64;
            s.pushed_entries = all_entries.len();
            s.sealed_to = devices.clone();
            s.roster_hash = Some(roster_hash.clone());
            s.read.insert(own_tracking, commit);
        });
    }
    rep.sealed_to = devices.len();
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
        "sealedTo": rep.sealed_to,
        "tip": tip,
        "hash": hash,
    }))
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
