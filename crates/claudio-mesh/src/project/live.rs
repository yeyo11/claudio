//! Live sync over iroh (plan §7.3, §7.6c): the online devices of a project's members exchange new
//! ops and membership entries as they are written, on the daemon's one endpoint, under their own
//! ALPN.
//!
//! - **Admission before disclosure.** The dialler shows its certificate first; the acceptor answers
//!   with its own only once the certificate checks out for the key the handshake proved and its
//!   person is a current member of a project both hold (for one of this person's own devices: not
//!   revoked). A refused peer gets a close and no application byte. The dialler checks the acceptor
//!   the same way.
//! - **Catching up.** At the start of a session each side sends, per project they share, a summary
//!   (its heads and its membership chain's head and size) and a roster of the members' devices it
//!   knows; the other answers with the ops and entries the summary lacks.
//! - **Live.** A local write, and whatever new arrives from a peer or a ref, goes to every session
//!   whose person is a current member of the project, except the one it came from. Every op is
//!   checked where it lands ([`crate::daemon::Daemon::project_ingest`]), so a peer relays, never
//!   vouches.
//! - **Revocations.** A device its person revoked, by a record this project holds
//!   ([`super::revocation`]), is admitted to no session for that project, and its frames there are
//!   not heard. Records go only to a peer whose hello announced [`REVOCATIONS_VERSION`]: a daemon of
//!   0.26.1 ends the session on a frame it cannot decode.
//! - **Membership changes re-check admission.** Any new membership entry re-checks every session:
//!   a person no longer a member of any project shared with them is closed (code `REVOKED`), and the
//!   projects they left stop being sent to them at once.
//! - **One connection per pair**, the one dialled by the lower device id, as for a person's devices.
//! - **Rate limit.** A peer whose ops make this device check a run op by op (a chain that breaks, a
//!   head signature that fails) more than [`STRIKES`] times in [`STRIKE_WINDOW`] is closed
//!   (`RATE_LIMITED`) and neither dialled nor admitted for [`BAN`].
//! - Liveness is QUIC's: the endpoint's keep-alive and idle timeout (the heartbeat settings) close a
//!   session whose peer went away.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use iroh::endpoint::{Connection, RecvStream, SendStream};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{OwnedSemaphorePermit, mpsc};

use super::members::Entry;
use super::op::{H, Op};
use super::revocation::{REVOCATIONS_VERSION, Record};
use super::sync::RosterEntry;
use crate::daemon::{Daemon, endpoint_addr};
use crate::keys::{DeviceCert, now_ms, pk_from_hex, pk_hex};
use crate::state::KnownAddrs;
use crate::wire::{MAX_UNADMITTED_FRAME, close, read_frame, read_frame_max, trailing, write_frame};

pub const PROJECT_ALPN: &[u8] = b"claudio-mesh/project/1";
/// Frames queued towards one peer; a peer that does not read is closed, not buffered for
const QUEUE: usize = 256;
/// Ops per frame are cut at about this many encoded bytes (a frame holds at most 4 MiB)
const CHUNK_BYTES: usize = 1 << 20;
pub const STRIKES: u32 = 3;
pub const STRIKE_WINDOW: Duration = Duration::from_secs(60);
pub const BAN: Duration = Duration::from_secs(60);
const DIAL_TICK: Duration = Duration::from_secs(1);
const REDIAL_MIN: Duration = Duration::from_millis(500);
const REDIAL_MAX: Duration = Duration::from_secs(8);

#[derive(Serialize, Deserialize, Debug)]
pub enum Frame {
    /// The dialler's certificate first; the acceptor's only once the dialler is admitted
    Hello {
        cert: DeviceCert,
        /// The version of the revocation frames the sender reads ([`REVOCATIONS_VERSION`]), none
        /// for a daemon of 0.26.1, which never sends it: postcard leaves what follows a value, so
        /// such a daemon reads this hello as its own, and its hello reads here as `None`.
        #[serde(default, deserialize_with = "trailing")]
        revocations: Option<u8>,
    },
    /// What the sender holds of a project: the last seq of each device, and its membership chain
    Summary {
        project: H,
        members: H,
        entries: u32,
        heads: Vec<(H, u64)>,
    },
    Entries {
        project: H,
        entries: Vec<Entry>,
    },
    Ops {
        project: H,
        ops: Vec<Op>,
    },
    /// Members' devices the sender knows, with their certificates and addresses
    Roster {
        project: H,
        devices: Vec<RosterEntry>,
    },
    /// An ephemeral message of the core's (a claim's renewal, a refusal: phase 4's coordination),
    /// never logged. Its sender is the session's device, which the handshake proved; it goes to the
    /// sessions it was addressed to and is never relayed.
    Signal {
        project: H,
        payload: String,
    },
    /// Members' device revocations held for a project ([`super::revocation::Record`]): sent at the
    /// start of a session and when new ones arrive, only to a peer that announced it reads them.
    Revocations {
        project: H,
        records: Vec<Record>,
    },
}

