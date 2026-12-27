//! Moving a shared project's ops between devices (plan §7.3, §7.4, §7.6b, §7.6c): durable through
//! per-device git refs sealed with age ([`super::refs`]), live over iroh between the online devices
//! of members ([`super::live`]). This module keeps what both need, per project:
//!
//! - the **devices of members** this device has heard of, from the log's certificates, the refs'
//!   rosters, live sessions and the invite, with where they were last reachable;
//! - the **audience**: the devices a batch is sealed to, every known device of every current member
//!   but the devices their person revoked;
//! - the state of the refs: what this device pushed and to whom it was sealed, and the commit read
//!   last of every other device's ref.
//!
//! It is kept in `projects/<id>/sync.json` (0600): this device's own, never replicated, and holding
//! nothing secret (certificates and addresses only). It is read before `states` is taken and written
//! through the daemon's writer thread ([`crate::writer`]), so no disk work happens under that lock.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::store::PROJECTS_DIR;
use super::{Changed, Ingest, live};
use crate::daemon::Daemon;
use crate::keys::{DeviceCert, now_ms};
use crate::writer::Writer;

const SYNC_FILE: &str = "sync.json";
/// Devices remembered per project; a roster past this is cut
pub const MAX_KNOWN: usize = 1024;
/// How often the background loop looks for work
const TICK: Duration = Duration::from_millis(250);

/// A device of a member, as far as this device knows.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    pub person: String,
    #[serde(default)]
    pub cert: Option<DeviceCert>,
    #[serde(default)]
    pub addrs: Vec<SocketAddr>,
    #[serde(default)]
    pub relay: Option<String>,
}

/// A device and where it is reachable, as rosters carry it: its certificate proves whose it is, the
/// addresses are hints that the connection's handshake checks.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct RosterEntry {
    pub cert: DeviceCert,
    pub addrs: Vec<SocketAddr>,
    pub relay: Option<String>,
}

/// One project's sync state on this device.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub v: u32,
    /// The commit this device's own ref pointed at after its last push
    #[serde(default)]
    pub tip: Option<String>,
    /// This device's ops in the ref (its seq at the last push)
    #[serde(default)]
    pub pushed_seq: u64,
    /// Membership entries held at the last push
    #[serde(default)]
    pub pushed_entries: usize,
    /// The devices the ref's batches since its root were sealed to
    #[serde(default)]
    pub sealed_to: BTreeSet<String>,
    #[serde(default)]
    pub roster_hash: Option<String>,
    /// Per remote-tracking ref, the commit read last
    #[serde(default)]
    pub read: BTreeMap<String, String>,
    /// Per remote-tracking ref, the rounds in a row that read it and could not take all its ops
    #[serde(default)]
    pub rereads: BTreeMap<String, u32>,
    #[serde(default)]
    pub known: BTreeMap<String, Known>,
    /// The host refused the last push of this device's ref (plan §7.6d): what was pushed, and the
    /// host's words. The same push is not tried again until something new is written.
    #[serde(default)]
    pub refused: Option<Refusal>,
    /// The commit this device last pushed to its person's ref of revocations, and the devices that
    /// blob was sealed to
    #[serde(default)]
    pub revocations_tip: Option<String>,
    #[serde(default)]
    pub revocations_sealed_to: BTreeSet<String>,
    /// Per revocation ref read, the commit read last and the ids of the records it carried (none
    /// when it could not be opened here): a tip read once is not read, opened or checked again
    #[serde(default)]
    pub revocations_read: BTreeMap<String, (String, Option<BTreeSet<String>>)>,
    /// A local change not pushed yet, since when
    #[serde(skip)]
    pub dirty_since: Option<Instant>,
    #[serde(skip)]
    pub next_round: Option<Instant>,
    /// The last round: when, and its report or its error
    #[serde(skip)]
    pub last: Option<Value>,
}

/// A push the host refused: a key of what it carried, and the host's message.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Refusal {
    pub what: String,
    pub message: String,
    pub at_ms: u64,
}

/// Who a project's batches are sealed to, and the roster that tells the readers.
#[derive(Debug, Default)]
pub struct Audience {
    /// Device → person: every known device of every current member, this one included
    pub devices: BTreeMap<String, String>,
    pub roster: Vec<RosterEntry>,
}

pub struct Sync {
    data_dir: PathBuf,
    writer: Writer,
    /// The background round's period (`None`: only when asked, with `project.sync`)
    pub every: Option<Duration>,
    /// How long after a local write the background round pushes it
    pub debounce: Duration,
    states: Mutex<HashMap<String, State>>,
    rounds: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub live: live::Live,
}

impl Sync {
    pub fn new(data_dir: PathBuf, writer: Writer, every: Option<Duration>, debounce: Duration) -> Sync {
        Sync {
            data_dir,
            writer,
            every,
            debounce,
            states: Mutex::new(HashMap::new()),
            rounds: Mutex::new(HashMap::new()),
            live: live::Live::default(),
        }
    }

    pub fn project_dir(&self, project: &str) -> PathBuf {
        self.data_dir.join(PROJECTS_DIR).join(project)
    }