/// The largest signal payload: a claim message is a few hundred bytes
pub const MAX_SIGNAL: usize = 16 * 1024;
/// The signals one session may burst: a person's renewals all go at once, one per claim. The
/// core's limit of 256 claims per person is on by default but the person may switch it off, so this
/// bucket, not that limit, is what bounds a member's signals here
pub const SIGNAL_BURST: f64 = 256.0;
/// The signals one session may send per second past its burst: a renewal a minute per claim is far
/// below it, and a member flooding signals costs this device and its core no more than this
pub const SIGNAL_RATE: f64 = 16.0;

/// A token bucket over one session's incoming signals: what is past it is dropped unread
pub struct SignalBudget {
    tokens: f64,
    at: Instant,
}

impl SignalBudget {
    pub fn new(now: Instant) -> SignalBudget {
        SignalBudget { tokens: SIGNAL_BURST, at: now }
    }

    /// Whether one more signal is taken now
    pub fn take(&mut self, now: Instant) -> bool {
        let elapsed = now.saturating_duration_since(self.at).as_secs_f64();
        self.at = now;
        self.tokens = (self.tokens + elapsed * SIGNAL_RATE).min(SIGNAL_BURST);
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

enum Out {
    Frame(Frame),
    Close(u32, &'static [u8]),
}

struct Session {
    person: String,
    name: String,
    conn: Connection,
    dialler: String,
    since_ms: u64,
    tx: mpsc::Sender<Out>,
    /// The peer announced it reads revocation frames
    revocations: bool,
}

impl Session {
    fn send(&self, f: Frame) {
        if let Err(mpsc::error::TrySendError::Full(_)) = self.tx.try_send(Out::Frame(f)) {
            self.conn.close(close::OVERLOADED.into(), b"overloaded");
        }
    }
}

#[derive(Default)]
struct Strikes {
    since: Option<Instant>,
    n: u32,
    banned_until: Option<Instant>,
}

/// The live sessions with members' devices. Its locks are leaves.
#[derive(Default)]
pub struct Live {
    sessions: Mutex<HashMap<String, Session>>,
    /// `None`: a dial in flight; else when the next may start, and the delay after that
    dialing: Mutex<HashMap<String, Option<(Instant, Duration)>>>,
    strikes: Mutex<HashMap<String, Strikes>>,
}

/// The projects held here that both this device's person and `person` are current members of,
/// and where `person` did not revoke `device`; none for a revoked device of this person.
fn shared(d: &Daemon, device: &str, person: &str) -> Vec<String> {
    let Some(me) = d.my_person() else { return Vec::new() };
    if person == me && d.is_revoked(device) {
        return Vec::new();
    }
    d.with_projects(|ps| {
        ps.ids()
            .into_iter()
            .filter(|id| {
                ps.get(id).is_some_and(|p| {
                    p.chain().role_now(person).is_some()
                        && p.chain().role_now(&me).is_some()
                        && !p.revoked_device(person, device)
                })
            })
            .collect()
    })
}

fn is_member(d: &Daemon, project: &str, person: &str) -> bool {
    d.with_projects(|ps| ps.get(project).is_some_and(|p| p.chain().role_now(person).is_some()))
}

/// A current member's device that its person did not revoke, by the records of this project.
fn heard(d: &Daemon, project: &str, person: &str, device: &str) -> bool {
    d.with_projects(|ps| {
        ps.get(project)
            .is_some_and(|p| p.chain().role_now(person).is_some() && !p.revoked_device(person, device))
    })
}

/// What this daemon announces in its hello.
fn announce(d: &Daemon) -> Option<u8> {
    d.revocations_on().then_some(REVOCATIONS_VERSION)
}

fn writes(d: &Daemon, project: &str, person: &str) -> bool {
    d.with_projects(|ps| {
        ps.get(project).is_some_and(|p| p.chain().role_now(person).is_some_and(|r| r.writes()))
    })
}

/// Admission: an enrolled, unrevoked device here; a certificate for the key the handshake proved;
/// its person a member of a project both hold. Returns the person and the device's name.
fn admit(d: &Daemon, remote: &str, cert: &DeviceCert) -> Result<(String, String)> {
    if d.my_cert().is_none() {
        bail!("this device is not enrolled");
    }
    certified(remote, cert)?;
    if shared(d, remote, &cert.person).is_empty() {
        bail!("not a member of a project held here");
    }
    Ok((cert.person.clone(), cert.device_name.clone()))
}

/// The person a peer claims is the one whose key signed the certificate of the key the handshake
/// proved: the boundary that keeps a device of someone else out of the owner's place, whatever its
/// own daemon checks or skips (an attacker runs a daemon of their own).
fn certified(remote: &str, cert: &DeviceCert) -> Result<()> {
    if cert.device != remote {
        bail!("the certificate is for another key");
    }
    cert.verify()
}

/// Ops cut into frames of about [`CHUNK_BYTES`].
fn chunks(ops: &[Op]) -> Vec<Vec<Op>> {
    let mut out = Vec::new();
    let mut cur = Vec::new();
    let mut size = 0;
    for op in ops {
        let n = postcard::to_allocvec(op).map(|b| b.len()).unwrap_or(0);
        if !cur.is_empty() && size + n > CHUNK_BYTES {
            out.push(std::mem::take(&mut cur));
            size = 0;
        }
        size += n;
        cur.push(op.clone());
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

impl Live {
    fn send_to(&self, device: &str, frames: Vec<Frame>) {
        let sessions = self.sessions.lock().unwrap();
        if let Some(s) = sessions.get(device) {
            for f in frames {
                s.send(f);
            }
        }
    }

    /// New entries and ops of a project to every session whose person is a member, but `except`.
    pub fn broadcast(&self, d: &Daemon, project: &str, entries: &[Entry], ops: &[Op], except: Option<&str>) {
        if entries.is_empty() && ops.is_empty() {
            return;
        }
        let targets: Vec<(String, String)> = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .filter(|(dev, _)| Some(dev.as_str()) != except)
            .map(|(dev, s)| (dev.clone(), s.person.clone()))
            .collect();
        if targets.is_empty() {
            return;
        }
        let members: Vec<String> = d.with_projects(|ps| {
            let Some(p) = ps.get(project) else { return Vec::new() };
            targets
                .iter()
                .filter(|(dev, person)| {
                    p.chain().role_now(person).is_some() && !p.revoked_device(person, dev)
                })
                .map(|(dev, _)| dev.clone())
                .collect()
        });
        let pid = H::new(project);
        let op_chunks = chunks(ops);
        for dev in members {
            let mut frames = Vec::new();
            if !entries.is_empty() {
                frames.push(Frame::Entries { project: pid.clone(), entries: entries.to_vec() });
            }
            for c in &op_chunks {
                frames.push(Frame::Ops { project: pid.clone(), ops: c.clone() });
            }
            self.send_to(&dev, frames);
        }
    }

    /// Revocation records of a project to every session of a member that reads them, but `except`.
    pub fn send_revocations(&self, d: &Daemon, project: &str, records: &[Record], except: Option<&str>) {
        if records.is_empty() {
            return;
        }
        let targets: Vec<(String, String)> = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .filter(|(dev, s)| s.revocations && Some(dev.as_str()) != except)
            .map(|(dev, s)| (dev.clone(), s.person.clone()))
            .collect();
        for (dev, person) in targets {
            if heard(d, project, &person, &dev) {
                self.send_to(&dev, revocation_frames(project, records.to_vec()));
            }
        }
    }

    /// An ephemeral message of the core's to the sessions of the project's current members (only
    /// `to`'s devices when given). Fire and forget: answers the devices it was queued to.
    pub fn signal(&self, d: &Daemon, project: &str, payload: &str, to: Option<&str>) -> Vec<String> {
        let targets: Vec<(String, String)> = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, s)| to.is_none_or(|p| s.person == p))
            .map(|(dev, s)| (dev.clone(), s.person.clone()))
            .collect();
        let members: Vec<String> = d.with_projects(|ps| {
            let Some(p) = ps.get(project) else { return Vec::new() };
            targets
                .into_iter()
                .filter(|(dev, person)| {
                    p.chain().role_now(person).is_some() && !p.revoked_device(person, dev)
                })
                .map(|(dev, _)| dev)
                .collect()
        });
        for dev in &members {
            self.send_to(dev, vec![Frame::Signal { project: H::new(project), payload: payload.to_string() }]);
        }
        members
    }

    /// The name a live peer's certificate gives its device.
    fn name_of(&self, device: &str) -> Option<String> {
        self.sessions.lock().unwrap().get(device).map(|s| s.name.clone())
    }

    /// Admission again, after a membership change or a revocation: whoever shares no project with
    /// this device any more is closed.
    pub fn recheck(&self, d: &Daemon) {
        let all: Vec<(String, String)> =
            self.sessions.lock().unwrap().iter().map(|(dev, s)| (dev.clone(), s.person.clone())).collect();
        for (dev, person) in all {
            if shared(d, &dev, &person).is_empty() {
                eprintln!("claudio-mesh: closing {}: no longer a member of a shared project", &dev[..8]);
                self.close(&dev, close::REVOKED, b"removed");
            }
        }
    }

    fn close(&self, device: &str, code: u32, reason: &'static [u8]) {
        if let Some(s) = self.sessions.lock().unwrap().remove(device)
            && s.tx.try_send(Out::Close(code, reason)).is_err()
        {
            s.conn.close(code.into(), reason);
        }
    }

    pub fn close_all(&self) {
        let all: Vec<String> = self.sessions.lock().unwrap().keys().cloned().collect();
        for dev in all {
            self.close(&dev, close::SHUTDOWN, b"shutdown");
        }
    }

    fn banned(&self, device: &str) -> bool {
        self.strikes
            .lock()
            .unwrap()
            .get(device)
            .and_then(|s| s.banned_until)
            .is_some_and(|t| Instant::now() < t)
    }

    /// One more run checked op by op because of this peer; true once it is past the limit.
    fn strike(&self, device: &str) -> bool {
        let mut all = self.strikes.lock().unwrap();
        let s = all.entry(device.to_string()).or_default();
        let now = Instant::now();
        if s.since.is_none_or(|t| now.duration_since(t) > STRIKE_WINDOW) {
            s.since = Some(now);
            s.n = 0;
        }
        s.n += 1;
        if s.n > STRIKES {
            s.banned_until = Some(now + BAN);
            return true;
        }
        false
    }

    /// The sessions of a project's members, for `project.syncStatus`.
    pub fn peers_json(&self, d: &Daemon, project: &str) -> Vec<Value> {
        let all: Vec<(String, String, String, u64, bool)> = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .map(|(dev, s)| (dev.clone(), s.person.clone(), s.name.clone(), s.since_ms, s.dialler == *dev))
            .collect();
        all.into_iter()
            .filter(|(_, person, ..)| is_member(d, project, person))
            .map(|(dev, person, name, since, they_dialled)| {
                json!({"device": dev, "person": person, "name": name, "sinceMs": since, "dialledUs": they_dialled})
            })
            .collect()
    }

    /// One connection per pair: the one dialled by the lower device id wins, and a newer one from
    /// the same dialler replaces the old.
    fn register(&self, device: &str, s: Session) -> bool {
        let mut sessions = self.sessions.lock().unwrap();
        if let Some(old) = sessions.get(device)
            && old.conn.close_reason().is_none()
        {
            if s.dialler > old.dialler {
                s.conn.close(close::DUPLICATE.into(), b"duplicate");
                return false;
            }
            old.conn.close(close::DUPLICATE.into(), b"duplicate");
        }
        sessions.insert(device.to_string(), s);
        true
    }
}

/// The accepting side of the project ALPN.
pub async fn accept(d: Arc<Daemon>, conn: Connection, permit: OwnedSemaphorePermit) {
    let remote = pk_hex(&conn.remote_id());
    if d.sync.live.banned(&remote) {
        conn.close(close::RATE_LIMITED.into(), b"rate limited");
        return;
    }
    let r = async {
        let (send, mut recv) = tokio::time::timeout(Duration::from_secs(5), conn.accept_bi()).await??;
        let hello: Frame =
            tokio::time::timeout(Duration::from_secs(5), read_frame_max(&mut recv, MAX_UNADMITTED_FRAME))
                .await??;
        let Frame::Hello { cert, revocations } = hello else { bail!("expected a hello") };
        let (person, name) = admit(&d, &remote, &cert)?;
        Ok::<_, anyhow::Error>((send, recv, person, name, revocations.is_some_and(|v| v >= 1)))
    }
    .await;
    drop(permit);
    let (mut send, recv, person, name, reads) = match r {
        Ok(x) => x,
        Err(e) => {
            // Nothing was sent: a refused dialler gets a close and no application byte
            conn.close(close::REFUSED.into(), b"refused");
            eprintln!("claudio-mesh: project peer {} refused: {e:#}", &remote[..8]);
            return;
        }
    };
    let Some(mine) = d.my_cert() else { return };
    if write_frame(&mut send, &Frame::Hello { cert: mine, revocations: announce(&d) }).await.is_err() {
        return;
    }
    let peer = Peer { device: remote.clone(), person, name, dialler: remote, revocations: reads };
    session(d, conn, send, recv, peer).await;
}

async fn dial(d: &Arc<Daemon>, device: &str, hints: KnownAddrs) -> Result<()> {
    let ep = d.endpoint().ok_or_else(|| anyhow!("no endpoint"))?;
    let pk = pk_from_hex(device)?;
    let me = d.device_id().ok_or_else(|| anyhow!("no device key"))?;
    let mine = d.my_cert().ok_or_else(|| anyhow!("not enrolled"))?;
    let conn =
        tokio::time::timeout(Duration::from_secs(3), ep.connect(endpoint_addr(&pk, &hints), PROJECT_ALPN))
            .await
            .map_err(|_| anyhow!("connect timed out"))??;
    let (mut send, mut recv) = conn.open_bi().await?;
    write_frame(&mut send, &Frame::Hello { cert: mine, revocations: announce(d) }).await?;
    let reply = tokio::time::timeout(
        Duration::from_secs(5),
        read_frame_max::<Frame, _>(&mut recv, MAX_UNADMITTED_FRAME),
    )
    .await;
    let (cert, reads) = match reply {
        Ok(Ok(Frame::Hello { cert, revocations })) => (cert, revocations.is_some_and(|v| v >= 1)),
        Ok(Ok(_)) => bail!("expected a hello"),
        Ok(Err(e)) => bail!("refused: {e:#} ({:?})", conn.close_reason()),
        Err(_) => bail!("no hello"),
    };
    let (person, name) = match admit(d, device, &cert) {
        Ok(x) => x,
        Err(e) => {
            conn.close(close::REFUSED.into(), b"refused");
            return Err(e);
        }
    };
    let d = d.clone();
    let peer = Peer { device: device.to_string(), person, name, dialler: me, revocations: reads };
    tokio::spawn(async move { session(d, conn, send, recv, peer).await });
    Ok(())
}

/// Dials the known devices of the members of every project this device's person is a member of,
/// unless a session, a dial or a ban exists.
pub async fn dial_loop(d: Arc<Daemon>) {
    let mut tick = tokio::time::interval(DIAL_TICK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let (Some(me), Some(_)) = (d.device_id(), d.my_cert()) else { continue };
        // A revocation into a project joined since, or not published before a restart
        d.publish_revocations();
        let Some(my_person) = d.my_person() else { continue };
        let mut targets: BTreeMap<String, KnownAddrs> = BTreeMap::new();
        for project in d.with_projects(|ps| ps.ids()) {
            let known = d.sync.with_state(&project, |s| s.known.clone());
            let found: Vec<(String, KnownAddrs)> = d.with_projects(|ps| {
                let Some(p) = ps.get(&project) else { return Vec::new() };
                let chain = p.chain();
                if chain.role_now(&my_person).is_none() {
                    return Vec::new();
                }
                let mut out: Vec<(String, KnownAddrs)> = known
                    .iter()
                    .filter(|(dev, k)| {
                        chain.role_now(&k.person).is_some() && !p.revoked_device(&k.person, dev)
                    })
                    .map(|(dev, k)| {
                        (
                            dev.clone(),
                            KnownAddrs { addrs: k.addrs.clone(), relay: k.relay.clone(), last_seen_ms: None },
                        )
                    })
                    .collect();
                for peer in
                    p.meta.peers.iter().filter(|peer| !p.revoked_device(chain.owner(), &peer.device.0))
                {
                    out.push((
                        peer.device.0.clone(),
                        KnownAddrs {
                            addrs: peer.addrs.clone(),
                            relay: peer.relay.clone(),
                            last_seen_ms: None,
                        },
                    ));
                }
                out
            });
            for (dev, k) in found {
                if dev == me || (k.addrs.is_empty() && k.relay.is_none()) {
                    continue;
                }
                targets.entry(dev).or_insert(k);
            }
        }
        for (dev, hints) in targets {
            try_dial(&d, dev, hints);
        }
    }
}

fn try_dial(d: &Arc<Daemon>, dev: String, hints: KnownAddrs) {
    let live = &d.sync.live;
    if live.sessions.lock().unwrap().contains_key(&dev) || live.banned(&dev) {
        return;
    }
    let prev = {
        let mut dialing = live.dialing.lock().unwrap();
        match dialing.get(&dev) {
            Some(None) => return,
            Some(Some((next, _))) if *next > Instant::now() => return,
            _ => {}
        }
        let prev = dialing.get(&dev).copied().flatten().map(|(_, delay)| delay);
        dialing.insert(dev.clone(), None);
        prev
    };
    let d = d.clone();
    tokio::spawn(async move {
        let r = dial(&d, &dev, hints).await;
        let mut dialing = d.sync.live.dialing.lock().unwrap();
        match r {
            Ok(()) => {
                dialing.remove(&dev);
            }
            Err(_) => {
                let delay = prev.map(|p| (p * 2).min(REDIAL_MAX)).unwrap_or(REDIAL_MIN);
                dialing.insert(dev, Some((Instant::now() + delay, delay)));
            }
        }
    });
}

/// The frames that open a session for one project: a summary, a roster, and the revocations held
/// when the peer reads them.
fn opening(d: &Daemon, project: &str, reads_revocations: bool) -> Vec<Frame> {
    let summary = d.with_projects(|ps| {
        let p = ps.get(project)?;
        Some(Frame::Summary {
            project: H::new(project),
            members: H::new(p.chain().head()),
            entries: p.chain().len() as u32,
            heads: p.heads().into_iter().map(|(dev, (seq, _))| (H::new(dev), seq)).collect(),
        })
    });
    let mut out: Vec<Frame> = summary.into_iter().collect();
    if let Some(aud) = d.sync.audience(d, project) {
        out.push(Frame::Roster { project: H::new(project), devices: aud.roster });
    }
    if reads_revocations && d.revocations_on() {
        let records = d.with_projects(|ps| ps.get(project).map(|p| p.revocations().records()));
        if let Some(records) = records {
            out.extend(revocation_frames(project, records));
        }
    }
    out
}

/// One frame per record: a record carries a whole device list, up to about a mebibyte, and a frame
/// holds at most four.
fn revocation_frames(project: &str, records: Vec<Record>) -> Vec<Frame> {
    records.into_iter().map(|r| Frame::Revocations { project: H::new(project), records: vec![r] }).collect()
}

/// The other end of a session, as its hello and the handshake established it.
struct Peer {
    device: String,
    person: String,
    name: String,
    dialler: String,
    revocations: bool,
}

async fn session(d: Arc<Daemon>, conn: Connection, mut send: SendStream, mut recv: RecvStream, peer: Peer) {
    let Peer { device, person, name, dialler, revocations } = peer;
    let (tx, mut rx) = mpsc::channel::<Out>(QUEUE);
    let s = Session {
        person: person.clone(),
        name: name.clone(),
        conn: conn.clone(),
        dialler,
        since_ms: now_ms(),
        tx: tx.clone(),
        revocations,
    };
    if !d.sync.live.register(&device, s) {
        return;
    }
    eprintln!("claudio-mesh: project peer {} ({name}) connected", &device[..8]);
    d.project_peer(&device, &person, &name, true);
    for project in shared(&d, &device, &person) {
        for f in opening(&d, &project, revocations) {
            let _ = tx.try_send(Out::Frame(f));
        }
    }
    let wconn = conn.clone();
    let wd = d.clone();
    let writer = tokio::spawn(async move {
        while let Some(out) = rx.recv().await {
            match out {
                Out::Frame(f) => {
                    // Ops leave this device only once they are stored here (the writer thread may
                    // still hold this device's newest ones), and none while a log is behind memory:
                    // see `Daemon::stored`. The peer asks again for what it still lacks
                    if matches!(f, Frame::Ops { .. }) && wd.stored().await.is_err() {
                        continue;
                    }
                    if write_frame(&mut send, &f).await.is_err() {
                        break;
                    }
                }
                Out::Close(code, reason) => {
                    let _ = send.finish();
                    let _ = tokio::time::timeout(Duration::from_millis(250), send.stopped()).await;
                    wconn.close(code.into(), reason);
                    break;
                }
            }
        }
    });
    let mut signals = SignalBudget::new(Instant::now());
    let reason = loop {
        match read_frame::<Frame, _>(&mut recv).await {
            // A member's flood of signals is dropped here, before it reaches the core
            Ok(Frame::Signal { .. }) if !signals.take(Instant::now()) => {}
            Ok(f) => on_frame(&d, &device, &person, f),
            Err(e) => {
                break match conn.close_reason() {
                    Some(r) => format!("closed: {r}"),
                    None => format!("{e:#}"),
                };
            }
        }
    };
    let gone = {
        let mut sessions = d.sync.live.sessions.lock().unwrap();
        let ours = sessions.get(&device).is_some_and(|s| s.conn.stable_id() == conn.stable_id());
        if ours {
            sessions.remove(&device);
        }
        // A session closed by `close` (a removal, a ban) left the map already: it is gone too,
        // unless a newer session of the same device took its place
        ours || !sessions.contains_key(&device)
    };
    if gone {
        d.project_peer(&device, &person, &name, false);
    }
    eprintln!("claudio-mesh: project peer {} gone: {reason}", &device[..8]);
    drop(tx);
    let _ = tokio::time::timeout(Duration::from_millis(300), writer).await;
}

fn on_frame(d: &Arc<Daemon>, device: &str, person: &str, f: Frame) {
    let project = match &f {
        Frame::Hello { .. } => return,
        Frame::Summary { project, .. }
        | Frame::Entries { project, .. }
        | Frame::Ops { project, .. }
        | Frame::Roster { project, .. }
        | Frame::Signal { project, .. }
        | Frame::Revocations { project, .. } => project.0.clone(),
    };
    // Only a current member's frames, only for a project held here, and none from a device its
    // person revoked there
    if !heard(d, &project, person, device) {
        return;
    }
    match f {
        Frame::Hello { .. } => {}
        Frame::Summary { members, entries, heads, .. } => {
            let theirs: BTreeMap<String, u64> = heads.into_iter().map(|(dev, seq)| (dev.0, seq)).collect();
            let answer = d.with_projects(|ps| {
                let p = ps.get_mut(&project)?;
                // Whether this device holds what the peer does: until it has caught up with one peer
                // it gives no head of its own for a revoked device (`Project::my_revocation`)
                p.peer_heads(device, &theirs);
                let ops = p.missing_for(&theirs);
                let all = if p.chain().head() != members.0 || p.chain().len() != entries as usize {
                    p.entries()
                } else {
                    Vec::new()
                };
                Some((all, ops))
            });
            let Some((all, ops)) = answer else { return };
            let pid = H::new(project.clone());
            let mut frames = Vec::new();
            if !all.is_empty() {
                frames.push(Frame::Entries { project: pid.clone(), entries: all });
            }
            for c in chunks(&ops) {
                frames.push(Frame::Ops { project: pid.clone(), ops: c });
            }
            d.sync.live.send_to(device, frames);
        }
        Frame::Entries { entries, .. } => ingest(d, device, &project, entries, Vec::new()),
        Frame::Ops { ops, .. } => ingest(d, device, &project, Vec::new(), ops),
        Frame::Roster { devices, .. } => d.sync.absorb_roster(d, &project, devices),
        Frame::Signal { payload, .. } => {
            // Claims are a writer's: a viewer's daemon sends none, and one that does is not heard
            if payload.len() > MAX_SIGNAL || !writes(d, &project, person) {
                return;
            }
            let Some(name) = d.sync.live.name_of(device) else { return };
            d.project_signal_in(&project, person, device, &name, payload);
        }
        Frame::Revocations { records, .. } => {
            if !d.revocations_on() {
                return;
            }
            // A record that does not check out cost a whole list's signatures: a strike, as for
            // a run that fails
            let refused = d
                .project_revocations_in(&project, records, Some(device))
                .is_some_and(|(_, _, forged)| forged > 0);
            if refused && d.sync.live.strike(device) {
                eprintln!(
                    "claudio-mesh: project peer {} rate-limited: its revocations keep failing",
                    &device[..8]
                );
                d.sync.live.close(device, close::RATE_LIMITED, b"rate limited");
            }
        }
    }
}

/// A peer's entries or ops, taken; a peer whose frames cost checks that fail (a run checked op by
/// op, a forged certificate or membership entry) gets a strike.
fn ingest(d: &Arc<Daemon>, device: &str, project: &str, entries: Vec<Entry>, ops: Vec<Op>) {
    let Some(rep) = d.project_ingest(project, entries, ops) else { return };
    let fallback = rep.fallback;
    d.sync.after_ingest(d, project, &rep, Some(device));
    if fallback && d.sync.live.strike(device) {
        eprintln!("claudio-mesh: project peer {} rate-limited: its frames keep failing", &device[..8]);
        d.sync.live.close(device, close::RATE_LIMITED, b"rate limited");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_takes_a_burst_of_signals_then_a_bounded_rate() {
        let t0 = Instant::now();
        let mut budget = SignalBudget::new(t0);
        let burst = (0..1000).filter(|_| budget.take(t0)).count();
        assert_eq!(burst, SIGNAL_BURST as usize, "a burst of renewals goes through, a flood does not");
        let later = t0 + Duration::from_secs(10);
        assert_eq!((0..1000).filter(|_| budget.take(later)).count(), (SIGNAL_RATE * 10.0) as usize);
        let much_later = later + Duration::from_secs(3600);
        assert_eq!(
            (0..1000).filter(|_| budget.take(much_later)).count(),
            SIGNAL_BURST as usize,
            "never more than the burst"
        );
    }

    /// The frames as 0.26.1 wrote them, before the hello announced revocations
    #[derive(Serialize, Deserialize, Debug)]
    enum OldFrame {
        Hello { cert: DeviceCert },
    }

    /// L5 of the 2026-12-27 review: what keeps a forged device out of the owner's place is the
    /// issuing peer's admission, not the joiner's own daemon. A device whose certificate names the
    /// owner's person but was signed by another key is refused there; so is one that shows the
    /// owner's genuine certificate of another device; the owner's own device is admitted.
    #[test]
    fn admission_refuses_a_device_that_claims_the_owners_person_with_another_key() {
        let (owner, eve) = (iroh::SecretKey::generate(), iroh::SecretKey::generate());
        let device = iroh::SecretKey::generate();
        let remote = crate::keys::pk_hex(&device.public());
        let genuine = DeviceCert::issue(&owner, &device.public(), "Jose's laptop");
        assert!(certified(&remote, &genuine).is_ok());
        // Eve's key signs a certificate that names the owner's person
        let mut claim = DeviceCert::issue(&eve, &device.public(), "Jose's laptop");
        claim.person = genuine.person.clone();
        assert!(certified(&remote, &claim).is_err(), "a foreign signature under the owner's person id");
        // The owner's genuine certificate, shown by a key it does not certify
        let other = crate::keys::pk_hex(&iroh::SecretKey::generate().public());
        assert!(certified(&other, &genuine).is_err(), "another device's certificate");
    }

    #[test]
    fn a_hello_announces_revocations_and_old_and_new_daemons_read_each_others() {
        let person = iroh::SecretKey::generate();
        let cert = DeviceCert::issue(&person, &iroh::SecretKey::generate().public(), "A");
        let new = postcard::to_allocvec(&Frame::Hello {
            cert: cert.clone(),
            revocations: Some(REVOCATIONS_VERSION),
        })
        .unwrap();
        // A daemon of 0.26.1 reads it as its own hello
        match postcard::from_bytes::<OldFrame>(&new).unwrap() {
            OldFrame::Hello { cert: c } => assert_eq!(c, cert),
        }
        // Its hello reads here as one that announces nothing: it is sent no revocation frame
        let old = postcard::to_allocvec(&OldFrame::Hello { cert: cert.clone() }).unwrap();
        match postcard::from_bytes::<Frame>(&old).unwrap() {
            Frame::Hello { cert: c, revocations } => assert_eq!((c, revocations), (cert.clone(), None)),
            f => panic!("{f:?}"),
        }
        match postcard::from_bytes::<Frame>(&new).unwrap() {
            Frame::Hello { revocations, .. } => assert_eq!(revocations, Some(REVOCATIONS_VERSION)),
            f => panic!("{f:?}"),
        }
    }

    #[test]
    fn a_peer_is_banned_past_its_strikes() {
        let live = Live::default();
        let dev = "ab".repeat(32);
        for _ in 0..STRIKES {
            assert!(!live.strike(&dev));
        }
        assert!(!live.banned(&dev));
        assert!(live.strike(&dev));
        assert!(live.banned(&dev));
    }
}