    /// `states`, with this project's state in it: read from its file on first use, before the lock
    /// is taken (a state read meanwhile by another caller wins, being the same file).
    fn states_with(&self, project: &str) -> std::sync::MutexGuard<'_, HashMap<String, State>> {
        {
            let all = self.states.lock().unwrap();
            if all.contains_key(project) {
                return all;
            }
        }
        let read = self.load(project);
        let mut all = self.states.lock().unwrap();
        all.entry(project.to_string()).or_insert(read);
        all
    }

    /// A project's state, read from its file on first use. A leaf lock.
    pub fn with_state<R>(&self, project: &str, f: impl FnOnce(&mut State) -> R) -> R {
        let mut all = self.states_with(project);
        let st = all.get_mut(project).expect("put there by states_with");
        f(st)
    }

    /// Like [`Self::with_state`], then the state written back.
    pub fn with_state_saved<R>(&self, project: &str, f: impl FnOnce(&mut State) -> R) -> R {
        let mut all = self.states_with(project);
        let st = all.get_mut(project).expect("put there by states_with");
        let r = f(st);
        self.save(project, st);
        r
    }

    fn load(&self, project: &str) -> State {
        let path = self.project_dir(project).join(SYNC_FILE);
        match std::fs::read(&path) {
            Ok(b) => serde_json::from_slice(&b).unwrap_or_else(|e| {
                eprintln!("claudio-mesh: {} unreadable, starting over: {e}", path.display());
                State { v: 1, ..Default::default() }
            }),
            Err(_) => State { v: 1, ..Default::default() },
        }
    }

    /// A snapshot handed to the writer; a project whose directory is gone (left) is not written.
    fn save(&self, project: &str, st: &State) {
        let path = self.project_dir(project).join(SYNC_FILE);
        if let Err(e) = self.writer.save_json(path, st.clone(), false).0 {
            eprintln!("claudio-mesh: could not save the sync state of {}: {e:#}", &project[..8]);
        }
    }

    /// One round at a time per project: the refs' local state is read and written by one.
    pub fn round_lock(&self, project: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.rounds.lock().unwrap().entry(project.to_string()).or_default().clone()
    }

    /// A project this device left: its state goes, so no background round runs for it.
    pub fn forget(&self, project: &str) {
        self.states.lock().unwrap().remove(project);
        self.rounds.lock().unwrap().remove(project);
    }

    /// Whether a project's state is held in memory, for the tests.
    #[cfg(test)]
    pub(crate) fn holds_state(&self, project: &str) -> bool {
        self.states.lock().unwrap().contains_key(project)
    }

    pub fn mark_dirty(&self, project: &str) {
        self.with_state(project, |s| {
            s.dirty_since.get_or_insert_with(Instant::now);
        });
    }

    /// Learns devices from a roster: each certificate must check out and be of a current member of
    /// the project. Addresses are hints, taken as they come.
    pub fn absorb_roster(&self, d: &Daemon, project: &str, roster: Vec<RosterEntry>) {
        let me = d.device_id();
        let roster: Vec<RosterEntry> = roster
            .into_iter()
            .filter(|r| Some(&r.cert.device) != me.as_ref() && r.cert.verify().is_ok())
            .collect();
        if roster.is_empty() {
            return;
        }
        let members: HashSet<String> = d.with_projects(|ps| {
            let Some(p) = ps.get(project) else { return HashSet::new() };
            roster
                .iter()
                .map(|r| r.cert.person.clone())
                .filter(|person| p.chain().role_now(person).is_some())
                .collect()
        });
        let roster: Vec<RosterEntry> =
            roster.into_iter().filter(|r| members.contains(&r.cert.person)).collect();
        if roster.is_empty() {
            return;
        }
        self.with_state(project, |s| {
            let mut changed = false;
            for r in roster {
                if !s.known.contains_key(&r.cert.device) && s.known.len() >= MAX_KNOWN {
                    continue;
                }
                let k = s.known.entry(r.cert.device.clone()).or_insert_with(|| Known {
                    person: r.cert.person.clone(),
                    cert: None,
                    addrs: Vec::new(),
                    relay: None,
                });
                let before = k.clone();
                k.person = r.cert.person.clone();
                k.cert = Some(r.cert);
                if !r.addrs.is_empty() {
                    k.addrs = r.addrs.into_iter().take(8).collect();
                }
                if r.relay.is_some() {
                    k.relay = r.relay;
                }
                changed |= *k != before;
            }
            if changed {
                self.save(project, s);
            }
        });
    }

    /// Every known device of every current member of the project, and the roster that names them.
    /// `None` when the project is not held, or this device is not enrolled.
    pub fn audience(&self, d: &Daemon, project: &str) -> Option<Audience> {
        let me = d.project_me().ok()?;
        let (mine, revoked) = d.my_device_sets();
        let known = self.with_state(project, |s| s.known.clone());
        let my_addrs = d.my_addrs();
        d.with_projects(|ps| {
            let p = ps.get(project)?;
            let chain = p.chain();
            let member = |person: &str| chain.role_now(person).is_some();
            let mut devices: BTreeMap<String, String> = BTreeMap::new();
            let mut certs: BTreeMap<String, DeviceCert> = BTreeMap::new();
            for (dev, person, cert) in p.devices() {
                if member(&person) {
                    devices.insert(dev.clone(), person);
                    if let Some(c) = cert {
                        certs.insert(dev, c);
                    }
                }
            }
            for (dev, k) in &known {
                if member(&k.person) {
                    devices.insert(dev.clone(), k.person.clone());
                    if let Some(c) = &k.cert {
                        certs.entry(dev.clone()).or_insert_with(|| c.clone());
                    }
                }
            }
            // The owner's devices the invite named
            for peer in &p.meta.peers {
                devices.entry(peer.device.0.clone()).or_insert_with(|| chain.owner().to_string());
            }
            if member(&me.person) {
                for dev in mine {
                    devices.insert(dev, me.person.clone());
                }
            }
            // A device of this person that was revoked reads nothing new, and neither does a device
            // of any member that the project holds a revocation of (`super::revocation`)
            devices.retain(|dev, person| {
                (*person != me.person || !revoked.contains(dev)) && !p.revoked_device(person, dev)
            });
            devices.insert(me.device.clone(), me.person.clone());
            certs.insert(me.device.clone(), me.cert.clone());
            let roster = certs
                .into_iter()
                .filter(|(dev, _)| devices.contains_key(dev))
                .map(|(dev, cert)| {
                    let (addrs, relay) = if dev == me.device {
                        (my_addrs.addrs.clone(), my_addrs.relay.clone())
                    } else {
                        known.get(&dev).map(|k| (k.addrs.clone(), k.relay.clone())).unwrap_or_default()
                    };
                    RosterEntry { cert, addrs, relay }
                })
                .collect();
            Some(Audience { devices, roster })
        })
    }

    /// A local write: passed on live at once, pushed to the refs after the debounce.
    pub fn local_change(&self, d: &Daemon, c: &Changed) {
        self.live.broadcast(d, &c.project, &c.entries, &c.ops, None);
        if !c.entries.is_empty() {
            self.live.recheck(d);
        }
        self.mark_dirty(&c.project);
    }

    /// Ops or entries taken from a peer or a ref: passed on to the other live peers; a membership
    /// change re-checks who may stay connected, and re-seals this device's ref soon.
    pub fn after_ingest(&self, d: &Daemon, project: &str, rep: &Ingest, from: Option<&str>) {
        for r in &rep.refused {
            eprintln!("claudio-mesh: project {}: refused {r}", &project[..8]);
        }
        if !rep.changed() {
            return;
        }
        self.live.broadcast(d, project, &rep.entries, &rep.added, from);
        if !rep.entries.is_empty() {
            self.live.recheck(d);
            self.mark_dirty(project);
        }
    }

    /// `project.syncStatus`: the live peers, the remote, and the last round of the refs.
    pub fn status_json(&self, d: &Daemon, project: &str, remote: Option<String>) -> Value {
        let (last, tip, sealed, known, refused) = self.with_state(project, |s| {
            (s.last.clone(), s.tip.clone(), s.sealed_to.len(), s.known.len(), s.refused.clone())
        });
        json!({
            "project": project,
            "remote": remote,
            "live": self.live.peers_json(d, project),
            "git": {
                "tip": tip,
                "sealedTo": sealed,
                "known": known,
                "last": last,
                "refused": refused,
            },
        })
    }

    /// Runs the refs' rounds in the background: after a local write (debounced), and every `every`.
    pub async fn git_loop(d: Arc<Daemon>) {
        let Some(every) = d.sync.every else { return };
        let mut tick = tokio::time::interval(TICK);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if d.project_me().is_err() {
                continue;
            }
            let with_remote: Vec<String> = d.with_projects(|ps| {
                ps.ids()
                    .into_iter()
                    .filter(|id| ps.get(id).is_some_and(|p| p.meta.remote.is_some()))
                    .collect()
            });
            for project in with_remote {
                let now = Instant::now();
                let due = d.sync.with_state(&project, |s| {
                    let pushed = s.dirty_since.is_some_and(|t| now.duration_since(t) >= d.sync.debounce);
                    let fetch = s.next_round.is_none_or(|t| now >= t);
                    if pushed || fetch {
                        s.next_round = Some(now + every);
                    }
                    pushed || fetch
                });
                if !due {
                    continue;
                }
                let lock = d.sync.round_lock(&project);
                // A round already running (a `project.sync`) covers this one
                let Ok(guard) = lock.try_lock_owned() else { continue };
                let d2 = d.clone();
                tokio::spawn(async move {
                    let r = super::refs::round_locked(&d2, &project, guard).await;
                    if let Err(e) = r {
                        eprintln!("claudio-mesh: project {}: refs sync failed: {}", &project[..8], e.message);
                    }
                });
            }
        }
    }

    pub fn record(&self, project: &str, ok: bool, report: Value) {
        self.with_state(project, |s| {
            s.last = Some(json!({"atMs": now_ms(), "ok": ok, "report": report}));
        });
    }
}
