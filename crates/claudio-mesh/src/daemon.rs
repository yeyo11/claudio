//! The daemon: one iroh endpoint, the person's identity, sessions with their other devices,
//! presence, enrolment, the person's profile and the shared projects' logs. The RPC layer
//! ([`crate::rpc`]) calls [`Daemon::call`].
//!
//! Locks are `std::sync::Mutex` and are never held across an `.await`. `profile` and `projects` are
//! leaves: no other lock is taken while one is held. No file is written under a lock either: a
//! snapshot is taken under it and handed to the writer thread ([`crate::writer`]), so a slow disk
//! never holds up a lock, and through it the runtime's workers and every RPC.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use iroh::endpoint::{BindOpts, Connection, QuicTransportConfig, RecvStream, SendStream, presets};
use iroh::{Endpoint, EndpointAddr, PublicKey, RelayMap, RelayMode, RelayUrl, SecretKey};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, broadcast, mpsc, oneshot};

use crate::capacity::ReportParams;
use crate::devlist::{Change, DeviceList, Entry, View};
use crate::enrol::{EnrolLimits, QrPayload, RateLimiter, Source, code_matches, enrol_code};
use crate::forward::{self, FORWARD_ALPN, Forwarding};
use crate::keys::{DeviceCert, check_name, now_ms, pk_from_hex, pk_hex, sk_from_hex, sk_hex};
use crate::mine::{self, MINE_VERSION, Space, SpaceKey};
use crate::personkey::{self, SealedPersonKey, WrapKey};
use crate::profile::{
    self, InitialSwitches, Op, PROFILE_FILE, Profile, ProfileFile, ProfileKey, WriteReq, check_item,
};
use crate::project::live::{MAX_SIGNAL, SignalBudget};
use crate::project::{self, Projects, live::PROJECT_ALPN, members::TicketPeer, op::H, sync::Sync};
use crate::recovery::{self, Kdf};
use crate::relay::RelayToken;
use crate::signing::{self, Capability, Signing};
use crate::state::{KnownAddrs, StateFile, Store};
use crate::writer::{Mark, WriteHook, Writer, Written};
use zeroize::Zeroizing;

use crate::wire::{
    Ctl, DEVICE_ALPN, DeviceKind, ENROL_ALPN, Enrol, Id, MAX_UNADMITTED_FRAME, ScopeSummary, close,
    read_frame, read_frame_max, write_frame,
};

/// Connections that have not proved anything yet (in the handshake, before their hello or their
/// enrolment request): past this many, the next ones are refused before the handshake. They hold
/// it for at most the handshake's and the first frame's timeouts.
pub const MAX_UNADMITTED: usize = 32;
/// Frames queued for one peer. A peer that does not read what it is sent fills it and is closed
/// (code 7) rather than buffered for without end.
const PEER_QUEUE: usize = 256;

macro_rules! log {
    ($($t:tt)*) => { eprintln!("claudio-mesh: {}", format!($($t)*)) };
}

/// The shortest offline window on a relay path (plan §7.6d): a forwarded transfer over n0's public
/// relays held the heartbeat back for up to 9 s, and the 3 s window closed the session and cut the
/// transfer with it.
pub const RELAY_OFFLINE_AFTER: Duration = Duration::from_secs(15);

/// How long a device whose connection the other side closed as a duplicate has to come back on the
/// connection that won before it counts as offline. Two devices that dial each other at once each
/// keep the connection the lower id dialled; one side may see its own closed before the winner is
/// registered there, and taking the device offline in that instant closed its forwarding connection
/// with every request in flight on it.
pub const REJOIN_GRACE: Duration = Duration::from_secs(3);

/// When a device was last heard from. A frame on the control stream counts, and so does any
/// datagram on any connection with it (plan §7.6d): on a relay path the control frames wait behind
/// a forwarded transfer, whose data shows the device is there all the same.
#[derive(Debug)]
pub struct Liveness {
    last: Instant,
    received: u64,
}

impl Liveness {
    pub fn new(now: Instant, received: u64) -> Self {
        Liveness { last: now, received }
    }

    /// A frame of the session arrived.
    pub fn frame(&mut self, now: Instant) {
        self.last = now;
    }

    /// The datagrams received from the device so far, on every connection with it: more than last
    /// time is a sign of life. A count that went down (a connection closed) is not.
    pub fn received(&mut self, total: u64, now: Instant) {
        if total > self.received {
            self.last = now;
        }
        self.received = total;
    }

    /// How long the device has been silent, once that is over `window`.
    pub fn lost(&self, now: Instant, window: Duration) -> Option<Duration> {
        let gap = now.saturating_duration_since(self.last);
        (gap > window).then_some(gap)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelayChoice {
    Off,
    /// n0's public relays, for devices that are not on the same network
    N0,
    Custom(Vec<String>),
}

#[derive(Debug, Clone)]
pub struct Config {
    pub data_dir: PathBuf,
    /// Exact addresses to bind; empty means every interface (IPv4 and IPv6) on `port`
    pub binds: Vec<SocketAddr>,
    /// The port for every interface; when unset, the one bound last time, else any free one
    pub port: Option<u16>,
    pub relay: RelayChoice,
    /// The access token sent to the relays named by URL (a relay of the person's own, plan §12
    /// question 6); its `Debug` never shows it
    pub relay_token: Option<RelayToken>,
    pub heartbeat: Duration,
    pub offline_after: Duration,
    pub redial_min: Duration,
    pub redial_max: Duration,
    pub enrol: EnrolLimits,
    pub kdf: Kdf,
    /// The largest request body forwarded to or from one of my devices
    pub forward_max_body: u64,
    /// Forwarding over a relay path (plan §7.6d): bodies paced to this many bytes a second (0: not
    /// paced), so the device's control frames still pass, and a body over `relay_max_body` refused
    pub relay_forward_rate: u64,
    pub relay_max_body: u64,
    /// Every path counts as a relay path: the relay rules tried on a LAN, and in tests
    pub assume_relayed: bool,
    /// How often each shared project's git refs are fetched and pushed (`None`: only on `project.sync`)
    pub git_sync: Option<Duration>,
    /// How long after a local write its batch is pushed
    pub git_debounce: Duration,
    /// What confirms a signature with the person key: the secret the core handed over on stdin and
    /// the core's pid. Without it nothing is ever signed with the person key
    pub capability: Option<Arc<Capability>>,
    /// How long a signature waits for the person's confirmation before it is refused
    pub signature_ttl: Duration,
    /// Runs on the writer thread before each write: the tests' slow disk. `None` in the daemon
    pub write_hook: Option<WriteHook>,
    /// Whether this daemon has the "My devices" space and announces it. Off only to stand in for a
    /// daemon of before the space in version-skew tests (`CLAUDIO_MESH_NO_SPACE`)
    pub mine: bool,
    /// How often a retention the person switched on is applied again (it is applied at once when set)
    pub mine_retention_every: Duration,
    /// Whether this daemon replicates device revocations in shared projects and announces it. Off
    /// only to stand in for a daemon of 0.26.1 in version-skew tests (`CLAUDIO_MESH_NO_REVOCATIONS`)
    pub revocations: bool,
}

impl Config {
    /// iroh's relay mode for these settings: the token, when there is one, goes to every relay named
    /// by URL (`relay::setup` never pairs it with n0's or with relays off)
    pub fn relay_mode(&self) -> Result<RelayMode> {
        Ok(match &self.relay {
            RelayChoice::Off => RelayMode::Disabled,
            RelayChoice::N0 => RelayMode::Default,
            RelayChoice::Custom(urls) => {
                let urls: Vec<RelayUrl> =
                    urls.iter().map(|u| u.parse()).collect::<Result<_, _>>().context("relay url")?;
                let map = RelayMap::from_iter(urls);
                RelayMode::Custom(match &self.relay_token {
                    Some(t) => map.with_auth_token(t.expose()),
                    None => map,
                })
            }
        })
    }

    pub fn new(data_dir: PathBuf) -> Self {
        Config {
            data_dir,
            binds: Vec::new(),
            port: None,
            relay: RelayChoice::N0,
            relay_token: None,
            heartbeat: Duration::from_secs(1),
            offline_after: Duration::from_secs(3),
            redial_min: Duration::from_millis(500),
            redial_max: Duration::from_secs(8),
            enrol: EnrolLimits::default(),
            kdf: recovery::DEFAULT_KDF,
            forward_max_body: forward::DEFAULT_MAX_BODY,
            relay_forward_rate: forward::DEFAULT_RELAY_RATE,
            relay_max_body: forward::DEFAULT_RELAY_MAX_BODY,
            assume_relayed: false,
            git_sync: Some(Duration::from_secs(60)),
            git_debounce: Duration::from_secs(2),
            capability: None,
            signature_ttl: Duration::from_secs(90),
            write_hook: None,
            mine: std::env::var_os("CLAUDIO_MESH_NO_SPACE").is_none(),
            mine_retention_every: Duration::from_secs(600),
            revocations: std::env::var_os("CLAUDIO_MESH_NO_REVOCATIONS").is_none(),
        }
    }
}

/// The methods whose answer waits for what they stored to be on disk.
const STORING: &[&str] = &[
    "identity.load",
    "identity.createPerson",
    "identity.recoverFromFile",
    "devices.enrolStart",
    "devices.enrolApprove",
    "devices.revoke",
    "devices.rename",
    "profile.write",
    "profile.setSwitches",
    "profile.confirm",
    "project.create",
    "project.invite",
    "project.join",
    "project.append",
];

/// A JSON-RPC error. Application errors use code -32000 and carry a stable `reason` in `data`.
#[derive(Debug, Clone)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub reason: Option<&'static str>,
}

impl RpcError {
    pub fn app(reason: &'static str, message: impl Into<String>) -> Self {
        RpcError { code: -32000, message: message.into(), reason: Some(reason) }
    }
    pub fn params(message: impl Into<String>) -> Self {
        RpcError { code: -32602, message: message.into(), reason: Some("bad-params") }
    }
    pub fn not_found(method: &str) -> Self {
        RpcError { code: -32601, message: format!("no method {method}"), reason: None }
    }
    pub fn to_json(&self) -> Value {
        let mut v = json!({"code": self.code, "message": self.message});
        if let Some(r) = self.reason {
            v["data"] = json!({"reason": r});
        }
        v
    }
}

type RpcResult = Result<Value, RpcError>;

/// Who sent a request on the socket: the peer's pid, from `SO_PEERCRED` (`None` when unknown).
#[derive(Clone, Copy, Debug, Default)]
pub struct Caller {
    pub pid: Option<u32>,
}

/// A request the person confirmed: the person key, opened for this one signature, and where to say
/// how signing went. The key wipes itself when this is dropped.
struct Confirmed {
    key: Box<SecretKey>,
    done: oneshot::Sender<Result<(), RpcError>>,
}

impl Confirmed {
    fn finish(self, r: &RpcResult) {
        let _ = self.done.send(r.as_ref().map(|_| ()).map_err(Clone::clone));
    }
}

fn params<T: for<'de> Deserialize<'de>>(v: Value) -> Result<T, RpcError> {
    let v = if v.is_null() { json!({}) } else { v };
    serde_json::from_value(v).map_err(|e| RpcError::params(e.to_string()))
}

#[derive(Default)]
struct Identity {
    device_sk: Option<SecretKey>,
    /// The person key, sealed (`person-key.json`): never held here in the clear
    sealed: Option<SealedPersonKey>,
    /// A wrap key made since the core last read the keys (`identity.readKeys`), held only until then
    unclaimed_wrap: Option<WrapKey>,
    /// Seals the profile's values; derived from the person key, or handed over by another device
    profile_key: Option<ProfileKey>,
    cert: Option<DeviceCert>,
    list: Option<DeviceList>,
    known: BTreeMap<String, KnownAddrs>,
    /// The kind each of my other devices last said it is (`Ctl::Status`)
    kinds: BTreeMap<String, DeviceKind>,
    port: Option<u16>,
    /// The device id the state file belongs to, known before the core hands the key over
    stored_device: Option<String>,
}

impl Identity {
    fn me(&self) -> Option<String> {
        self.device_sk.as_ref().map(|sk| pk_hex(&sk.public()))
    }

    fn holds_person_key(&self) -> bool {
        self.sealed.is_some()
    }

    fn revoked(&self) -> bool {
        match (&self.list, self.me()) {
            (Some(list), Some(me)) => list.is_revoked(&me),
            _ => false,
        }
    }

    fn to_state(&self) -> StateFile {
        StateFile {
            v: 1,
            device: self.me().or(self.stored_device.clone()),
            cert: self.cert.clone(),
            person: self.list.as_ref().map(|l| l.person().to_string()),
            entries: self.list.as_ref().map(|l| l.entries()).unwrap_or_default(),
            known: self.known.clone(),
            kinds: self.kinds.clone(),
            port: self.port,
        }
    }
}

/// A live, admitted session with one of my devices.
struct Peer {
    name: String,
    conn: Connection,
    dialler: String,
    since_ms: u64,
    tx: mpsc::Sender<Out>,
    /// Pings in flight: when sent, and who waits for the answer
    inflight: HashMap<u64, (Instant, Option<oneshot::Sender<f64>>)>,
    rtt_ms: Option<f64>,
}

impl Peer {
    /// Queues a frame. A full queue means the peer does not read: it is closed, not waited for.
    fn send(&self, out: Out) {
        if let Err(mpsc::error::TrySendError::Full(_)) = self.tx.try_send(out) {
            self.conn.close(close::OVERLOADED.into(), b"overloaded");
        }
    }
}

enum Out {
    Frame(Ctl),
    /// Flush what is queued, then close the connection with this code
    Close(u32, &'static [u8]),
}

enum Decision {
    Approve {
        person: Box<SecretKey>,
        with_person_key: bool,
        replaces: Option<String>,
        takes: Option<InitialSwitches>,
        reply: oneshot::Sender<RpcResult>,
    },
    Deny,
}

/// A request waiting for the person, keyed by the new device's id. The code is never shown on this
/// side: the person types the one the new device shows, and it is compared here.
struct Pending {
    name: String,
    code: String,
    wrong_codes: u32,
    addr: Option<SocketAddr>,
    at_ms: u64,
    expires_ms: u64,
    decide: Option<oneshot::Sender<Decision>>,
}

/// The approving side's enrolment: open while the person is adding a device, and its requests.
/// One lock for both, so a request is never let in after the window closed and its requests ended.
#[derive(Default)]
struct Enrolments {
    open_until: Option<(Instant, u64)>,
    requests: BTreeMap<String, Pending>,
}

impl Enrolments {
    fn open(&self) -> bool {
        self.open_until.is_some_and(|(until, _)| Instant::now() < until)
    }
}

#[derive(Clone, Debug, Default)]
enum Enrolling {
    #[default]
    Idle,
    Waiting {
        code: String,
        target: String,
    },
    Failed {
        reason: String,
    },
}

#[derive(Clone, Copy)]
struct Backoff {
    next: Instant,
    delay: Duration,
}

pub struct Daemon {
    cfg: Config,
    store: Store,
    id: Mutex<Identity>,
    endpoint: OnceLock<Endpoint>,
    starting: tokio::sync::Mutex<()>,
    events: broadcast::Sender<(String, Value)>,
    /// Lock order: `peers` before `id`, never the other way round
    peers: Mutex<HashMap<String, Peer>>,
    dialing: Mutex<HashMap<String, Option<Backoff>>>,
    /// Devices whose connection was closed as a duplicate, waiting for the one that won
    /// ([`REJOIN_GRACE`]); still online for whoever asks the presence events
    rejoining: Mutex<HashSet<String>>,
    enrolments: Mutex<Enrolments>,
    limiter: Mutex<RateLimiter>,
    unadmitted: Arc<Semaphore>,
    enrolling: Mutex<Enrolling>,
    ping_n: AtomicU64,
    last_seen: Mutex<HashMap<String, u64>>,
    profile: Mutex<Profile>,
    /// Shared projects: membership chains, op logs and projections. A leaf lock, like `profile`
    projects: Mutex<Projects>,
    /// Forwarding between my devices, and the status (capacity, API range) they exchange
    pub(crate) fwd: Forwarding,
    /// Shared projects' sync: git refs and live sessions with members' devices
    pub(crate) sync: Sync,
    /// Signatures with the person key waiting for the person's confirmation. A leaf lock
    signing: Mutex<Signing>,
    /// The "My devices" space, on a thread of its own
    mine: mine::Handle,
    /// Per device of mine: whether it announced the space, and its catch-up. A leaf lock
    mine_peers: Mutex<HashMap<String, PeerMine>>,
    /// `Mine*` frames received: a daemon that has no space, or another person's, counts them here
    mine_frames: AtomicU64,
    /// Merges of peers' `MineOps` waiting for the space's thread ([`MINE_OPS_PER_PEER`])
    mine_ops_gate: mine::Gate,
    /// Answers to peers' `MineWant` waiting for the space's thread ([`MINE_SERVES_PER_PEER`])
    mine_serve_gate: mine::Gate,
    /// This run caught up with another device of mine: a summary marked `last` came, and every
    /// op of this device's own chain it named above this device's head was taken
    mine_caught_up: AtomicBool,
    /// No other device of the person was in the list when this daemon started (a first device,
    /// or one not enrolled yet): there was nobody to catch up with, so its writes are not held
    mine_started_alone: bool,
}

/// Wants of one peer's space sent at once; the rest wait, so a catch-up of many scopes neither
/// floods the peer's queue nor this one's
const MINE_WANTS: usize = 8;
/// `MineOps` frames of one peer whose merge waits for the space's thread: room for the answers to
/// every want in flight and a few new ops; past it a frame is dropped and fetched later by a want
const MINE_OPS_PER_PEER: usize = MINE_WANTS + 4;
/// The same, every peer together: what a flood can hold in memory is this many frames of 4 MiB
const MINE_OPS_TOTAL: usize = 32;
/// `MineWant`s of one peer being answered: twice what an honest peer keeps in flight
const MINE_SERVES_PER_PEER: usize = 2 * MINE_WANTS;
/// The same, every peer together
const MINE_SERVES_TOTAL: usize = 64;
/// Catch-ups one peer may have waiting: every author of every repository, with room to spare. A
/// device of mine that names more (made-up scopes) is not followed past it
const MINE_MAX_WANTS: usize = 1 << 15;

/// One of my devices, as the space sees it.
#[derive(Default)]
struct PeerMine {
    /// It announced the space (`Ctl::Status.mine`): only then does it get `Mine*` frames
    on: bool,
    /// The version it announced, which `presence.list` says as `mine`
    version: Option<u8>,
    /// Its signals, through the project signal's token bucket
    budget: Option<SignalBudget>,
    /// `(scope, author)` to what is asked of it
    wants: HashMap<(String, String), Want>,
    /// Wants not sent yet, in order
    queue: VecDeque<(String, String)>,
    /// Its summary's frames still being read into wants
    summary_pending: usize,
    /// Its summary's last frame came
    summary_last: bool,
}

impl PeerMine {
    fn in_flight(&self) -> usize {
        self.wants.values().filter(|w| w.sent).count()
    }
}

/// A catch-up of one author in one scope from one peer.
struct Want {
    /// The peer's head when it was asked: what "of" counts to
    target: u64,
    /// This device's head when the next page was asked for
    after: u64,
    /// This device holds nothing of the author below the peer's floor: the first op it is served
    /// is taken as an anchor
    anchor: bool,
    sent: bool,
    /// The peer showed an op above `target` while this want was in flight (a frame dropped at the
    /// gate, or one that did not follow the head): the page that answers it may stop short of that
    /// op, which nothing else would ask for again, so the answer asks once more
    stale: bool,
}

impl Want {
    fn raise(&mut self, top: u64) {
        if top > self.target {
            self.target = top;
            self.stale |= self.sent;
        }
    }
}

impl Daemon {
    pub fn new(cfg: Config) -> Result<Arc<Self>> {
        let writer = Writer::spawn(cfg.write_hook.clone());
        let store = Store::open_with(&cfg.data_dir, writer.clone())?;
        let state = store.load()?;
        let list = match &state.person {
            Some(p) => Some(DeviceList::from_entries(p, state.entries.clone())?),
            None => None,
        };
        let profile = Profile::from_file(store.load_json::<ProfileFile>(PROFILE_FILE)?);
        let sealed = store.load_opt::<SealedPersonKey>(personkey::FILE)?;
        let projects = Projects::open_with(&cfg.data_dir, writer.clone());
        let space = Space::open(&cfg.data_dir.join(mine::MINE_DIR))?;
        let started_alone = list.as_ref().is_none_or(|l| {
            !l.view()
                .devices
                .values()
                .any(|d| d.revoked.is_none() && Some(&d.device) != state.device.as_ref())
        });
        let (events, _) = broadcast::channel(1024);
        let id = Identity {
            device_sk: None,
            sealed,
            unclaimed_wrap: None,
            profile_key: None,
            cert: state.cert.clone(),
            list,
            known: state.known.clone(),
            kinds: state.kinds.clone(),
            port: state.port,
            stored_device: state.device.clone(),
        };
        let fwd = Forwarding::new(cfg.forward_max_body)
            .relay_limits(cfg.relay_forward_rate, cfg.relay_max_body.min(cfg.forward_max_body));
        let sync = Sync::new(cfg.data_dir.clone(), writer, cfg.git_sync, cfg.git_debounce);
        Ok(Arc::new(Daemon {
            fwd,
            sync,
            cfg,
            store,
            id: Mutex::new(id),
            endpoint: OnceLock::new(),
            starting: tokio::sync::Mutex::new(()),
            events,
            peers: Mutex::new(HashMap::new()),
            dialing: Mutex::new(HashMap::new()),
            rejoining: Mutex::new(HashSet::new()),
            enrolments: Mutex::new(Enrolments::default()),
            limiter: Mutex::new(RateLimiter::default()),
            unadmitted: Arc::new(Semaphore::new(MAX_UNADMITTED)),
            enrolling: Mutex::new(Enrolling::Idle),
            ping_n: AtomicU64::new(0),
            last_seen: Mutex::new(HashMap::new()),
            profile: Mutex::new(profile),
            projects: Mutex::new(projects),
            signing: Mutex::new(Signing::default()),
            mine: mine::Handle::spawn(space),
            mine_peers: Mutex::new(HashMap::new()),
            mine_frames: AtomicU64::new(0),
            mine_ops_gate: mine::Gate::default(),
            mine_serve_gate: mine::Gate::default(),
            mine_caught_up: AtomicBool::new(false),
            mine_started_alone: started_alone,
        }))
    }

    pub fn subscribe(&self) -> broadcast::Receiver<(String, Value)> {
        self.events.subscribe()
    }

    fn emit(&self, kind: &str, payload: Value) {
        let _ = self.events.send((kind.to_string(), payload));
    }

    /// The state file from a snapshot taken under `id`, written by the writer thread once the
    /// caller let go of the lock: the newest snapshot wins.
    fn persist(&self, id: &Identity) {
        if let Err(e) = self.store.save(id.to_state()) {
            log!("could not save the state file: {e:#}");
        }
    }

    /// Where the writer's queue stands, taken before a change hands its files over.
    pub(crate) fn mark(&self) -> Mark {
        self.store.writer().mark()
    }

    /// Waits, without holding a lock or a thread, until every file handed to the writer so far is
    /// on disk: for an answer that promises a change is stored. Fails when a write handed over
    /// after `since` failed: the change is in memory only, and must neither be announced as made
    /// nor leave the device.
    pub(crate) async fn flushed(&self, since: Mark) -> Result<(), RpcError> {
        self.store
            .writer()
            .flush(since)
            .await
            .map_err(|e| RpcError::app("bad-state", format!("the change could not be stored: {e:#}")))
    }

    /// Waits like [`Self::flushed`], and fails while any file is behind memory (its last write
    /// failed): for this device's signed data before it leaves the device, since one lost in a
    /// crash after it left would be signed again with the same seq, a fork its peers refuse.
    pub(crate) async fn stored(&self) -> Result<(), RpcError> {
        self.store
            .writer()
            .stored()
            .await
            .map_err(|e| RpcError::app("bad-state", format!("this device's files are behind: {e:#}")))
    }

    fn me(&self) -> Option<String> {
        self.id.lock().unwrap().me()
    }

    /// The keys the core's vault must keep, for `identity.readKeys` only: the device key, the
    /// profile key and, once after it was made, the wrap key of the sealed person key.
    fn keys_json(id: &Identity) -> Value {
        json!({
            "deviceKey": id.device_sk.as_ref().map(sk_hex),
            "personWrapKey": id.unclaimed_wrap.as_ref().map(personkey::wrap_key_hex),
            "profileKey": id.profile_key.as_ref().map(profile::key_hex),
            "holdsPersonKey": id.holds_person_key(),
        })
    }

    /// Tells the core its keys changed. The event carries none: any process that reaches the
    /// socket may subscribe, so the core reads them with `identity.readKeys` and the capability.
    fn emit_keys(&self) {
        self.emit("identity.keys", json!({}));
    }

    /// `identity.readKeys`: the keys, to the core alone, each proof good once.
    fn read_keys(&self, p: ReadKeysParams, caller: &Caller) -> RpcResult {
        let cap = self.capability()?;
        cap.check(caller.pid, &signing::read_keys_msg(p.seq), &p.proof)?;
        {
            let mut s = self.signing.lock().unwrap();
            if p.seq <= s.last_read_seq {
                return Err(RpcError::app("no-capability", "this proof was used already"));
            }
            s.last_read_seq = p.seq;
        }
        let mut id = self.id.lock().unwrap();
        let keys = Self::keys_json(&id);
        // Handed over: the daemon keeps no way to open the person key
        id.unclaimed_wrap = None;
        Ok(keys)
    }

    fn capability(&self) -> Result<&Capability, RpcError> {
        self.cfg.capability.as_deref().ok_or_else(|| {
            RpcError::app("no-capability", "this daemon was started without the core's capability")
        })
    }

    /// Seals the person key for this device under a new wrap key, hands it to the writer, and keeps
    /// the wrap key only until the core reads it. The profile key follows from the person key.
    /// The caller waits for [`Self::sealed_written`] once `id` is released, and before it tells the
    /// core of the new keys: the vault drops a key in the clear once it holds the wrap key.
    fn seal_person_key(&self, id: &mut Identity, person: &SecretKey) -> Result<Written, RpcError> {
        let device = id.me().ok_or_else(|| RpcError::app("bad-state", "no device key"))?;
        let wrap = personkey::new_wrap_key();
        let sealed = SealedPersonKey::seal(person, &device, &wrap)
            .map_err(|e| RpcError::app("bad-state", format!("{e:#}")))?;
        let written = self
            .store
            .save_json_written(personkey::FILE, sealed.clone())
            .map_err(|e| RpcError::app("bad-state", format!("writing the sealed person key: {e:#}")))?;
        id.sealed = Some(sealed);
        id.unclaimed_wrap = Some(wrap);
        id.profile_key = Some(profile::derive_key(person));
        Ok(written)
    }

    async fn sealed_written(written: Option<Written>) -> Result<(), RpcError> {
        match written {
            Some(w) => w
                .done()
                .await
                .map_err(|e| RpcError::app("bad-state", format!("writing the sealed person key: {e:#}"))),
            None => Ok(()),
        }
    }

    pub async fn call(self: &Arc<Self>, method: &str, p: Value) -> RpcResult {
        self.call_as(method, p, &Caller::default()).await
    }

    /// A request from the socket, with who sent it: the signing methods need the caller's pid.
    pub async fn call_as(self: &Arc<Self>, method: &str, p: Value, caller: &Caller) -> RpcResult {
        let mark = self.mark();
        let r = self.dispatch(method, p, caller).await;
        // A change the caller asked for is on disk before the answer says it was made, and one the
        // disk refused is no change made. Reads never wait here, so a slow write holds up no
        // `identity.status` or `presence.list`
        if STORING.contains(&method) {
            let stored = self.flushed(mark).await;
            return r.and_then(|v| stored.map(|()| v));
        }
        r
    }

    async fn dispatch(self: &Arc<Self>, method: &str, p: Value, caller: &Caller) -> RpcResult {
        match method {
            "identity.status" => Ok(self.status()),
            "identity.readKeys" => self.read_keys(params(p)?, caller),
            "signing.list" => Ok(self.signing.lock().unwrap().list_json()),
            "signing.confirm" => self.signing_confirm(params(p)?, caller).await,
            "identity.load" => self.load(params(p)?).await,
            "identity.createPerson" => self.create_person(params(p)?).await,
            "identity.recoverFromFile" => self.recover_from_file(params(p)?).await,
            "identity.exportRecoveryFile" => self.export_recovery_file(params(p)?, caller).await,
            "devices.list" => Ok(self.devices_list()),
            "devices.enrolStart" => self.enrol_start(params(p)?).await,
            "devices.enrolOpen" => self.enrol_open(params(p)?),
            "devices.enrolClose" => Ok(self.enrol_close()),
            "devices.enrolPending" => Ok(self.enrol_pending()),
            "devices.enrolApprove" => self.enrol_approve(params(p)?, caller).await,
            "devices.enrolDeny" => self.enrol_deny(params(p)?),
            "devices.revoke" => self.revoke(params(p)?, caller).await,
            "devices.rename" => self.rename(params(p)?, caller).await,
            "presence.list" => Ok(self.presence_list()),
            "presence.ping" => self.ping(params(p)?).await,
            "presence.setKind" => Ok(self.set_kind(params(p)?)),
            "profile.read" => self.profile_read(),
            "profile.write" => self.profile_write(params(p)?).await,
            "profile.switches" => Ok(self.profile_switches()),
            "profile.setSwitches" => self.profile_set_switches(params(p)?),
            "profile.confirm" => self.profile_confirm(params(p)?),
            "capacity.report" => self.capacity_report(params(p)?),
            "project.sync" => {
                let p: project::ProjectParams = params(p)?;
                project::refs::round(self, &p.project).await
            }
            "project.syncStatus" => self.project_sync_status(params(p)?),
            "project.signal" => self.project_signal(params(p)?),
            "project.leave" => self.project_leave(params(p)?).await,
            "mine.append" => self.mine_append(params(p)?).await,
            "mine.read" => self.mine_read(params(p)?).await,
            "mine.signal" => self.mine_signal(params(p)?),
            "mine.status" => self.mine_status(params(p)?).await,
            "mine.configure" => self.mine_configure(params(p)?).await,
            "mine.clear" => self.mine_clear(params(p)?).await,
            m if m.starts_with("project.") => self.project_call(m, p, caller).await,
            "forward.open" | "forward.accept" => Err(RpcError::app(
                "bad-params",
                format!("{method} is the first request of a connection of its own"),
            )),
            _ => Err(RpcError::not_found(method)),
        }
    }

    // ---- identity -------------------------------------------------------------------------

    fn state_name(&self, id: &Identity) -> &'static str {
        if id.device_sk.is_none() {
            return if id.stored_device.is_some() { "locked" } else { "new" };
        }
        if id.revoked() {
            return "revoked";
        }
        if id.cert.is_some() {
            return "enrolled";
        }
        match *self.enrolling.lock().unwrap() {
            Enrolling::Waiting { .. } => "enrolling",
            _ => "unenrolled",
        }
    }

    pub(crate) fn my_addrs(&self) -> KnownAddrs {
        let Some(ep) = self.endpoint.get() else { return KnownAddrs::default() };
        let addr = ep.addr();
        let mut addrs: Vec<SocketAddr> = addr.ip_addrs().copied().collect();
        if addrs.is_empty() {
            addrs = ep.bound_sockets().into_iter().filter(|a| !a.ip().is_unspecified()).collect();
        }
        addrs.truncate(8);
        KnownAddrs {
            addrs,
            relay: addr.relay_urls().next().map(|u| u.to_string()),
            last_seen_ms: Some(now_ms()),
        }
    }

    pub fn status(&self) -> Value {
        let id = self.id.lock().unwrap();
        let state = self.state_name(&id);
        let view = id.list.as_ref().map(|l| l.view());
        let me = id.me().or(id.stored_device.clone());
        let device_name = me.as_ref().and_then(|m| view.as_ref()?.devices.get(m).map(|d| d.name.clone()));
        let enrolling = self.enrolling.lock().unwrap().clone();
        let mine = self.my_addrs();
        let qr = match (&id.device_sk, self.endpoint.get()) {
            (Some(sk), Some(_)) if !mine.addrs.is_empty() || mine.relay.is_some() => {
                Some(QrPayload::for_key(&sk.public(), mine.addrs.clone(), mine.relay.clone()).encode())
            }
            _ => None,
        };
        json!({
            "state": state,
            "deviceId": me,
            "deviceName": device_name,
            "person": id.list.as_ref().map(|l| l.person().to_string()),
            "personName": view.as_ref().and_then(|v| v.person_name.clone()),
            "holdsPersonKey": id.holds_person_key(),
            "holdsProfileKey": id.profile_key.is_some(),
            "addrs": mine.addrs,
            "relay": mine.relay,
            "qr": qr,
            "enrol": match enrolling {
                Enrolling::Idle => json!({"state": "idle"}),
                Enrolling::Waiting { code, target } => json!({"state": "waiting", "code": code, "target": target}),
                Enrolling::Failed { reason } => json!({"state": "failed", "reason": reason}),
            },
        })
    }

    async fn load(self: &Arc<Self>, p: LoadParams) -> RpcResult {
        let device_sk =
            sk_from_hex(&p.device_key).map_err(|e| RpcError::params(format!("deviceKey: {e}")))?;
        let person_sk = match &p.person_key {
            Some(k) => Some(sk_from_hex(k).map_err(|e| RpcError::params(format!("personKey: {e}")))?),
            None => None,
        };
        let given_profile_key = match &p.profile_key {
            Some(k) => {
                Some(profile::key_from_hex(k).map_err(|e| RpcError::params(format!("profileKey: {e}")))?)
            }
            None => None,
        };
        let me = pk_hex(&device_sk.public());
        // A person key in the clear is what the vault kept before the key was sealed: it is sealed
        // now, under a new wrap key the core reads and keeps instead (the migration)
        let mut sealing = None;
        {
            let mut id = self.id.lock().unwrap();
            if let Some(cur) = id.me()
                && cur != me
            {
                return Err(RpcError::app("bad-state", "another device key is already loaded"));
            }
            if let Some(stored) = &id.stored_device
                && *stored != me
            {
                return Err(RpcError::app(
                    "state-mismatch",
                    "the data directory belongs to another device key",
                ));
            }
            if let (Some(psk), Some(list)) = (&person_sk, &id.list)
                && pk_hex(&psk.public()) != list.person()
            {
                return Err(RpcError::app("state-mismatch", "the person key is not this device's person"));
            }
            // A state file with a certificate but no list (lost, or edited by hand) still names the
            // person: a person key is taken only if it signed this device's certificate
            if let (Some(psk), Some(cert)) = (&person_sk, &id.cert)
                && pk_hex(&psk.public()) != cert.person
            {
                return Err(RpcError::app(
                    "state-mismatch",
                    "the person key did not sign this device's certificate",
                ));
            }
            if let Some(cert) = &id.cert
                && cert.device != me
            {
                return Err(RpcError::app("state-mismatch", "the stored certificate is for another key"));
            }
            if let Some(sealed) = &id.sealed {
                if sealed.device != me {
                    return Err(RpcError::app(
                        "state-mismatch",
                        "the sealed person key belongs to another device key",
                    ));
                }
                if id.list.as_ref().is_some_and(|l| l.person() != sealed.person)
                    || person_sk.as_ref().is_some_and(|psk| pk_hex(&psk.public()) != sealed.person)
                {
                    return Err(RpcError::app("state-mismatch", "the sealed person key is another person's"));
                }
            }
            id.device_sk = Some(device_sk.clone());
            id.stored_device = Some(me.clone());
            if let Some(given) = given_profile_key {
                id.profile_key = Some(given);
            }
            if let Some(psk) = &person_sk {
                sealing = Some(self.seal_person_key(&mut id, psk)?);
            }
            // The state file was lost but the vault kept the person key: issue ourselves a new
            // certificate, as the first device did
            if let (None, Some(psk)) = (&id.cert, &person_sk) {
                let name = p.device_name.clone().unwrap_or_else(|| "this device".into());
                let cert = DeviceCert::issue(
                    psk,
                    &device_sk.public(),
                    &check_name(&name).map_err(|e| RpcError::params(e.to_string()))?,
                );
                let list = id.list.get_or_insert_with(|| DeviceList::new(&pk_hex(&psk.public())));
                list.append(psk, Change::Enrol { cert: cert.clone(), holds_person_key: true })
                    .map_err(|e| RpcError::app("bad-state", e.to_string()))?;
                id.cert = Some(cert);
            }
            self.persist(&id);
        }
        let sealed_now = sealing.is_some();
        Self::sealed_written(sealing).await?;
        self.start_endpoint(device_sk).await?;
        if sealed_now {
            self.emit_keys();
        }
        Ok(self.status())
    }

    async fn create_person(self: &Arc<Self>, p: CreatePersonParams) -> RpcResult {
        let person_name =
            check_name(&p.person_name).map_err(|e| RpcError::params(format!("personName: {e}")))?;
        let device_name =
            check_name(&p.device_name).map_err(|e| RpcError::params(format!("deviceName: {e}")))?;
        let (device_sk, sealing) = {
            let mut id = self.id.lock().unwrap();
            self.check_can_join(&id)?;
            let device_sk = id.device_sk.clone().unwrap_or_else(SecretKey::generate);
            let person_sk = SecretKey::generate();
            let cert = DeviceCert::issue(&person_sk, &device_sk.public(), &device_name);
            let list = DeviceList::genesis(&person_sk, &person_name, cert.clone())
                .map_err(|e| RpcError::app("bad-state", e.to_string()))?;
            id.stored_device = Some(pk_hex(&device_sk.public()));
            id.device_sk = Some(device_sk.clone());
            let sealing = self.seal_person_key(&mut id, &person_sk)?;
            id.cert = Some(cert);
            id.list = Some(list);
            self.persist(&id);
            (device_sk, sealing)
        };
        Self::sealed_written(Some(sealing)).await?;
        self.start_endpoint(device_sk).await?;
        self.emit_keys();
        self.emit("devices.changed", json!({}));
        Ok(self.status())
    }

    /// A device joins a person once: refuse when it already has a certificate or waits for one.
    fn check_can_join(&self, id: &Identity) -> Result<(), RpcError> {
        if id.device_sk.is_none() && id.stored_device.is_some() {
            return Err(RpcError::app("locked", "load this device's key first (identity.load)"));
        }
        if id.cert.is_some() {
            return Err(RpcError::app("bad-state", "this device is already enrolled"));
        }
        if matches!(*self.enrolling.lock().unwrap(), Enrolling::Waiting { .. }) {
            return Err(RpcError::app("bad-state", "this device is waiting for an enrolment"));
        }
        Ok(())
    }

    async fn recover_from_file(self: &Arc<Self>, p: RecoverParams) -> RpcResult {
        let device_name =
            check_name(&p.device_name).map_err(|e| RpcError::params(format!("deviceName: {e}")))?;
        self.check_can_join(&self.id.lock().unwrap())?;
        let file = p.file.clone();
        let pass = p.passphrase.clone();
        let rec = tokio::task::spawn_blocking(move || recovery::open(&file, &pass))
            .await
            .map_err(|e| RpcError::app("bad-state", e.to_string()))?
            .map_err(|e| {
                let msg = format!("{e:#}");
                if msg.contains("passphrase") {
                    RpcError::app("wrong-passphrase", msg)
                } else {
                    RpcError::app("bad-file", msg)
                }
            })?;
        let (device_sk, sealing) = {
            let mut id = self.id.lock().unwrap();
            self.check_can_join(&id)?;
            let device_sk = id.device_sk.clone().unwrap_or_else(SecretKey::generate);
            let person = pk_hex(&rec.person_key.public());
            let mut list = DeviceList::from_entries(&person, rec.entries)
                .map_err(|e| RpcError::app("bad-file", e.to_string()))?;
            if list.is_empty() {
                list.append(&rec.person_key, Change::Person { name: rec.person_name.clone() })
                    .map_err(|e| RpcError::app("bad-file", e.to_string()))?;
            }
            let cert = DeviceCert::issue(&rec.person_key, &device_sk.public(), &device_name);
            list.append(&rec.person_key, Change::Enrol { cert: cert.clone(), holds_person_key: true })
                .map_err(|e| RpcError::app("bad-state", e.to_string()))?;
            for (dev, k) in rec.known {
                if pk_from_hex(&dev).is_ok() {
                    id.known.entry(dev).or_default().absorb(&k);
                }
            }
            id.stored_device = Some(pk_hex(&device_sk.public()));
            id.device_sk = Some(device_sk.clone());
            let sealing = self.seal_person_key(&mut id, &rec.person_key)?;
            id.cert = Some(cert);
            id.list = Some(list);
            self.persist(&id);
            (device_sk, sealing)
        };
        Self::sealed_written(Some(sealing)).await?;
        self.start_endpoint(device_sk).await?;
        self.emit_keys();
        self.emit("devices.changed", json!({}));
        Ok(self.status())
    }

    /// The recovery file holds the person key: it is made only once the person confirmed it here.
    async fn export_recovery_file(self: &Arc<Self>, p: ExportParams, caller: &Caller) -> RpcResult {
        let passphrase = Zeroizing::new(p.passphrase);
        recovery::check_passphrase(&passphrase).map_err(|e| RpcError::params(e.to_string()))?;
        self.check_signer(caller)?;
        if self.id.lock().unwrap().list.is_none() {
            return Err(RpcError::app("not-enrolled", "no device list"));
        }
        let c = self
            .confirmation(
                caller,
                "recovery-export",
                "Export the person key in a recovery file sealed with a passphrase".into(),
                json!({}),
                None,
            )
            .await?;
        let mine = self.my_addrs();
        let read = {
            let id = self.id.lock().unwrap();
            id.list.as_ref().map(|list| {
                let name = list.view().person_name.unwrap_or_default();
                let mut known: Vec<(String, KnownAddrs)> = id.known.clone().into_iter().collect();
                if let Some(me) = id.me() {
                    known.push((me, mine));
                }
                (name, list.entries(), known)
            })
        };
        let r = match read {
            None => Err(RpcError::app("not-enrolled", "no device list")),
            Some((name, entries, known)) => {
                let person = c.key.clone();
                let kdf = self.cfg.kdf;
                tokio::task::spawn_blocking(move || {
                    recovery::seal(&person, &name, entries, known, &passphrase, kdf)
                })
                .await
                .map_err(|e| RpcError::app("bad-state", e.to_string()))
                .and_then(|r| r.map_err(|e| RpcError::app("bad-state", e.to_string())))
                .map(|file| json!({"file": file}))
            }
        };
        c.finish(&r);
        r
    }

    // ---- signatures with the person key -----------------------------------------------------

    /// What every request to sign with the person key needs before it is even queued: the core's
    /// capability, a request from the core's own process, and the person key sealed here.
    fn check_signer(&self, caller: &Caller) -> Result<(), RpcError> {
        if !self.capability()?.from_core(caller.pid) {
            return Err(RpcError::app(
                "not-the-core",
                "only the core that started this daemon asks for a signature with the person key",
            ));
        }
        if !self.id.lock().unwrap().holds_person_key() {
            return Err(RpcError::app("no-person-key", "this device does not hold the person key"));
        }
        Ok(())
    }

    /// Queues a signature with the person key and waits for the person: the key opened for it once
    /// they confirmed (`signing.confirm`), `signature-denied` or `signature-expired` otherwise.
    /// `until_ms` ends the wait sooner (an enrolment request that expires first).
    async fn confirmation(
        &self,
        caller: &Caller,
        kind: &'static str,
        summary: String,
        data: Value,
        until_ms: Option<u64>,
    ) -> Result<Confirmed, RpcError> {
        self.check_signer(caller)?;
        let now = now_ms();
        let mut expires_ms = now + self.cfg.signature_ttl.as_millis() as u64;
        if let Some(u) = until_ms {
            expires_ms = expires_ms.min(u);
        }
        let wait = Duration::from_millis(expires_ms.saturating_sub(now));
        let id = hex::encode(crate::keys::random_bytes::<16>());
        let (tx, rx) = oneshot::channel();
        let pending = signing::Pending {
            kind,
            summary,
            data,
            at_ms: now,
            expires_ms,
            until: Instant::now() + wait,
            decide: Some(tx),
        };
        let shown = pending.to_json(&id);
        {
            let mut s = self.signing.lock().unwrap();
            if s.pending.len() >= signing::MAX_PENDING {
                return Err(RpcError::app(
                    "too-many-pending",
                    "too many signatures wait for the person's confirmation",
                ));
            }
            s.pending.insert(id.clone(), pending);
        }
        self.emit("signing.pending", shown);
        let decision = tokio::select! {
            d = rx => d.ok(),
            _ = tokio::time::sleep(wait) => None,
        };
        self.signing.lock().unwrap().pending.remove(&id);
        let (outcome, r) = match decision {
            Some(signing::Decision::Approve { key, done }) => ("approved", Ok(Confirmed { key, done })),
            Some(signing::Decision::Deny) => {
                ("denied", Err(RpcError::app("signature-denied", "the person refused this signature")))
            }
            None => (
                "expired",
                Err(RpcError::app("signature-expired", "nobody confirmed this signature in time")),
            ),
        };
        self.emit("signing.resolved", json!({"id": id, "kind": kind, "outcome": outcome}));
        r
    }

    /// `signing.confirm`: the person's answer, from the core alone (its pid and the capability's
    /// proof). Approving sends the wrap key the core keeps; the key it opens signs once and is
    /// dropped. A wrong wrap key leaves the request waiting.
    async fn signing_confirm(&self, p: ConfirmSignatureParams, caller: &Caller) -> RpcResult {
        if p.decision != "approve" && p.decision != "deny" {
            return Err(RpcError::params("decision: approve or deny"));
        }
        self.capability()?.check(caller.pid, &signing::confirm_msg(&p.id, &p.decision), &p.proof)?;
        let gone = || RpcError::app("no-such-signature", "no signature with this id waits");
        let waiting = |s: &Signing| {
            s.pending.get(&p.id).is_some_and(|w| w.decide.is_some() && w.until > Instant::now())
        };
        if !waiting(&self.signing.lock().unwrap()) {
            return Err(gone());
        }
        if p.decision == "deny" {
            let decide = self.signing.lock().unwrap().pending.get_mut(&p.id).and_then(|w| w.decide.take());
            let decide = decide.ok_or_else(gone)?;
            let _ = decide.send(signing::Decision::Deny);
            return Ok(json!({}));
        }
        let wrap = personkey::wrap_key_from_hex(p.wrap_key.as_deref().unwrap_or_default())
            .map_err(|e| RpcError::params(format!("wrapKey: {e}")))?;
        let (key, derived) = {
            let mut id = self.id.lock().unwrap();
            let me = id.me().ok_or_else(|| RpcError::app("locked", "no device key loaded"))?;
            let sealed = id
                .sealed
                .as_ref()
                .ok_or_else(|| RpcError::app("no-person-key", "this device does not hold the person key"))?;
            let key = sealed
                .open(&me, &wrap)
                .map_err(|_| RpcError::app("wrong-wrap-key", "the wrap key does not open the person key"))?;
            // A vault that lacked the profile key gets it back from the person key it opened
            let derived = id.profile_key.is_none();
            if derived {
                id.profile_key = Some(profile::derive_key(&key));
            }
            (key, derived)
        };
        drop(wrap);
        if derived {
            self.emit_keys();
        }
        let decide = self.signing.lock().unwrap().pending.get_mut(&p.id).and_then(|w| w.decide.take());
        let decide = decide.ok_or_else(gone)?;
        let (done, outcome) = oneshot::channel();
        if decide.send(signing::Decision::Approve { key: Box::new(key), done }).is_err() {
            return Err(gone());
        }
        match outcome.await {
            Ok(Ok(())) => Ok(json!({})),
            Ok(Err(e)) => Err(e),
            Err(_) => Err(RpcError::app("signature-failed", "the request ended before it was signed")),
        }
    }

    /// What a shared project's request would have the owner's person key sign, in words and data.
    fn project_signature(&self, method: &str, p: &Value) -> (&'static str, String, Value) {
        let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let project = text(&p["project"]).trim().to_ascii_lowercase();
        let (project_name, members) = self
            .with_projects(|ps| {
                ps.get(&project).map(|x| (x.chain().name().to_string(), x.chain().members_json()))
            })
            .unwrap_or_default();
        // A person by name and the start of their id: two members may share a name, and an invitee's
        // name is only what the request says, so the id is what tells them apart
        let short = |person: &str| person.chars().take(8).collect::<String>();
        let member = |person: &str| match members
            .iter()
            .find(|m| m["person"] == json!(person))
            .and_then(|m| m["name"].as_str())
        {
            Some(name) => format!("{name} ({})", short(person)),
            None => short(person),
        };
        let people = |v: &Value| {
            let names: Vec<String> =
                v.as_array().map(|a| a.iter().map(|p| member(&text(p))).collect()).unwrap_or_default();
            names.join(", ")
        };
        let rule = |kind: &Value, named: &Value| match kind.as_str() {
            Some("members") => "every member".to_string(),
            Some("owner") => "only you".to_string(),
            Some("people") => format!("you and {}", people(named)),
            other => other.unwrap_or_default().to_string(),
        };
        match method {
            "project.create" => {
                let name = text(&p["name"]);
                (
                    "project-create",
                    format!("Create the shared project \u{201c}{name}\u{201d}, owned by you"),
                    json!({"name": name, "remote": p["remote"]}),
                )
            }
            // The owner's own person: a ticket for the owner's other devices, no one else's
            "project.invite"
                if self.id.lock().unwrap().list.as_ref().map(|l| l.person().to_string())
                    == Some(text(&p["person"]).trim().to_ascii_lowercase()) =>
            {
                (
                    "project-invite",
                    format!("Let your other devices join \u{201c}{project_name}\u{201d}, as its owner"),
                    json!({"project": project, "projectName": project_name, "person": p["person"], "role": "owner"}),
                )
            }
            "project.invite" => {
                let name = text(&p["name"]);
                let role = p["role"].as_str().unwrap_or("member").to_string();
                (
                    "project-invite",
                    format!(
                        "Invite {name} (person {}) to \u{201c}{project_name}\u{201d} as {role}",
                        short(&text(&p["person"]))
                    ),
                    json!({"project": project, "projectName": project_name, "person": p["person"], "name": name, "role": role}),
                )
            }
            _ => {
                let ops: Vec<Value> = p["ops"]
                    .as_array()
                    .map(|ops| {
                        ops.iter()
                            .filter(|o| {
                                matches!(
                                    o["type"].as_str(),
                                    Some(
                                        "member.remove"
                                            | "member.role"
                                            | "project.policy"
                                            | "project.approval"
                                    )
                                )
                            })
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                let words: Vec<String> = ops
                    .iter()
                    .map(|o| match o["type"].as_str() {
                        Some("member.remove") => format!("remove {}", member(&text(&o["person"]))),
                        Some("member.role") => {
                            format!("make {} {}", member(&text(&o["person"])), text(&o["role"]))
                        }
                        // The rule's values, not only that it changes: "who creates items" alone
                        // reads the same for every member and for one person the request names
                        Some("project.policy") => {
                            let who = rule(&o["create"], &o["creators"]);
                            let agents =
                                if o["agents"].as_bool() == Some(false) { "no agent" } else { "agents too" };
                            let arrival = match o["arrival"].as_str() {
                                Some("people") => people(&o["arrivalPeople"]),
                                Some("creator") => "their creator".to_string(),
                                _ => "nobody".to_string(),
                            };
                            format!("let {who} create items, {agents}; assigned items go to {arrival}")
                        }
                        _ => {
                            let who = rule(&o["approvers"], &o["people"]);
                            let required = o["required"].as_u64().unwrap_or(1);
                            let s = if required == 1 { "" } else { "s" };
                            format!("let {who} approve shared memory, {required} approval{s} binding")
                        }
                    })
                    .collect();
                (
                    "project-owner",
                    format!("In \u{201c}{project_name}\u{201d}: {}", words.join("; ")),
                    json!({"project": project, "projectName": project_name, "ops": ops}),
                )
            }
        }
    }

    // ---- devices --------------------------------------------------------------------------

    fn devices_list(&self) -> Value {
        // Read apart from `peers`: the lock order is `peers` then `id`
        let (me, person, view) = {
            let id = self.id.lock().unwrap();
            let Some(list) = &id.list else {
                return json!({"person": null, "personName": null, "devices": []});
            };
            (id.me(), list.person().to_string(), list.view())
        };
        let online: Vec<String> = self.peers.lock().unwrap().keys().cloned().collect();
        let devices: Vec<Value> = view
            .devices
            .values()
            .map(|d| {
                let mut v = serde_json::to_value(d).unwrap_or_default();
                v["self"] = json!(me.as_deref() == Some(d.device.as_str()));
                v["online"] = json!(online.contains(&d.device));
                v
            })
            .collect();
        json!({"person": person, "personName": view.person_name, "devices": devices})
    }

    /// A device's name in my list, checked before a signature is asked for it.
    fn device_name(&self, device: &str) -> Result<String, RpcError> {
        let id = self.id.lock().unwrap();
        let list = id.list.as_ref().ok_or_else(|| RpcError::app("not-enrolled", "no device list"))?;
        list.view()
            .devices
            .get(device)
            .map(|d| d.name.clone())
            .ok_or_else(|| RpcError::app("no-such-device", "no such device"))
    }

    async fn rename(self: &Arc<Self>, p: RenameParams, caller: &Caller) -> RpcResult {
        let name = check_name(&p.name).map_err(|e| RpcError::params(format!("name: {e}")))?;
        self.check_signer(caller)?;
        let old = self.device_name(&p.device)?;
        let c = self
            .confirmation(
                caller,
                "rename",
                format!("Rename the device \u{201c}{old}\u{201d} to \u{201c}{name}\u{201d}"),
                json!({"device": p.device, "from": old, "to": name}),
                None,
            )
            .await?;
        let r = self.append_confirmed(&c.key, Change::Rename { device: p.device, name }).await;
        c.finish(&r);
        r
    }

    async fn revoke(self: &Arc<Self>, p: RevokeParams, caller: &Caller) -> RpcResult {
        self.check_signer(caller)?;
        {
            let id = self.id.lock().unwrap();
            if id.me().as_deref() == Some(p.device.as_str()) {
                return Err(RpcError::app("bad-params", "a device does not revoke itself"));
            }
            if id.list.as_ref().is_some_and(|l| l.is_revoked(&p.device)) {
                return Ok(json!({}));
            }
        }
        let name = self.device_name(&p.device)?;
        let reason = p.reason.unwrap_or_default();
        let c = self
            .confirmation(
                caller,
                "revoke",
                format!("Revoke the device \u{201c}{name}\u{201d}: none of your devices will admit it again"),
                json!({"device": p.device, "name": name, "reason": reason}),
                None,
            )
            .await?;
        let r = self.append_confirmed(&c.key, Change::Revoke { device: p.device, reason }).await;
        c.finish(&r);
        r
    }

    /// Appends a rename or a revocation the person confirmed, signed with the key the
    /// confirmation opened, unless the list changed meanwhile so that it no longer applies.
    async fn append_confirmed(self: &Arc<Self>, person: &SecretKey, change: Change) -> RpcResult {
        let mark = self.mark();
        let entry = {
            let mut id = self.id.lock().unwrap();
            let list = id.list.as_mut().ok_or_else(|| RpcError::app("not-enrolled", "no device list"))?;
            let device = match &change {
                Change::Rename { device, .. } | Change::Revoke { device, .. } => device.clone(),
                _ => return Err(RpcError::app("bad-state", "only a rename or a revocation")),
            };
            if !list.view().devices.contains_key(&device) {
                return Err(RpcError::app("no-such-device", "no such device"));
            }
            if matches!(change, Change::Revoke { .. }) && list.is_revoked(&device) {
                return Ok(json!({}));
            }
            let e = list.append(person, change).map_err(|e| RpcError::app("bad-state", e.to_string()))?;
            self.persist(&id);
            e
        };
        // Signed with the list's next seq: stored before another device holds it, or a crash
        // would sign that seq again
        self.flushed(mark).await?;
        self.after_new_entries(vec![entry], None);
        Ok(json!({}))
    }

    /// New entries in my list: tell my other devices, close what they revoked, tell the core.
    fn after_new_entries(self: &Arc<Self>, entries: Vec<Entry>, from: Option<&str>) {
        if entries.is_empty() {
            return;
        }
        let revoked: Vec<String> = entries
            .iter()
            .filter_map(|e| match &e.change {
                Change::Revoke { device, .. } => Some(device.clone()),
                _ => None,
            })
            .collect();
        {
            let peers = self.peers.lock().unwrap();
            for (dev, p) in peers.iter() {
                if Some(dev.as_str()) != from {
                    p.send(Out::Frame(Ctl::Entries { entries: entries.clone() }));
                }
            }
        }
        let self_revoked = self.id.lock().unwrap().revoked();
        if self_revoked {
            log!("this device was revoked by its person");
            let all: Vec<String> = self.peers.lock().unwrap().keys().cloned().collect();
            for dev in all {
                self.drop_peer(&dev, close::REVOKED, "this device was revoked");
            }
            self.fwd.all_revoked();
            self.emit("identity.revoked", json!({}));
        } else {
            for dev in &revoked {
                self.drop_peer(dev, close::REVOKED, "revoked");
                self.fwd.device_revoked(dev);
            }
            if !revoked.is_empty() {
                self.sync.live.recheck(self);
                // Every member's daemon of each shared project learns it, and enforces it there
                self.publish_revocations();
            }
        }
        self.emit("devices.changed", json!({}));
        if !revoked.is_empty() {
            self.mine_revoked(revoked.clone());
        }
        // A revoked device's profile ops are left out from now on: the items it wrote may change
        if !revoked.is_empty() {
            let items = self.profile.lock().unwrap().items_by(&revoked);
            if !items.is_empty() {
                self.emit("profile.changed", json!({"items": items, "from": self.me()}));
            }
        }
    }

    /// Removes a peer at once (presence and admission stop now), then flushes and closes.
    fn drop_peer(&self, device: &str, code: u32, reason: &str) {
        let removed = self.peers.lock().unwrap().remove(device);
        if let Some(p) = removed {
            // A full queue cannot take the close: close at once, without the flush
            if p.tx.try_send(Out::Close(code, b"closed")).is_err() {
                p.conn.close(code.into(), b"closed");
            }
            self.went_offline(device, &p.name, reason);
        }
    }

    fn went_offline(&self, device: &str, name: &str, reason: &str) {
        self.fwd.device_offline(device);
        let at = now_ms();
        self.last_seen.lock().unwrap().insert(device.to_string(), at);
        {
            let mut id = self.id.lock().unwrap();
            id.known.entry(device.to_string()).or_default().last_seen_ms = Some(at);
        }
        self.emit("presence.offline", json!({"device": device, "name": name, "reason": reason}));
    }

    // ---- enrolment ------------------------------------------------------------------------

    fn enrol_pending(&self) -> Value {
        let e = self.enrolments.lock().unwrap();
        let requests: Vec<Value> = e
            .requests
            .iter()
            .filter(|(_, p)| p.decide.is_some())
            .map(|(device, p)| {
                json!({"device": device, "name": p.name, "address": p.addr, "atMs": p.at_ms, "expiresMs": p.expires_ms})
            })
            .collect();
        json!({"requests": requests})
    }

    /// The person started "add a device": requests are taken until `expiresMs`, and only then.
    fn enrol_open(&self, p: EnrolOpenParams) -> RpcResult {
        let limits = &self.cfg.enrol;
        let ttl = match p.ttl_ms {
            Some(0) => return Err(RpcError::params("ttlMs: at least 1")),
            Some(ms) => Duration::from_millis(ms).min(limits.max_window),
            None => limits.window,
        };
        {
            let id = self.id.lock().unwrap();
            if !id.holds_person_key() {
                return Err(RpcError::app("no-person-key", "this device does not hold the person key"));
            }
            if id.cert.is_none() || id.revoked() {
                return Err(RpcError::app("not-enrolled", "this device is not enrolled"));
            }
        }
        let expires_ms = now_ms() + ttl.as_millis() as u64;
        self.enrolments.lock().unwrap().open_until = Some((Instant::now() + ttl, expires_ms));
        Ok(json!({"expiresMs": expires_ms}))
    }

    /// The person left "add a device": no more requests, and those waiting are refused.
    fn enrol_close(&self) -> Value {
        let decides: Vec<oneshot::Sender<Decision>> = {
            let mut e = self.enrolments.lock().unwrap();
            e.open_until = None;
            e.requests.values_mut().filter_map(|p| p.decide.take()).collect()
        };
        for d in decides {
            let _ = d.send(Decision::Deny);
        }
        json!({})
    }

    async fn enrol_approve(self: &Arc<Self>, p: ApproveParams, caller: &Caller) -> RpcResult {
        // Before the code: a request nobody here could confirm is not worth a wrong code
        self.check_signer(caller)?;
        if let Some(old) = &p.replaces {
            self.device_name(old)?;
        }
        let (decide, name, expires_ms) = {
            let mut e = self.enrolments.lock().unwrap();
            let max_wrong = self.cfg.enrol.max_wrong_codes;
            let r = e
                .requests
                .get_mut(&p.device)
                .filter(|r| r.decide.is_some())
                .ok_or_else(|| RpcError::app("no-such-request", "no request from this device waits"))?;
            // The person typed the code the new device shows: no match, no certificate
            if !code_matches(&p.code, &r.code) {
                r.wrong_codes += 1;
                if r.wrong_codes >= max_wrong
                    && let Some(d) = r.decide.take()
                {
                    let _ = d.send(Decision::Deny);
                    return Err(RpcError::app(
                        "wrong-code",
                        "not the code the new device shows; the request was refused",
                    ));
                }
                return Err(RpcError::app("wrong-code", "not the code the new device shows"));
            }
            (r.decide.take(), r.name.clone(), r.expires_ms)
        };
        let decide = decide.ok_or_else(|| RpcError::app("no-such-request", "the request is gone"))?;
        let replaces_name = p.replaces.as_deref().and_then(|old| self.device_name(old).ok());
        let mut summary = format!("Enrol the device \u{201c}{name}\u{201d} as one of yours");
        if p.with_person_key {
            summary.push_str(", and hand it the person key");
        }
        if let Some(old) = &replaces_name {
            summary.push_str(&format!(", replacing \u{201c}{old}\u{201d}, which is revoked"));
        }
        let data = json!({
            "device": p.device,
            "name": name,
            "withPersonKey": p.with_person_key,
            "replaces": p.replaces,
            "replacesName": replaces_name,
            "takes": p.takes,
        });
        // The certificate waits for the person's confirmation; refused or expired, so is the request
        let c = match self.confirmation(caller, "enrol", summary, data, Some(expires_ms)).await {
            Ok(c) => c,
            Err(e) => {
                let _ = decide.send(Decision::Deny);
                return Err(e);
            }
        };
        let (reply, rx) = oneshot::channel();
        let approve = Decision::Approve {
            person: c.key.clone(),
            with_person_key: p.with_person_key,
            replaces: p.replaces,
            takes: p.takes,
            reply,
        };
        let r = match decide.send(approve) {
            Err(_) => Err(RpcError::app("no-such-request", "the request is gone")),
            Ok(()) => rx
                .await
                .map_err(|_| RpcError::app("enrol-failed", "the request ended before it was approved"))
                .and_then(|r| r),
        };
        c.finish(&r);
        r
    }

    fn enrol_deny(&self, p: DenyParams) -> RpcResult {
        let decide =
            self.enrolments.lock().unwrap().requests.get_mut(&p.device).and_then(|r| r.decide.take());
        let decide =
            decide.ok_or_else(|| RpcError::app("no-such-request", "no request from this device waits"))?;
        let _ = decide.send(Decision::Deny);
        Ok(json!({}))
    }

    /// The approving side of the enrol ALPN.
    async fn accept_enrol(
        self: Arc<Self>,
        conn: Connection,
        addr: Option<SocketAddr>,
        permit: OwnedSemaphorePermit,
    ) {
        let remote_pk = conn.remote_id();
        let remote = pk_hex(&remote_pk);
        let (me_pk, can) = {
            let id = self.id.lock().unwrap();
            let me = id.device_sk.as_ref().map(|s| s.public());
            (me, id.holds_person_key() && id.cert.is_some() && !id.revoked())
        };
        // Answered only while the person is adding a device here: at any other time nobody waits
        // for a request, and its name never reaches a screen
        let Some(me_pk) = me_pk.filter(|_| can && self.enrolments.lock().unwrap().open()) else {
            conn.close(close::REFUSED.into(), b"refused");
            return;
        };
        let from = Source { ip: addr.map(|a| a.ip()), id: *remote_pk.as_bytes() };
        let limited = self.limiter.lock().unwrap().admit(&self.cfg.enrol, Instant::now(), from);
        let full = {
            let e = self.enrolments.lock().unwrap();
            e.requests.len() >= self.cfg.enrol.max_pending || e.requests.contains_key(&remote)
        };
        if let Err(why) = limited.and(if full { Err("too many pending requests") } else { Ok(()) }) {
            log!("enrolment request from {} refused: {why}", &remote[..8]);
            conn.close(close::RATE_LIMITED.into(), b"rate limited");
            return;
        }
        let r: Result<()> = async {
            let (mut send, mut recv) =
                tokio::time::timeout(Duration::from_secs(5), conn.accept_bi()).await??;
            let req: Enrol =
                tokio::time::timeout(Duration::from_secs(5), read_frame_max(&mut recv, MAX_UNADMITTED_FRAME))
                    .await??;
            // From here the request is bounded by the pending cap, not by the unadmitted one
            drop(permit);
            let Enrol::Request { device_name } = req else { bail!("expected a request") };
            let name = check_name(&device_name)?;
            if self.id.lock().unwrap().list.as_ref().is_some_and(|l| l.is_revoked(&remote)) {
                write_frame(&mut send, &Enrol::Denied { reason: "this key was revoked".into() }).await?;
                bail!("a revoked key asked to enrol");
            }
            let code = enrol_code(&me_pk, &remote_pk);
            let (tx, rx) = oneshot::channel();
            let at_ms = now_ms();
            let expires_ms = at_ms + self.cfg.enrol.ttl.as_millis() as u64;
            {
                let mut e = self.enrolments.lock().unwrap();
                // Two requests showing the same code could not be told apart by the code typed
                let clash = e.requests.values().any(|p| p.code == code);
                if !e.open()
                    || e.requests.len() >= self.cfg.enrol.max_pending
                    || e.requests.contains_key(&remote)
                    || clash
                {
                    drop(e);
                    conn.close(close::RATE_LIMITED.into(), b"rate limited");
                    bail!("the window closed or too many pending requests");
                }
                e.requests.insert(
                    remote.clone(),
                    Pending {
                        name: name.clone(),
                        code,
                        wrong_codes: 0,
                        addr,
                        at_ms,
                        expires_ms,
                        decide: Some(tx),
                    },
                );
            }
            self.emit(
                "enrol.request",
                json!({"device": remote, "name": name, "address": addr, "expiresMs": expires_ms}),
            );
            let decision = tokio::select! {
                d = rx => d.ok(),
                _ = tokio::time::sleep(self.cfg.enrol.ttl) => None,
                _ = conn.closed() => None,
            };
            self.enrolments.lock().unwrap().requests.remove(&remote);
            let outcome = match decision {
                Some(Decision::Approve { person, with_person_key, replaces, takes, reply }) => {
                    let how = Approval { with_person_key, replaces: replaces.as_deref(), takes };
                    match self.approve(&remote_pk, &name, addr, &person, how).await {
                        Ok(frame) => {
                            // Signed and in the list whether or not the hand-over below succeeds
                            let _ = reply.send(Ok(json!({"device": remote, "name": name})));
                            let handed = async {
                                write_frame(&mut send, &frame).await?;
                                send.finish()?;
                                Ok::<_, anyhow::Error>(())
                            }
                            .await;
                            match handed {
                                Ok(()) => {
                                    let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
                                    "approved"
                                }
                                Err(e) => {
                                    log!("the certificate for {} was not handed over: {e:#}", &remote[..8]);
                                    "approved-not-delivered"
                                }
                            }
                        }
                        Err(e) => {
                            let _ = write_frame(&mut send, &Enrol::Denied { reason: "not approved".into() })
                                .await;
                            let _ = reply.send(Err(e));
                            "failed"
                        }
                    }
                }
                Some(Decision::Deny) => {
                    write_frame(&mut send, &Enrol::Denied { reason: "denied".into() }).await?;
                    send.finish()?;
                    let _ = tokio::time::timeout(Duration::from_secs(2), conn.closed()).await;
                    "denied"
                }
                None if conn.close_reason().is_some() => "gone",
                None => "expired",
            };
            self.emit("enrol.resolved", json!({"device": remote, "name": name, "outcome": outcome}));
            Ok(())
        }
        .await;
        if let Err(e) = r {
            log!("enrolment of {} ended: {e:#}", &remote[..8]);
        }
    }

    /// Signs the new device's certificate and records it in the list.
    async fn approve(
        self: &Arc<Self>,
        device: &PublicKey,
        name: &str,
        addr: Option<SocketAddr>,
        person: &SecretKey,
        how: Approval<'_>,
    ) -> Result<Enrol, RpcError> {
        let Approval { with_person_key, replaces, takes } = how;
        let dev = pk_hex(device);
        let mark = self.mark();
        let (frame, new_entries) = {
            let mut id = self.id.lock().unwrap();
            let issuer = id
                .cert
                .clone()
                .ok_or_else(|| RpcError::app("not-enrolled", "this device is not enrolled"))?;
            let me = id.me();
            let list = id.list.as_mut().ok_or_else(|| RpcError::app("not-enrolled", "no device list"))?;
            if let Some(old) = replaces
                && (Some(old) == me.as_deref() || !list.view().devices.contains_key(old))
            {
                return Err(RpcError::app(
                    "no-such-device",
                    "the device to replace is not another device of this person",
                ));
            }
            let cert = DeviceCert::issue(person, device, name);
            let mut added = vec![
                list.append(person, Change::Enrol { cert: cert.clone(), holds_person_key: with_person_key })
                    .map_err(|e| RpcError::app("bad-state", e.to_string()))?,
            ];
            if let Some(old) = replaces
                && !list.is_revoked(old)
            {
                let reason = format!("replaced by {name}");
                added.push(
                    list.append(person, Change::Revoke { device: old.to_string(), reason })
                        .map_err(|e| RpcError::app("bad-state", e.to_string()))?,
                );
            }
            let entries = list.entries();
            let k = id.known.entry(dev.clone()).or_default();
            if let Some(a) = addr {
                k.absorb(&KnownAddrs { addrs: vec![a], relay: None, last_seen_ms: Some(now_ms()) });
            }
            self.persist(&id);
            let frame = Enrol::Approved {
                cert,
                issuer,
                entries,
                person_key: with_person_key.then(|| sk_hex(person)),
                takes,
            };
            (frame, added)
        };
        // The new entries leave this device (to the others, and to the new one in its frame) only
        // once they are stored, as in `append_confirmed`
        self.flushed(mark).await?;
        self.after_new_entries(new_entries, None);
        self.share_addrs();
        Ok(frame)
    }

    /// The new device's side: dial the device the QR code names, show the code, wait.
    async fn enrol_start(self: &Arc<Self>, p: EnrolStartParams) -> RpcResult {
        let name = check_name(&p.device_name).map_err(|e| RpcError::params(format!("deviceName: {e}")))?;
        let target = QrPayload::parse(&p.qr).map_err(|e| RpcError::params(format!("qr: {e}")))?;
        let target_pk = target.public_key().map_err(|e| RpcError::params(e.to_string()))?;
        let (device_sk, generated) = {
            let mut id = self.id.lock().unwrap();
            self.check_can_join(&id)?;
            match id.device_sk.clone() {
                Some(sk) => (sk, false),
                None => {
                    let sk = SecretKey::generate();
                    id.device_sk = Some(sk.clone());
                    id.stored_device = Some(pk_hex(&sk.public()));
                    self.persist(&id);
                    (sk, true)
                }
            }
        };
        if pk_hex(&device_sk.public()) == target.id {
            return Err(RpcError::params("the code is this device's own"));
        }
        self.start_endpoint(device_sk.clone()).await?;
        if generated {
            self.emit_keys();
        }
        let ep = self.endpoint.get().cloned().ok_or_else(|| RpcError::app("bad-state", "no endpoint"))?;
        let addr = endpoint_addr(
            &target_pk,
            &KnownAddrs { addrs: target.addrs.clone(), relay: target.relay.clone(), last_seen_ms: None },
        );
        let conn = tokio::time::timeout(Duration::from_secs(5), ep.connect(addr, ENROL_ALPN))
            .await
            .map_err(|_| RpcError::app("enrol-unreachable", "the device in the code did not answer"))?
            .map_err(|e| {
                RpcError::app("enrol-unreachable", format!("the device in the code did not answer: {e}"))
            })?;
        let code = enrol_code(&target_pk, &device_sk.public());
        let opened = async {
            let (mut send, recv) = conn.open_bi().await?;
            write_frame(&mut send, &Enrol::Request { device_name: name.clone() }).await?;
            Ok::<_, anyhow::Error>((send, recv))
        }
        .await;
        let target_id = target.id.clone();
        let (send, recv) = match opened {
            Ok(streams) => streams,
            // The other device refuses (no window open, too many requests) by closing the
            // connection, which can beat the request being written. That refusal is reported
            // like one that arrives a moment later, through `enrol.failed` after this answer, so
            // a caller sees one shape whatever the timing
            Err(e) => match conn.close_reason() {
                Some(r) => {
                    let reason = format!("the other device closed the request: {r}");
                    log!("enrolment failed: {reason}");
                    *self.enrolling.lock().unwrap() = Enrolling::Failed { reason: reason.clone() };
                    let d = self.clone();
                    tokio::spawn(async move { d.emit("enrol.failed", json!({"reason": reason})) });
                    return Ok(
                        json!({"code": code, "deviceId": pk_hex(&device_sk.public()), "target": target_id}),
                    );
                }
                None => return Err(RpcError::app("enrol-unreachable", e.to_string())),
            },
        };
        *self.enrolling.lock().unwrap() =
            Enrolling::Waiting { code: code.clone(), target: target.id.clone() };
        let d = self.clone();
        let ttl = self.cfg.enrol.ttl;
        tokio::spawn(async move {
            let result = d.clone().enrol_wait(conn.clone(), send, recv, target, ttl).await;
            match result {
                Ok(()) => conn.close(close::ENROLLED.into(), b"enrolled"),
                Err(e) => {
                    let reason = format!("{e:#}");
                    log!("enrolment failed: {reason}");
                    conn.close(close::REFUSED.into(), b"failed");
                    *d.enrolling.lock().unwrap() = Enrolling::Failed { reason: reason.clone() };
                    d.emit("enrol.failed", json!({"reason": reason}));
                }
            }
        });
        Ok(json!({"code": code, "deviceId": pk_hex(&device_sk.public()), "target": target_id}))
    }

    async fn enrol_wait(
        self: Arc<Self>,
        conn: Connection,
        _send: SendStream,
        mut recv: RecvStream,
        target: QrPayload,
        ttl: Duration,
    ) -> Result<()> {
        let reply: Enrol =
            match tokio::time::timeout(ttl + Duration::from_secs(5), read_frame(&mut recv)).await {
                Err(_) => bail!("nobody approved the request in time"),
                Ok(Err(e)) => match conn.close_reason() {
                    Some(r) => bail!("the other device closed the request: {r}"),
                    None => bail!("{e:#}"),
                },
                Ok(Ok(r)) => r,
            };
        let (cert, issuer, entries, person_key, takes) = match reply {
            Enrol::Approved { cert, issuer, entries, person_key, takes } => {
                (cert, issuer, entries, person_key, takes)
            }
            Enrol::Denied { reason } => bail!("denied: {reason}"),
            Enrol::Request { .. } => bail!("unexpected request"),
        };
        let me = self.me().ok_or_else(|| anyhow!("no device key"))?;
        cert.verify()?;
        issuer.verify()?;
        if cert.device != me || issuer.device != target.id || issuer.person != cert.person {
            bail!("the certificate handed back does not match this device and its issuer");
        }
        let list = DeviceList::from_entries(&cert.person, entries)?;
        let view = list.view();
        if !view.devices.contains_key(&me) || list.is_revoked(&me) || list.is_revoked(&issuer.device) {
            bail!("the device list handed back does not enrol this device");
        }
        let person_sk = match person_key {
            Some(k) => {
                let sk = sk_from_hex(&k)?;
                if pk_hex(&sk.public()) != cert.person {
                    bail!("the person key handed over is not the certificate's");
                }
                Some(sk)
            }
            None => None,
        };
        let mark = self.mark();
        let sealing = {
            let mut id = self.id.lock().unwrap();
            if id.cert.is_some() {
                bail!("this device was enrolled meanwhile");
            }
            // The person key handed over is sealed at once: this daemon never keeps it in the clear
            let sealing = match &person_sk {
                Some(psk) => Some(self.seal_person_key(&mut id, psk).map_err(|e| anyhow!("{}", e.message))?),
                None => None,
            };
            id.cert = Some(cert.clone());
            id.list = Some(list);
            id.known.entry(target.id.clone()).or_default().absorb(&KnownAddrs {
                addrs: target.addrs.clone(),
                relay: target.relay.clone(),
                last_seen_ms: Some(now_ms()),
            });
            self.persist(&id);
            sealing
        };
        // What the person chose on the approving device becomes this device's first switches,
        // before the core starts the profile here (decision 1.8 A)
        if let Some(t) = &takes {
            let mut prof = self.profile.lock().unwrap();
            prof.switches.take(t);
            self.save_profile(&prof);
        }
        Self::sealed_written(sealing).await.map_err(|e| anyhow!("{}", e.message))?;
        self.flushed(mark).await.map_err(|e| anyhow!("{}", e.message))?;
        *self.enrolling.lock().unwrap() = Enrolling::Idle;
        if person_sk.is_some() {
            self.emit_keys();
        }
        self.emit(
            "enrol.completed",
            json!({"person": cert.person, "personName": view.person_name, "device": me, "holdsPersonKey": person_sk.is_some()}),
        );
        self.emit("devices.changed", json!({}));
        // Dial the issuer now rather than on the next redial tick
        let hints =
            KnownAddrs { addrs: target.addrs.clone(), relay: target.relay.clone(), last_seen_ms: None };
        self.try_dial(issuer.device.clone(), hints, true);
        Ok(())
    }

    // ---- presence -------------------------------------------------------------------------

    fn presence_list(&self) -> Value {
        // Read apart from `peers`: the lock order is `peers` then `id`
        let (me, view, known, kinds) = {
            let id = self.id.lock().unwrap();
            let Some(list) = &id.list else { return json!({"devices": []}) };
            (id.me(), list.view(), id.known.clone(), id.kinds.clone())
        };
        // What is needed of each session, copied out so `peers` is let go before the forwarding
        // layer's lock and the connection's path state are read
        let online: HashMap<String, (u64, Option<f64>, Connection)> = {
            let peers = self.peers.lock().unwrap();
            peers.iter().map(|(dev, p)| (dev.clone(), (p.since_ms, p.rtt_ms, p.conn.clone()))).collect()
        };
        let seen = self.last_seen.lock().unwrap().clone();
        // The space each live session announced: a device on whose daemon announced none shows as
        // needing an update (plan §4.6). A leaf lock, read on its own
        let announced: HashMap<String, u8> = self
            .mine_peers
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, m)| m.on)
            .filter_map(|(d, m)| m.version.map(|v| (d.clone(), v)))
            .collect();
        let devices: Vec<Value> = view
            .devices
            .values()
            .filter(|d| d.revoked.is_none() && Some(&d.device) != me.as_ref())
            .map(|d| {
                let p = online.get(&d.device);
                let k = known.get(&d.device);
                // What the device's core reported with the heartbeat, while the device is on
                let st = p.map(|_| self.fwd.peer_status(&d.device)).unwrap_or_default();
                json!({
                    "apiVersion": st.api,
                    // What it said it is, now or the last time it was on
                    "kind": st.kind.or_else(|| kinds.get(&d.device).copied()),
                    "capacity": st.capacity.as_ref().map(|c| c.to_json()),
                    "device": d.device,
                    "name": d.name,
                    "online": p.is_some(),
                    "sinceMs": p.map(|(since, _, _)| *since),
                    "lastSeenMs": if p.is_some() { Some(now_ms()) } else { seen.get(&d.device).copied().or(k.and_then(|k| k.last_seen_ms)) },
                    "rttMs": p.and_then(|(_, rtt, _)| *rtt),
                    // How the device is reached now: through a relay is slow (plan §7.6d)
                    "via": p.map(|(_, _, conn)| if self.relayed(conn) { "relay" } else { "direct" }),
                    "addrs": k.map(|k| k.addrs.clone()).unwrap_or_default(),
                    "mine": p.and_then(|_| announced.get(&d.device).copied()),
                })
            })
            .collect();
        json!({"devices": devices})
    }

    /// `presence.setKind`: this device's kind, as its core detected it, for my other devices' marks.
    fn set_kind(&self, p: SetKindParams) -> Value {
        self.fwd.set_kind(p.kind);
        json!({})
    }

    /// A round trip to one of my devices; one that is not connected is answered at once.
    async fn ping(&self, p: PingParams) -> RpcResult {
        let n = self.ping_n.fetch_add(1, Ordering::Relaxed) + (1 << 40);
        let (tx, rx) = oneshot::channel();
        let conn = {
            let mut peers = self.peers.lock().unwrap();
            let peer = peers
                .get_mut(&p.device)
                .ok_or_else(|| RpcError::app("device-offline", "the device is not connected"))?;
            peer.inflight.insert(n, (Instant::now(), Some(tx)));
            peer.send(Out::Frame(Ctl::Ping { n }));
            peer.conn.clone()
        };
        // The connection's path state is read with `peers` let go, as in `presence_list`
        let window = self.offline_window(self.relayed(&conn));
        match tokio::time::timeout(window, rx).await {
            Ok(Ok(rtt)) => Ok(json!({"rttMs": rtt})),
            _ => Err(RpcError::app("device-offline", "the device did not answer")),
        }
    }

    // ---- transport ------------------------------------------------------------------------

    async fn start_endpoint(self: &Arc<Self>, sk: SecretKey) -> Result<(), RpcError> {
        let _guard = self.starting.lock().await;
        if self.endpoint.get().is_some() {
            return Ok(());
        }
        let ep = self.bind(sk).await.map_err(|e| RpcError::app("bind-failed", format!("{e:#}")))?;
        let port = ep.bound_sockets().first().map(|a| a.port());
        {
            let mut id = self.id.lock().unwrap();
            if id.port != port {
                id.port = port;
                self.persist(&id);
            }
        }
        log!("listening on {:?}", ep.bound_sockets());
        let _ = self.endpoint.set(ep.clone());
        tokio::spawn(self.clone().accept_loop(ep));
        tokio::spawn(self.clone().redial_loop());
        tokio::spawn(project::live::dial_loop(self.clone()));
        tokio::spawn(Sync::git_loop(self.clone()));
        tokio::spawn(self.clone().mine_retention_loop());
        Ok(())
    }

    async fn bind(&self, sk: SecretKey) -> Result<Endpoint> {
        let port = self.cfg.port.or(self.id.lock().unwrap().port).unwrap_or(0);
        match self.try_bind(sk.clone(), port).await {
            Ok(ep) => Ok(ep),
            // The port of last time is taken: any port beats no endpoint
            Err(e) if port != 0 && self.cfg.binds.is_empty() && self.cfg.port.is_none() => {
                log!("port {port} unavailable ({e:#}), binding another");
                self.try_bind(sk, 0).await
            }
            Err(e) => Err(e),
        }
    }

    /// Whether a connection's data goes through a relay now (or every path counts as one).
    pub(crate) fn relayed(&self, conn: &Connection) -> bool {
        self.cfg.assume_relayed || conn.paths().iter().find(|p| p.is_selected()).is_some_and(|p| p.is_relay())
    }

    /// How long a device may send nothing before it counts as offline: on a relay path its frames
    /// queue behind whatever else the relay carries for the pair, so the window is longer there.
    pub(crate) fn offline_window(&self, relayed: bool) -> Duration {
        if relayed { self.cfg.offline_after.max(RELAY_OFFLINE_AFTER) } else { self.cfg.offline_after }
    }

    /// Datagrams received from a device on every connection with it: the device connection, and
    /// forwarding in both directions. Any of them is a sign of life (plan §7.6d).
    fn received_from(&self, device: &str, conn: &Connection) -> u64 {
        conn.stats().udp_rx.datagrams.saturating_add(self.fwd.received_from(device))
    }

    async fn try_bind(&self, sk: SecretKey, port: u16) -> Result<Endpoint> {
        // Just above the longest offline window a path may get, so QUIC never closes a connection
        // the heartbeat still keeps: with relays on, that is a relay path's (plan §7.6d). On a
        // direct path the heartbeat still closes a silent session after `offline_after`.
        let longest = if self.cfg.relay != RelayChoice::Off || self.cfg.assume_relayed {
            self.offline_window(true)
        } else {
            self.cfg.offline_after
        };
        let transport = QuicTransportConfig::builder()
            .keep_alive_interval(self.cfg.heartbeat)
            .max_idle_timeout(Some((longest + Duration::from_millis(500)).try_into()?))
            .build();
        let relay = self.cfg.relay_mode()?;
        let mut b = Endpoint::builder(presets::Minimal)
            .secret_key(sk)
            .alpns(vec![
                DEVICE_ALPN.to_vec(),
                ENROL_ALPN.to_vec(),
                FORWARD_ALPN.to_vec(),
                PROJECT_ALPN.to_vec(),
            ])
            .transport_config(transport)
            .relay_mode(relay)
            .clear_ip_transports();
        if self.cfg.binds.is_empty() {
            // Every interface, as the owner chose (plan §12): direct connections on the LAN
            b = b.bind_addr(SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)))?;
            b = b.bind_addr_with_opts(
                SocketAddr::from((Ipv6Addr::UNSPECIFIED, port)),
                BindOpts::default().set_is_required(false),
            )?;
        } else {
            for a in &self.cfg.binds {
                b = b.bind_addr(*a)?;
            }
        }
        Ok(b.bind().await?)
    }

    async fn accept_loop(self: Arc<Self>, ep: Endpoint) {
        while let Some(incoming) = ep.accept().await {
            // Every connection holds a slot until it is admitted (or its request read): past the
            // cap the next ones are refused before the handshake costs anything
            let Ok(permit) = self.unadmitted.clone().try_acquire_owned() else {
                incoming.refuse();
                continue;
            };
            let d = self.clone();
            tokio::spawn(async move {
                let addr = match incoming.remote_addr() {
                    iroh::endpoint::IncomingAddr::Ip(a) => Some(a),
                    _ => None,
                };
                let conn = match tokio::time::timeout(Duration::from_secs(5), incoming).await {
                    Ok(Ok(c)) => c,
                    _ => return,
                };
                match conn.alpn() {
                    a if a == DEVICE_ALPN => d.accept_device(conn, permit).await,
                    a if a == ENROL_ALPN => d.accept_enrol(conn, addr, permit).await,
                    a if a == FORWARD_ALPN => forward::accept(d, conn, permit).await,
                    a if a == PROJECT_ALPN => project::live::accept(d, conn, permit).await,
                    _ => conn.close(close::REFUSED.into(), b"refused"),
                }
            });
        }
    }

    // ---- what forwarding needs ------------------------------------------------------------

    pub(crate) fn endpoint(&self) -> Option<Endpoint> {
        self.endpoint.get().cloned()
    }

    pub(crate) fn my_cert(&self) -> Option<DeviceCert> {
        let id = self.id.lock().unwrap();
        if id.revoked() { None } else { id.cert.clone() }
    }

    pub(crate) fn known(&self, device: &str) -> KnownAddrs {
        self.id.lock().unwrap().known.get(device).cloned().unwrap_or_default()
    }

    pub(crate) fn is_revoked(&self, device: &str) -> bool {
        let id = self.id.lock().unwrap();
        id.revoked() || id.list.as_ref().is_none_or(|l| l.is_revoked(device))
    }

    /// The name of one of my other devices a request may be forwarded to now; at once an error
    /// when it is not one, or is off.
    pub(crate) fn forward_target(&self, device: &str) -> Result<String, RpcError> {
        let name = {
            let id = self.id.lock().unwrap();
            let list = match (&id.cert, &id.list) {
                (Some(_), Some(l)) if !id.revoked() => l,
                _ => return Err(RpcError::app("not-enrolled", "this device is not enrolled")),
            };
            if id.me().as_deref() == Some(device) {
                return Err(RpcError::app("bad-params", "a request to this device is not forwarded"));
            }
            if list.is_revoked(device) {
                return Err(RpcError::app("device-revoked", "the device was revoked"));
            }
            list.view()
                .devices
                .get(device)
                .map(|d| d.name.clone())
                .ok_or_else(|| RpcError::app("no-such-device", "no such device"))?
        };
        if !self.peers.lock().unwrap().contains_key(device) {
            return Err(RpcError::app("device-offline", "the device is not connected"));
        }
        Ok(name)
    }

    /// Who a request from `device` comes from, as the target's core is told; none once revoked.
    pub(crate) fn forward_claim(&self, device: &str) -> Option<forward::Claim> {
        let id = self.id.lock().unwrap();
        let list = id.list.as_ref()?;
        if id.revoked() || list.is_revoked(device) {
            return None;
        }
        let name = list.view().devices.get(device)?.name.clone();
        Some(forward::Claim {
            person: list.person().to_string(),
            device: device.to_string(),
            device_name: name,
        })
    }

    fn capacity_report(&self, p: ReportParams) -> RpcResult {
        let c = p.into_capacity().map_err(RpcError::params)?;
        self.fwd.report_capacity(c);
        Ok(json!({}))
    }

    /// Admission: a certificate of my own person, for the key the handshake proved, not revoked.
    pub(crate) fn admit(&self, remote: &str, cert: &DeviceCert) -> Result<String> {
        let id = self.id.lock().unwrap();
        let mine = id.cert.as_ref().ok_or_else(|| anyhow!("this device is not enrolled"))?;
        if id.revoked() {
            bail!("this device was revoked");
        }
        if cert.device != remote {
            bail!("the certificate is for another key");
        }
        cert.verify()?;
        if cert.person != mine.person {
            bail!("the certificate is signed by another person");
        }
        if id.list.as_ref().is_some_and(|l| l.is_revoked(remote)) {
            bail!("the device was revoked");
        }
        let name = id
            .list
            .as_ref()
            .and_then(|l| l.view().devices.get(remote).map(|d| d.name.clone()))
            .unwrap_or(cert.device_name.clone());
        Ok(name)
    }

    async fn accept_device(self: Arc<Self>, conn: Connection, permit: OwnedSemaphorePermit) {
        let remote = pk_hex(&conn.remote_id());
        // The send half outlives a refusal until the close: dropping it first would finish the
        // stream, and the dialler could read that end before it sees the connection refused
        let mut held = None;
        let r = async {
            let (send, mut recv) = tokio::time::timeout(Duration::from_secs(5), conn.accept_bi()).await??;
            held = Some(send);
            let hello: Ctl =
                tokio::time::timeout(Duration::from_secs(5), read_frame_max(&mut recv, MAX_UNADMITTED_FRAME))
                    .await??;
            let Ctl::Hello { cert } = hello else { bail!("expected a hello") };
            let name = self.admit(&remote, &cert)?;
            Ok::<_, anyhow::Error>((recv, name))
        }
        .await;
        drop(permit);
        let (mut send, recv, name) = match (r, held.take()) {
            (Ok((recv, name)), Some(send)) => (send, recv, name),
            (r, held) => {
                let e = r.err().unwrap_or_else(|| anyhow!("no stream"));
                // Nothing was sent: a refused dialler gets a close and no application byte
                conn.close(close::REFUSED.into(), b"refused");
                drop(held);
                log!("refused {}: {e:#}", &remote[..8]);
                self.emit("presence.refused", json!({"device": remote, "reason": format!("{e:#}")}));
                return;
            }
        };
        let Some(mine) = self.id.lock().unwrap().cert.clone() else { return };
        if write_frame(&mut send, &Ctl::Hello { cert: mine }).await.is_err() {
            return;
        }
        self.session(conn, send, recv, remote.clone(), name, remote).await;
    }

    async fn dial(self: &Arc<Self>, device: &str, hints: KnownAddrs) -> Result<()> {
        let ep = self.endpoint.get().cloned().ok_or_else(|| anyhow!("no endpoint"))?;
        let pk = pk_from_hex(device)?;
        let me = self.me().ok_or_else(|| anyhow!("no device key"))?;
        let mine = self.id.lock().unwrap().cert.clone().ok_or_else(|| anyhow!("not enrolled"))?;
        let conn =
            tokio::time::timeout(Duration::from_secs(3), ep.connect(endpoint_addr(&pk, &hints), DEVICE_ALPN))
                .await
                .map_err(|_| anyhow!("connect timed out"))??;
        let (mut send, mut recv) = conn.open_bi().await?;
        write_frame(&mut send, &Ctl::Hello { cert: mine }).await?;
        let reply = tokio::time::timeout(
            Duration::from_secs(5),
            read_frame_max::<Ctl, _>(&mut recv, MAX_UNADMITTED_FRAME),
        )
        .await;
        let cert = match reply {
            Ok(Ok(Ctl::Hello { cert })) => cert,
            Ok(Ok(_)) => bail!("expected a hello"),
            Ok(Err(e)) => bail!("refused: {e:#} ({:?})", conn.close_reason()),
            Err(_) => bail!("no hello"),
        };
        let name = match self.admit(device, &cert) {
            Ok(n) => n,
            Err(e) => {
                conn.close(close::REFUSED.into(), b"refused");
                return Err(e);
            }
        };
        let d = self.clone();
        let device = device.to_string();
        tokio::spawn(async move { d.session(conn, send, recv, device, name, me).await });
        Ok(())
    }

    async fn redial_loop(self: Arc<Self>) {
        let mut tick = tokio::time::interval(Duration::from_millis(100));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let targets: Vec<(String, KnownAddrs)> = {
                let id = self.id.lock().unwrap();
                if id.cert.is_none() || id.revoked() {
                    continue;
                }
                let me = id.me();
                let Some(list) = &id.list else { continue };
                list.view()
                    .devices
                    .into_values()
                    .filter(|d| d.revoked.is_none() && Some(&d.device) != me.as_ref())
                    .filter_map(|d| {
                        let k = id.known.get(&d.device)?;
                        (!k.addrs.is_empty() || k.relay.is_some()).then(|| (d.device.clone(), k.clone()))
                    })
                    .collect()
            };
            for (dev, hints) in targets {
                self.try_dial(dev, hints, false);
            }
        }
    }

    /// Dials a device unless a session or a dial exists; `now` skips the backoff.
    fn try_dial(self: &Arc<Self>, dev: String, hints: KnownAddrs, now: bool) {
        if self.peers.lock().unwrap().contains_key(&dev) {
            return;
        }
        let prev = {
            let mut dialing = self.dialing.lock().unwrap();
            match dialing.get(&dev) {
                // A dial in flight
                Some(None) => return,
                Some(Some(b)) if b.next > Instant::now() && !now => return,
                _ => {}
            }
            let prev = dialing.get(&dev).copied().flatten();
            dialing.insert(dev.clone(), None);
            prev
        };
        let d = self.clone();
        tokio::spawn(async move {
            let r = d.dial(&dev, hints).await;
            let mut dialing = d.dialing.lock().unwrap();
            match r {
                Ok(()) => {
                    dialing.remove(&dev);
                }
                Err(e) => {
                    let delay = prev.map(|b| (b.delay * 2).min(d.cfg.redial_max)).unwrap_or(d.cfg.redial_min);
                    dialing.insert(dev.clone(), Some(Backoff { next: Instant::now() + delay, delay }));
                    drop(dialing);
                    let msg = format!("{e:#}");
                    if !msg.contains("timed out") {
                        log!("dial {} failed: {msg}", &dev[..8]);
                    }
                }
            }
        });
    }

    /// One connection per pair: the one dialled by the lower device id wins, and a newer one from
    /// the same dialler replaces the old (a restarted peer whose old connection is not dead yet).
    fn register(
        &self,
        device: &str,
        name: &str,
        conn: &Connection,
        dialler: &str,
        tx: mpsc::Sender<Out>,
    ) -> bool {
        let mut peers = self.peers.lock().unwrap();
        // Admission was checked before this connection's hello was answered; a revocation may have
        // arrived since. Checked again under `peers`, which `after_new_entries` takes after appending
        // the revocation, so a session is either refused here or closed there, never kept.
        let revoked = {
            let id = self.id.lock().unwrap();
            id.revoked() || id.list.as_ref().is_some_and(|l| l.is_revoked(device))
        };
        if revoked {
            drop(peers);
            conn.close(close::REVOKED.into(), b"revoked");
            log!("refused {}: revoked after its admission", &device[..8.min(device.len())]);
            return false;
        }
        // A device coming back on the connection that won a duplicate never went offline
        let mut was_online = self.rejoining.lock().unwrap().remove(device);
        if let Some(old) = peers.get(device)
            && old.conn.close_reason().is_none()
        {
            was_online = true;
            if dialler > old.dialler.as_str() {
                conn.close(close::DUPLICATE.into(), b"duplicate");
                return false;
            }
            old.conn.close(close::DUPLICATE.into(), b"duplicate");
        }
        peers.insert(
            device.to_string(),
            Peer {
                name: name.to_string(),
                conn: conn.clone(),
                dialler: dialler.to_string(),
                since_ms: now_ms(),
                tx,
                inflight: HashMap::new(),
                rtt_ms: None,
            },
        );
        drop(peers);
        // A new session starts the space over: it is sent once this one announces it
        self.mine_peers.lock().unwrap().remove(device);
        if !was_online {
            self.emit("presence.online", json!({"device": device, "name": name}));
        }
        true
    }

    /// The control stream: device-list sync, address hints, and the heartbeat presence rests on.
    async fn session(
        self: Arc<Self>,
        conn: Connection,
        mut send: SendStream,
        mut recv: RecvStream,
        device: String,
        name: String,
        dialler: String,
    ) {
        let (tx, mut rx) = mpsc::channel::<Out>(PEER_QUEUE);
        if !self.register(&device, &name, &conn, &dialler, tx.clone()) {
            return;
        }
        let entries = self.id.lock().unwrap().list.as_ref().map(|l| l.entries()).unwrap_or_default();
        let _ = tx.try_send(Out::Frame(Ctl::Entries { entries }));
        let _ = tx.try_send(Out::Frame(self.addrs_frame()));
        let _ = tx.try_send(Out::Frame(self.profile_summary_frame()));
        // This device's status (capacity, API range) rides the heartbeat: sent now, then on each
        // tick after it changed
        let mut status_sent = self.fwd.seq();
        let _ = tx.try_send(Out::Frame(self.status_frame()));
        let wconn = conn.clone();
        let files = self.store.writer().clone();
        let writer = tokio::spawn(async move {
            while let Some(out) = rx.recv().await {
                match out {
                    Out::Frame(f) => {
                        // Signed data held in memory only, its file's last write having failed,
                        // stays here: sent, then lost in a crash, its seq would be signed again.
                        // Not waited for, so no heartbeat queues behind a slow disk; what is merely
                        // queued was flushed by the call that made it
                        if matches!(f, Ctl::ProfileOps { .. } | Ctl::Entries { .. }) && files.is_broken() {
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
        // Bounded too: a peer that sends faster than frames are handled waits on QUIC's flow control
        let (ftx, mut frx) = mpsc::channel::<Result<Ctl, String>>(PEER_QUEUE);
        let reader = tokio::spawn(async move {
            loop {
                let f = read_frame::<Ctl, _>(&mut recv).await.map_err(|e| format!("{e:#}"));
                let end = f.is_err();
                if ftx.send(f).await.is_err() || end {
                    break;
                }
            }
        });
        let mut tick = tokio::time::interval(self.cfg.heartbeat);
        let mut live = Liveness::new(Instant::now(), self.received_from(&device, &conn));
        let reason = loop {
            tokio::select! {
                _ = tick.tick() => {
                    let now = Instant::now();
                    live.received(self.received_from(&device, &conn), now);
                    if let Some(gap) = live.lost(now, self.offline_window(self.relayed(&conn))) {
                        conn.close(close::HEARTBEAT_LOST.into(), b"heartbeat lost");
                        break format!("heartbeat lost: nothing for {} ms", gap.as_millis());
                    }
                    let n = self.ping_n.fetch_add(1, Ordering::Relaxed);
                    let mut peers = self.peers.lock().unwrap();
                    let Some(p) = peers.get_mut(&device).filter(|p| p.conn.stable_id() == conn.stable_id()) else {
                        break "replaced".to_string();
                    };
                    p.inflight.retain(|_, (t, _)| t.elapsed() < Duration::from_secs(10));
                    p.inflight.insert(n, (Instant::now(), None));
                    p.send(Out::Frame(Ctl::Ping { n }));
                    let seq = self.fwd.seq();
                    if seq != status_sent {
                        status_sent = seq;
                        p.send(Out::Frame(self.status_frame()));
                    }
                }
                f = frx.recv() => match f {
                    Some(Ok(f)) => {
                        live.frame(Instant::now());
                        self.on_frame(&device, &conn, f);
                    }
                    Some(Err(e)) => break match conn.close_reason() {
                        Some(r) => format!("closed: {r}"),
                        None => e,
                    },
                    None => break "reader gone".to_string(),
                }
            }
        };
        reader.abort();
        let removed = {
            let mut peers = self.peers.lock().unwrap();
            if peers.get(&device).is_some_and(|p| p.conn.stable_id() == conn.stable_id()) {
                peers.remove(&device)
            } else {
                None
            }
        };
        if let Some(p) = removed {
            self.mine_peers.lock().unwrap().remove(&device);
            if closed_as_duplicate(&conn) {
                // The device dialled this one too, and the other side kept that connection: it is
                // on its way. Its forwarding connections and the requests on them stay; the device
                // counts as offline only if no session comes back within the grace
                self.rejoining.lock().unwrap().insert(device.clone());
                let d = self.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(REJOIN_GRACE).await;
                    let back = d.peers.lock().unwrap().contains_key(&device);
                    if !back && d.rejoining.lock().unwrap().remove(&device) {
                        d.went_offline(&device, &p.name, &reason);
                        let id = d.id.lock().unwrap();
                        d.persist(&id);
                    }
                });
            } else {
                self.rejoining.lock().unwrap().remove(&device);
                self.went_offline(&device, &p.name, &reason);
                let id = self.id.lock().unwrap();
                self.persist(&id);
            }
        }
        // Let a queued close flush; the writer ends once every sender is gone
        drop(tx);
        let _ = tokio::time::timeout(Duration::from_millis(300), writer).await;
    }

    fn on_frame(self: &Arc<Self>, device: &str, conn: &Connection, f: Ctl) {
        match f {
            Ctl::Ping { n } => {
                if let Some(p) = self.peers.lock().unwrap().get(device) {
                    p.send(Out::Frame(Ctl::Pong { n }));
                }
            }
            Ctl::Pong { n } => {
                let mut peers = self.peers.lock().unwrap();
                if let Some(p) = peers.get_mut(device).filter(|p| p.conn.stable_id() == conn.stable_id())
                    && let Some((t, waiter)) = p.inflight.remove(&n)
                {
                    let rtt = t.elapsed().as_secs_f64() * 1000.0;
                    p.rtt_ms = Some(rtt);
                    if let Some(w) = waiter {
                        let _ = w.send(rtt);
                    }
                }
            }
            Ctl::Entries { entries } => {
                let added = {
                    let mut id = self.id.lock().unwrap();
                    let Some(list) = id.list.as_mut() else { return };
                    let report = list.merge(entries);
                    for r in &report.refused {
                        log!("entry from {} refused: {r}", &device[..8]);
                    }
                    let added: Vec<Entry> = if report.added.is_empty() {
                        Vec::new()
                    } else {
                        let new: HashSet<&String> = report.added.iter().collect();
                        list.entries().into_iter().filter(|e| new.contains(&e.hash())).collect()
                    };
                    if !added.is_empty() {
                        self.persist(&id);
                    }
                    added
                };
                self.after_new_entries(added, Some(device));
            }
            Ctl::Addrs { mine, book } => {
                let mut id = self.id.lock().unwrap();
                let me = id.me();
                let known_devices: Vec<String> =
                    id.list.as_ref().map(|l| l.view().devices.into_keys().collect()).unwrap_or_default();
                id.known.entry(device.to_string()).or_default().absorb(&mine);
                for (Id(dev), k) in book {
                    if Some(&dev) != me.as_ref() && dev != device && known_devices.contains(&dev) {
                        // Another device's hints are older than what that device says itself
                        let hint = KnownAddrs { last_seen_ms: None, ..k };
                        id.known.entry(dev).or_default().absorb(&hint);
                    }
                }
                self.persist(&id);
            }
            Ctl::ProfileSummary { authors, has_key } => self.on_profile_summary(device, authors, has_key),
            Ctl::ProfileOps { ops } => self.on_profile_ops(device, ops),
            Ctl::ProfileKey { key } => self.on_profile_key(device, key),
            Ctl::Status { api, capacity, kind, mine } => {
                self.fwd.set_peer_status(device, forward::PeerStatus { api, capacity, kind });
                if let Some(v) = mine.filter(|v| *v >= MINE_VERSION) {
                    self.mine_announced(device, v);
                }
                if let Some(k) = kind {
                    let mut id = self.id.lock().unwrap();
                    if id.kinds.get(device) != Some(&k) {
                        id.kinds.insert(device.to_string(), k);
                        self.persist(&id);
                    }
                }
            }
            Ctl::MineSummary { scopes, last } => {
                if self.mine_frame(device) {
                    self.on_mine_summary(device, scopes, last);
                }
            }
            Ctl::MineWant { scope, device: author, after } => {
                if self.mine_frame(device) {
                    self.on_mine_want(device, scope.0, author.0, after);
                }
            }
            Ctl::MineOps { scope, device: author, ops, more } => {
                if self.mine_frame(device) {
                    self.on_mine_ops(device, scope.0, author.0, ops, more);
                }
            }
            Ctl::MineSignal { scope, payload } => {
                if self.mine_frame(device) {
                    self.on_mine_signal(device, scope.0, payload);
                }
            }
            Ctl::Hello { .. } => {}
        }
    }

    fn addrs_frame(&self) -> Ctl {
        let mine = self.my_addrs();
        let book = self.id.lock().unwrap().known.iter().map(|(d, k)| (Id(d.clone()), k.clone())).collect();
        Ctl::Addrs { mine, book }
    }

    fn share_addrs(&self) {
        let frame_for = || self.addrs_frame();
        let peers = self.peers.lock().unwrap();
        for p in peers.values() {
            p.send(Out::Frame(frame_for()));
        }
    }

    // ---- shared projects --------------------------------------------------------------------

    /// What the project methods need of the identity, taken apart from the projects' lock.
    pub(crate) fn project_me(&self) -> Result<project::Me, RpcError> {
        let id = self.id.lock().unwrap();
        let sk = id
            .device_sk
            .clone()
            .ok_or_else(|| RpcError::app("locked", "load this device's key first (identity.load)"))?;
        let (cert, list) = match (&id.cert, &id.list) {
            (Some(cert), Some(list)) if !id.revoked() => (cert.clone(), list),
            _ => return Err(RpcError::app("not-enrolled", "this device is not enrolled")),
        };
        let device = pk_hex(&sk.public());
        let view = list.view();
        // An invite names this person's devices, this one first, where they were last reachable
        let mine = self.my_addrs();
        let mut peers =
            vec![TicketPeer { device: H::new(device.clone()), addrs: mine.addrs, relay: mine.relay }];
        for d in view.devices.values().filter(|d| d.revoked.is_none() && d.device != device) {
            let k = id.known.get(&d.device).cloned().unwrap_or_default();
            peers.push(TicketPeer { device: H::new(d.device.clone()), addrs: k.addrs, relay: k.relay });
        }
        Ok(project::Me {
            device_sk: sk,
            device,
            cert,
            person: list.person().to_string(),
            person_name: view.person_name.clone(),
            holds_person_key: id.holds_person_key(),
            person_sk: None,
            peers,
        })
    }

    async fn project_call(self: &Arc<Self>, method: &str, p: Value, caller: &Caller) -> RpcResult {
        let mark = self.mark();
        let me = self.project_me();
        let first = self.projects.lock().unwrap().call(
            method,
            p.clone(),
            me.as_ref().map_err(Clone::clone),
            now_ms(),
        );
        let (answer, changed) = match first {
            // Checked, and owed the owner's person key: it waits for the person's confirmation, then
            // runs again with the key, checked again against what changed meanwhile
            Err(e) if e.reason == Some(project::NEEDS_PERSON_KEY) => {
                let me = me?;
                let (kind, summary, data) = self.project_signature(method, &p);
                let c = self.confirmation(caller, kind, summary, data, None).await?;
                let me = project::Me { person_sk: Some((*c.key).clone()), ..me };
                let r = self.projects.lock().unwrap().call(method, p, Ok(&me), now_ms());
                drop(me);
                c.finish(&r.as_ref().map(|(a, _)| a.clone()).map_err(Clone::clone));
                r?
            }
            other => other?,
        };
        if let Some(c) = changed {
            // This device's own ops are stored before any peer sees them: one lost in a crash after
            // it left would be signed again with the same seq, a fork its peers refuse. Ops the disk
            // refused are not announced: the call fails and the log takes nothing after them
            self.flushed(mark).await?;
            self.project_changed(&c);
            self.sync.local_change(self, &c);
        }
        Ok(answer)
    }

    /// `project.syncStatus`: live peers and the git refs' last round.
    fn project_sync_status(&self, p: project::ProjectParams) -> RpcResult {
        let id = p.project.trim().to_ascii_lowercase();
        let remote = self
            .with_projects(|ps| ps.get(&id).map(|p| p.meta.remote.clone()))
            .ok_or_else(|| RpcError::app("no-such-project", "no such project"))?;
        Ok(self.sync.status_json(self, &id, remote))
    }

    /// `project.signal`: an ephemeral message of the core's (phase 4's claims: a claim, its renewals,
    /// a refusal) to the live sessions of the project's current members, or of one of them. Never
    /// logged, never relayed: a lost one is what the claims' TTL is for. Only a member who writes
    /// sends one.
    fn project_signal(&self, p: SignalParams) -> RpcResult {
        let me = self.project_me()?;
        let id = p.project.trim().to_ascii_lowercase();
        if p.payload.len() > project::live::MAX_SIGNAL {
            return Err(RpcError::params(format!("payload: at most {} bytes", project::live::MAX_SIGNAL)));
        }
        let to = p.to.map(|t| t.trim().to_ascii_lowercase());
        if let Some(t) = &to
            && (t.len() != 64 || !t.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err(RpcError::params("to: a person id"));
        }
        let role = self
            .with_projects(|ps| ps.get(&id).map(|p| p.chain().role_now(&me.person)))
            .ok_or_else(|| RpcError::app("no-such-project", "no such project"))?;
        match role {
            None => return Err(RpcError::app("not-a-member", "this person is not a member of the project")),
            Some(r) if !r.writes() => return Err(RpcError::app("forbidden", "a viewer sends nothing")),
            Some(_) => {}
        }
        let devices = self.sync.live.signal(self, &id, &p.payload, to.as_deref());
        Ok(json!({"devices": devices}))
    }

    /// A signal from a live peer whose person is a member of the project now: handed to the core
    /// with who sent it, as the session's handshake and certificate established it.
    pub(crate) fn project_signal_in(
        &self,
        project: &str,
        person: &str,
        device: &str,
        device_name: &str,
        payload: String,
    ) {
        let person_name = self.with_projects(|ps| {
            let p = ps.get(project)?;
            p.chain()
                .members_json()
                .into_iter()
                .find(|m| m["person"] == json!(person))
                .and_then(|m| m["name"].as_str().map(str::to_string))
        });
        self.emit(
            "project.signal",
            json!({
                "project": project,
                "person": person,
                "personName": person_name.unwrap_or_default(),
                "device": device,
                "deviceName": device_name,
                "payload": payload,
            }),
        );
    }

    /// A live session with a member's device opened or closed: the core renews its claims and sends
    /// what waits for that person when one opens.
    pub(crate) fn project_peer(&self, device: &str, person: &str, name: &str, up: bool) {
        self.emit("project.peer", json!({"device": device, "person": person, "name": name, "up": up}));
    }

    /// `project.leave`: after any refs round of the project, so none writes into what is removed;
    /// then the sync layer forgets it and every live session is checked again, so a peer this
    /// device shared nothing else with is closed.
    async fn project_leave(&self, p: project::ProjectParams) -> RpcResult {
        let me = self.project_me()?;
        let id = p.project.trim().to_ascii_lowercase();
        let lock = self.sync.round_lock(&id);
        let _round = lock.lock().await;
        let (answer, removed) = self.projects.lock().unwrap().leave(&me, &id)?;
        // Forgotten once the files are gone: a live session or a recheck that read the project's
        // sync state back from disk before would bring it back, and a rejoin start from it
        let removed = removed.done().await;
        self.sync.forget(&id);
        self.sync.live.recheck(self);
        removed.map_err(|e| {
            RpcError::app("bad-state", format!("the project's files were not removed: {e:#}"))
        })?;
        Ok(answer)
    }

    /// The shared projects, under their lock (a leaf: take no other lock inside).
    pub(crate) fn with_projects<R>(&self, f: impl FnOnce(&mut Projects) -> R) -> R {
        f(&mut self.projects.lock().unwrap())
    }

    pub(crate) fn device_id(&self) -> Option<String> {
        self.me()
    }

    /// This device's person, once enrolled.
    pub(crate) fn my_person(&self) -> Option<String> {
        let id = self.id.lock().unwrap();
        if id.cert.is_none() || id.revoked() {
            return None;
        }
        id.list.as_ref().map(|l| l.person().to_string())
    }

    /// This person's devices that are not revoked, and the revoked ones.
    pub(crate) fn my_device_sets(&self) -> (Vec<String>, HashSet<String>) {
        let id = self.id.lock().unwrap();
        let Some(list) = &id.list else { return (Vec::new(), HashSet::new()) };
        let view = list.view();
        let live = view.devices.values().filter(|d| d.revoked.is_none()).map(|d| d.device.clone()).collect();
        (live, view.revoked.iter().cloned().collect())
    }

    /// `project.changed`: a project's projection or membership changed here (a local write, ops or
    /// entries from elsewhere).
    pub(crate) fn project_changed(&self, c: &project::Changed) {
        self.emit("project.changed", c.json());
    }

    /// Ops and membership entries of a project from a peer, a git ref or anywhere else: checked,
    /// stored and projected, and the change announced. `None` when the project is not held here.
    pub fn project_ingest(
        &self,
        project: &str,
        entries: Vec<project::members::Entry>,
        ops: Vec<project::op::Op>,
    ) -> Option<project::Ingest> {
        self.project_ingest_from(project, vec![entries], ops)
    }

    /// [`Self::project_ingest`] with the entries of several senders (a refs round's refs), each
    /// merged apart from the others, before every op.
    pub fn project_ingest_from(
        &self,
        project: &str,
        senders: Vec<Vec<project::members::Entry>>,
        ops: Vec<project::op::Op>,
    ) -> Option<project::Ingest> {
        let mut rep = {
            let mut all = self.projects.lock().unwrap();
            let p = all.get_mut(project)?;
            let mut rep = project::Ingest::default();
            for entries in senders {
                let r = p.merge_entries(entries);
                rep.entries.extend(r.entries);
                rep.added.extend(r.added);
                rep.refused.extend(r.refused);
                rep.items.extend(r.items);
                rep.rebuilt |= r.rebuilt;
                rep.fallback |= r.fallback;
            }
            rep
        };
        // The ops in the slices `Project::ingest` takes them in anyway, the lock let go between
        // two: a large log taken in under one lock held every `project.*` call, and the runtime
        // workers they wait on, for seconds, until the daemon stopped answering (CLAUDIO-3)
        let mut ops = ops.into_iter().peekable();
        while ops.peek().is_some() {
            let slice: Vec<project::op::Op> = ops.by_ref().take(project::MAX_PENDING / 2).collect();
            let mut all = self.projects.lock().unwrap();
            let p = all.get_mut(project)?;
            let more = p.ingest(slice);
            rep.added.extend(more.added);
            rep.refused.extend(more.refused);
            rep.items.extend(more.items);
            rep.fallback |= more.fallback;
        }
        let changed = project::Changed::of(self.projects.lock().unwrap().get(project)?, &rep);
        if let Some(c) = changed {
            self.project_changed(&c);
        }
        Some(rep)
    }

    // ---- replicated device revocations ----------------------------------------------------

    /// Whether this daemon replicates revocations (it announces it in every project hello).
    pub(crate) fn revocations_on(&self) -> bool {
        self.cfg.revocations
    }

    /// This device's record of its person's revocations, into every shared project where the person
    /// is a member and the record held there does not carry the whole list yet: stored, sent live to
    /// the members' daemons that read it, and pushed to the refs by the next round. Cheap when there
    /// is nothing new, so the dial loop calls it every tick (a project joined later, a start).
    pub(crate) fn publish_revocations(&self) {
        if !self.cfg.revocations {
            return;
        }
        let list = {
            let id = self.id.lock().unwrap();
            match &id.list {
                Some(l) if !l.view().revoked.is_empty() => l.clone(),
                _ => return,
            }
        };
        let Ok(me) = self.project_me() else { return };
        let published: Vec<(String, project::revocation::Taken, Option<project::Changed>)> = self
            .with_projects(|ps| {
                let mut out = Vec::new();
                for id in ps.ids() {
                    let Some(p) = ps.get_mut(&id) else { continue };
                    let Some(rec) = p.my_revocation(&me, &list) else { continue };
                    let t = p.take_revocations(vec![rec]);
                    let changed = t.changed.then(|| project::Changed {
                        project: id.clone(),
                        hash: p.hash(),
                        items: Vec::new(),
                        rebuilt: true,
                        ops: Vec::new(),
                        entries: Vec::new(),
                    });
                    out.push((id, t, changed));
                }
                out
            });
        for (project, t, changed) in published {
            self.after_revocations(&project, t, changed, None);
        }
    }

    /// Revocation records of a project from a live peer or a ref: checked, stored and enforced.
    /// Answers how many were new here, how many were refused and how many of those did not check
    /// out; `None` for a project not held.
    pub(crate) fn project_revocations_in(
        &self,
        project: &str,
        records: Vec<project::revocation::Record>,
        from: Option<&str>,
    ) -> Option<(usize, usize, usize)> {
        let (t, changed) = self.with_projects(|ps| {
            let p = ps.get_mut(project)?;
            let t = p.take_revocations(records);
            let changed = t.changed.then(|| project::Changed {
                project: project.to_string(),
                hash: p.hash(),
                items: Vec::new(),
                rebuilt: true,
                ops: Vec::new(),
                entries: Vec::new(),
            });
            Some((t, changed))
        })?;
        let counts = (t.added.len(), t.refused.len(), t.forged);
        self.after_revocations(project, t, changed, from);
        Some(counts)
    }

    /// New records held: passed on live, the sessions of revoked devices closed, the board announced
    /// when a cut changed it, and the refs written again soon.
    fn after_revocations(
        &self,
        project: &str,
        t: project::revocation::Taken,
        changed: Option<project::Changed>,
        from: Option<&str>,
    ) {
        for r in &t.refused {
            eprintln!("claudio-mesh: project {}: refused a revocation: {r}", &project[..8]);
        }
        if t.added.is_empty() {
            return;
        }
        self.sync.live.send_revocations(self, project, &t.added, from);
        self.sync.live.recheck(self);
        self.sync.mark_dirty(project);
        if let Some(c) = changed {
            self.project_changed(&c);
        }
    }

    // ---- the "My devices" space -----------------------------------------------------------

    /// What the space's methods need of the identity, taken apart from the space's thread.
    fn mine_ctx(&self) -> Result<MineCtx, RpcError> {
        if !self.cfg.mine {
            return Err(RpcError::app("no-space", "this daemon has no My devices space"));
        }
        let id = self.id.lock().unwrap();
        let sk = id.device_sk.clone().ok_or_else(|| RpcError::app("not-enrolled", "no device key loaded"))?;
        let list =
            id.list.as_ref().ok_or_else(|| RpcError::app("not-enrolled", "this device is not enrolled"))?;
        if id.revoked() {
            return Err(RpcError::app("revoked", "this device was revoked"));
        }
        let view = list.view();
        Ok(MineCtx {
            key: id.profile_key.as_ref().map(mine::space_key),
            me: pk_hex(&sk.public()),
            sk,
            revoked: view.revoked.iter().cloned().collect(),
        })
    }

    /// The person's devices (revoked ones included: their ops are kept), the revoked ones, and the
    /// space key when the profile key is here.
    fn mine_view(&self) -> (HashSet<String>, HashSet<String>, Option<SpaceKey>) {
        let id = self.id.lock().unwrap();
        let key = id.profile_key.as_ref().map(mine::space_key);
        match &id.list {
            Some(l) => {
                let v = l.view();
                (v.devices.keys().cloned().collect(), v.revoked.iter().cloned().collect(), key)
            }
            None => (HashSet::new(), HashSet::new(), key),
        }
    }

    /// Whether this device holds its writes to the space (the owner's ruling of 2026-12-26 on the
    /// review's M1): a device restored from a backup, or a data directory copied to a second
    /// machine, would otherwise sign seqs its own chain already used. Every start holds them until
    /// this run has caught up with another device of the person, unless there was none to catch up
    /// with when it started, or none is left.
    fn mine_held(&self) -> bool {
        if self.mine_started_alone || self.mine_caught_up.load(Ordering::Relaxed) {
            return false;
        }
        let id = self.id.lock().unwrap();
        let me = id.me();
        id.list.as_ref().is_some_and(|l| {
            l.view().devices.values().any(|d| d.revoked.is_none() && Some(&d.device) != me.as_ref())
        })
    }

    /// After a peer's summary or one of its pages: once its summary's last frame came and every
    /// want it gave for this device's own chain is done, this run has caught up and writes go.
    fn mine_check_caught_up(&self, device: &str) {
        if self.mine_caught_up.load(Ordering::Relaxed) {
            return;
        }
        let Some(me) = self.me() else { return };
        let done = self.mine_peers.lock().unwrap().get(device).is_some_and(|m| {
            m.on && m.summary_last && m.summary_pending == 0 && !m.wants.keys().any(|(_, a)| *a == me)
        });
        if done && !self.mine_caught_up.swap(true, Ordering::Relaxed) {
            log!("the space caught up with {}: this device's writes go", &device[..8.min(device.len())]);
            self.emit("mine.held", json!({"held": false, "from": device}));
        }
    }

    /// The status this device sends its other devices, with the space announced.
    fn status_frame(&self) -> Ctl {
        let mut f = self.fwd.status_frame();
        if let Ctl::Status { mine, .. } = &mut f {
            *mine = self.cfg.mine.then_some(MINE_VERSION);
        }
        f
    }

    /// Counts a `Mine*` frame; whether this daemon takes it (it has the space).
    fn mine_frame(&self, device: &str) -> bool {
        let n = self.mine_frames.fetch_add(1, Ordering::Relaxed);
        if !self.cfg.mine && n == 0 {
            log!("a space frame from {} ignored: this daemon has no space", &device[..8.min(device.len())]);
        }
        self.cfg.mine
    }

    async fn mine_append(self: &Arc<Self>, p: MineAppendParams) -> RpcResult {
        let ctx = self.mine_ctx()?;
        let key = ctx.key()?;
        if self.mine_held() {
            return Err(RpcError::app(
                "held",
                "this device holds its writes to the space until it has caught up with another of your devices",
            ));
        }
        let scope = ctx.scope(&p.scope, &p.share_key)?;
        let (sk, sc) = (ctx.sk.clone(), scope.clone());
        let payload = p.payload.clone();
        let op = self
            .mine
            .run(move |s| s.append(&key, &sk, &sc, p.chat, &p.payload, now_ms()))
            .await
            .map_err(bad_state)?
            .map_err(|(reason, msg)| match reason {
                "bad-params" => RpcError::params(msg),
                r => RpcError::app(r, msg),
            })?;
        // The op as `mine.read` hands it: the core keeps it at once, with no read of its own
        let out = mine::op_json(&op, payload);
        // On disk (synced) before it leaves the device: a crash after it left would sign its seq again
        self.mine_send(&scope, &ctx.me, vec![op], None);
        self.emit("mine.changed", json!({"scope": scope, "devices": [ctx.me], "from": ctx.me}));
        Ok(out)
    }

    async fn mine_read(&self, p: MineReadParams) -> RpcResult {
        let ctx = self.mine_ctx()?;
        let key = ctx.key()?;
        let scope = ctx.scope(&p.scope, &p.share_key)?;
        let revoked = ctx.revoked;
        let limit = p.limit.unwrap_or(500);
        let sc = scope.clone();
        let mut v = self
            .mine
            .run(move |s| s.read(&key, &sc, &p.after, limit, &|d| revoked.contains(d)))
            .await
            .map_err(bad_state)?
            .map_err(bad_state)?;
        v["scope"] = json!(scope);
        Ok(v)
    }

    fn mine_signal(&self, p: MineSignalParams) -> RpcResult {
        let ctx = self.mine_ctx()?;
        let scope = ctx.scope(&p.scope, &p.share_key)?;
        if p.payload.len() > MAX_SIGNAL {
            return Err(RpcError::app("too-large", format!("a signal carries at most {MAX_SIGNAL} bytes")));
        }
        let to: Vec<String> = self
            .mine_peers
            .lock()
            .unwrap()
            .iter()
            .filter(|(d, m)| m.on && p.to.as_ref().is_none_or(|t| t == *d))
            .map(|(d, _)| d.clone())
            .collect();
        let peers = self.peers.lock().unwrap();
        let mut sent = Vec::new();
        for d in to {
            if let Some(peer) = peers.get(&d) {
                peer.send(Out::Frame(Ctl::MineSignal {
                    scope: Id(scope.clone()),
                    payload: p.payload.clone(),
                }));
                sent.push(d);
            }
        }
        Ok(json!({"scope": scope, "devices": sent}))
    }

    async fn mine_status(&self, p: MineStatusParams) -> RpcResult {
        let frames = self.mine_frames.load(Ordering::Relaxed);
        if !self.cfg.mine {
            // The same shape as a daemon with the space, so a status read never fails (plan §4.6)
            return Ok(json!({
                "enabled": false,
                "held": false,
                "version": null,
                "holdsKey": false,
                "scopes": [],
                "retention": mine::Retention::default(),
                "peers": [],
                "framesReceived": frames,
            }));
        }
        let (devices, me, key) = {
            let id = self.id.lock().unwrap();
            let devices: Vec<(String, String)> = id
                .list
                .as_ref()
                .map(|l| {
                    l.view()
                        .devices
                        .into_values()
                        .filter(|d| d.revoked.is_none())
                        .map(|d| (d.device, d.name))
                        .collect()
                })
                .unwrap_or_default();
            (devices, id.me(), id.profile_key.as_ref().map(mine::space_key))
        };
        let online: HashSet<String> = self.peers.lock().unwrap().keys().cloned().collect();
        let (announced, wants) = {
            let mp = self.mine_peers.lock().unwrap();
            let announced: HashSet<String> =
                mp.iter().filter(|(_, m)| m.on).map(|(d, _)| d.clone()).collect();
            let wants: Vec<(String, String, String, u64)> = mp
                .iter()
                .flat_map(|(peer, m)| {
                    m.wants.iter().map(move |((sc, au), w)| (peer.clone(), sc.clone(), au.clone(), w.target))
                })
                .collect();
            (announced, wants)
        };
        // The scope a call names, when it names one: its id, or the share key hashed under the space key
        let named = match (&p.scope, &p.share_key) {
            (None, None) => None,
            (Some(s), None) if mine::is_id(s) => Some(s.clone()),
            (Some(_), None) => return Err(RpcError::params("a scope is 64 lower-case hex digits")),
            (None, Some(k)) if !k.is_empty() && k.len() <= 2048 => {
                let k = key.as_ref().map(|key| mine::scope_id(key, k)).ok_or_else(|| {
                    RpcError::app(
                        "no-profile-key",
                        "this device has not received the person's profile key yet",
                    )
                })?;
                Some(k)
            }
            _ => return Err(RpcError::params("give a scope or a shareKey, not both")),
        };
        let only = named.clone();
        let mut v = self
            .mine
            .run(move |s| {
                let mut v = s.status();
                // Each catch-up under the scope it fills: who it pulls from, whose ops, how far
                if let Some(scopes) = v["scopes"].as_array_mut() {
                    scopes.retain(|sc| only.as_ref().is_none_or(|o| sc["scope"] == json!(o)));
                    for sc in scopes.iter_mut() {
                        let id = sc["scope"].as_str().unwrap_or_default().to_string();
                        let running: Vec<Value> = wants
                            .iter()
                            .filter(|(_, wsc, _, _)| *wsc == id)
                            .map(|(peer, _, au, target)| {
                                json!({"device": peer, "author": au, "have": s.head(&id, au), "of": target})
                            })
                            .collect();
                        sc["catchingUp"] = json!(running);
                    }
                }
                v
            })
            .await
            .map_err(bad_state)?;
        let peers: Vec<Value> = devices
            .into_iter()
            .filter(|(d, _)| Some(d) != me.as_ref())
            .map(|(d, name)| {
                json!({"device": d, "name": name, "online": online.contains(&d), "space": announced.contains(&d)})
            })
            .collect();
        v["enabled"] = json!(true);
        v["held"] = json!(self.mine_held());
        v["version"] = json!(MINE_VERSION);
        v["holdsKey"] = json!(key.is_some());
        v["framesReceived"] = json!(frames);
        v["peers"] = json!(peers);
        if let Some(sc) = named {
            v["scope"] = json!(sc);
        }
        Ok(v)
    }

    async fn mine_configure(&self, p: MineConfigureParams) -> RpcResult {
        let me = self.mine_ctx()?.me;
        p.retention.check().map_err(|e| RpcError::params(e.to_string()))?;
        let r = p.retention;
        if p.dry_run {
            let n = self
                .mine
                .run(move |s| s.preview(&r, now_ms()))
                .await
                .map_err(bad_state)?
                .map_err(bad_state)?;
            return Ok(json!({"wouldDrop": n, "retention": r}));
        }
        let (dropped, changed) = self
            .mine
            .run(move |s| {
                let before = s.scope_counts();
                let dropped = s.configure(r, now_ms());
                (dropped, changed_scopes(&before, &s.scope_counts()))
            })
            .await
            .map_err(bad_state)?;
        let dropped = dropped.map_err(bad_state)?;
        for sc in changed {
            self.emit("mine.changed", json!({"scope": sc, "devices": [], "from": me}));
        }
        Ok(json!({"dropped": dropped, "retention": r}))
    }

    async fn mine_clear(&self, p: MineClearParams) -> RpcResult {
        let ctx = self.mine_ctx()?;
        let scope = ctx.scope(&p.scope, &p.share_key)?;
        let sc = scope.clone();
        let dropped = self.mine.run(move |s| s.clear(&sc)).await.map_err(bad_state)?.map_err(bad_state)?;
        self.emit("mine.changed", json!({"scope": scope, "devices": [], "from": ctx.me}));
        Ok(json!({"scope": scope, "dropped": dropped}))
    }

    /// Applies a retention the person switched on, now and then; nothing while it is off.
    async fn mine_retention_loop(self: Arc<Self>) {
        if !self.cfg.mine {
            return;
        }
        let mut tick = tokio::time::interval(self.cfg.mine_retention_every);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let r = self
                .mine
                .run(|s| {
                    if s.retention().is_off() {
                        return Ok(Vec::new());
                    }
                    let before = s.scope_counts();
                    s.apply_retention(now_ms()).map(|_| changed_scopes(&before, &s.scope_counts()))
                })
                .await;
            match r {
                Ok(Ok(changed)) => {
                    let me = self.me();
                    for sc in changed {
                        self.emit("mine.changed", json!({"scope": sc, "devices": [], "from": me}));
                    }
                }
                Ok(Err(e)) => log!("the space's retention failed: {e:#}"),
                Err(_) => return,
            }
        }
    }

    /// Ops to every device of mine that announced the space but `except`, as new ops (`more` none).
    fn mine_send(&self, scope: &str, author: &str, ops: Vec<mine::Op>, except: Option<&str>) {
        if ops.is_empty() {
            return;
        }
        let to: Vec<String> = self
            .mine_peers
            .lock()
            .unwrap()
            .iter()
            .filter(|(d, m)| m.on && Some(d.as_str()) != except)
            .map(|(d, _)| d.clone())
            .collect();
        let peers = self.peers.lock().unwrap();
        for d in to {
            if let Some(p) = peers.get(&d) {
                p.send(Out::Frame(Ctl::MineOps {
                    scope: Id(scope.to_string()),
                    device: Id(author.to_string()),
                    ops: ops.clone(),
                    more: None,
                }));
            }
        }
    }

    /// A device of mine announced the space on this session: it gets the summary, and from now on
    /// the space's frames.
    fn mine_announced(self: &Arc<Self>, device: &str, version: u8) {
        if !self.cfg.mine {
            return;
        }
        {
            let mut mp = self.mine_peers.lock().unwrap();
            let m = mp.entry(device.to_string()).or_default();
            m.version = Some(version);
            if m.on {
                return;
            }
            m.on = true;
        }
        let d = self.clone();
        let device = device.to_string();
        tokio::spawn(async move {
            let Ok(frames) = d.mine.run(|s| s.summary()).await else { return };
            let peers = d.peers.lock().unwrap();
            let Some(p) = peers.get(&device) else { return };
            let n = frames.len();
            for (i, f) in frames.into_iter().enumerate() {
                let scopes = f
                    .into_iter()
                    .map(|(sc, authors)| {
                        (Id(sc), authors.into_iter().map(|(a, lo, hi, h)| (Id(a), lo, hi, Id(h))).collect())
                    })
                    .collect();
                p.send(Out::Frame(Ctl::MineSummary { scopes, last: i + 1 == n }));
            }
            if n == 0 {
                p.send(Out::Frame(Ctl::MineSummary { scopes: Vec::new(), last: true }));
            }
        });
    }

    /// A peer's summary: ask, a page at a time, for each author's ops above this device's head,
    /// and for the op at a head the two hold with different hashes (the signed op then proves a
    /// fork). Its frame marked `last` ends it.
    fn on_mine_summary(self: &Arc<Self>, device: &str, scopes: Vec<ScopeSummary>, last: bool) {
        // A revoked author's ops are not asked for: what this device held of it before it learned
        // of the revocation stays (left out of reads), nothing more comes (L3 of the 2026-12-27
        // review: a stolen device would otherwise fill every device's disk with ops nobody reads)
        let (known, revoked, _) = self.mine_view();
        let entries: Vec<(String, String, u64, u64, String)> = scopes
            .into_iter()
            .filter(|(sc, _)| mine::is_id(&sc.0))
            .flat_map(|(sc, authors)| {
                authors.into_iter().map(move |(a, lo, hi, h)| (sc.0.clone(), a.0, lo, hi, h.0))
            })
            .filter(|(_, a, lo, hi, _)| known.contains(a) && !revoked.contains(a) && lo <= hi)
            .collect();
        {
            let mut mp = self.mine_peers.lock().unwrap();
            let Some(m) = mp.get_mut(device).filter(|m| m.on) else { return };
            if last {
                m.summary_last = true;
            }
            if !entries.is_empty() {
                // Counted here, in the frames' order, so the last frame never passes one before it
                m.summary_pending += 1;
            }
        }
        if entries.is_empty() {
            self.mine_check_caught_up(device);
            return;
        }
        let d = self.clone();
        let device = device.to_string();
        tokio::spawn(async move {
            let heads = d
                .mine
                .run(move |s| {
                    entries
                        .into_iter()
                        .map(|(sc, a, lo, hi, h)| {
                            let head = s.head(&sc, &a);
                            // The peer's head is held here too: does it hold the same op there?
                            let differs = hi <= head && s.hash_at(&sc, &a, hi).is_some_and(|x| x != h);
                            (head, differs, sc, a, lo, hi)
                        })
                        .collect::<Vec<_>>()
                })
                .await
                .unwrap_or_default();
            {
                let mut mp = d.mine_peers.lock().unwrap();
                let Some(m) = mp.get_mut(&device).filter(|m| m.on) else { return };
                m.summary_pending = m.summary_pending.saturating_sub(1);
                for (head, differs, sc, a, lo, hi) in heads {
                    let k = (sc, a);
                    if (hi <= head && !differs) || m.wants.contains_key(&k) || m.wants.len() >= MINE_MAX_WANTS
                    {
                        continue;
                    }
                    let w = if differs {
                        // Ask for the peer's op at its head: merging it compares the two and notes the fork
                        Want { target: hi, after: hi - 1, anchor: false, sent: false, stale: false }
                    } else {
                        // Below the peer's floor this device takes the first op it is served as an anchor
                        Want { target: hi, after: head, anchor: head + 1 < lo, sent: false, stale: false }
                    };
                    m.wants.insert(k.clone(), w);
                    m.queue.push_back(k);
                }
            }
            d.mine_pump(&device);
            d.mine_check_caught_up(&device);
        });
    }

    /// Sends the wants that fit in flight.
    fn mine_pump(&self, device: &str) {
        let frames: Vec<Ctl> = {
            let mut mp = self.mine_peers.lock().unwrap();
            let Some(m) = mp.get_mut(device) else { return };
            let mut out = Vec::new();
            while m.in_flight() < MINE_WANTS {
                let Some(k) = m.queue.pop_front() else { break };
                let Some(w) = m.wants.get_mut(&k).filter(|w| !w.sent) else { continue };
                w.sent = true;
                out.push(Ctl::MineWant { scope: Id(k.0.clone()), device: Id(k.1.clone()), after: w.after });
            }
            out
        };
        if frames.is_empty() {
            return;
        }
        if let Some(p) = self.peers.lock().unwrap().get(device) {
            for f in frames {
                p.send(Out::Frame(f));
            }
        }
    }

    /// A peer asks for a page of one author's ops.
    fn on_mine_want(self: &Arc<Self>, device: &str, scope: String, author: String, after: u64) {
        if !mine::is_id(&scope) {
            return;
        }
        // An honest peer keeps MINE_WANTS in flight; a flood of wants is dropped here instead of
        // queueing reads of the disk and pages of 3 MiB without end
        let Some(permit) = self.mine_serve_gate.take(device, MINE_SERVES_PER_PEER, MINE_SERVES_TOTAL) else {
            return;
        };
        let d = self.clone();
        let device = device.to_string();
        tokio::spawn(async move {
            let _permit = permit;
            let (sc, au) = (scope.clone(), author.clone());
            let page = d.mine.run(move |s| s.serve(&sc, &au, after)).await.unwrap_or_else(Err);
            let (ops, more) = page.unwrap_or_else(|e| {
                log!("could not serve the space to {}: {e:#}", &device[..8]);
                (Vec::new(), false)
            });
            if let Some(p) = d.peers.lock().unwrap().get(&device) {
                p.send(Out::Frame(Ctl::MineOps {
                    scope: Id(scope),
                    device: Id(author),
                    ops,
                    more: Some(more),
                }));
            }
        });
    }

    /// A page this device asked for (`more` some), or new ops a device wrote or relayed. What is new
    /// here goes on to my other devices; the core hears of it unless its author was revoked.
    fn on_mine_ops(
        self: &Arc<Self>,
        device: &str,
        scope: String,
        author: String,
        ops: Vec<mine::Op>,
        more: Option<bool>,
    ) {
        if !mine::is_id(&scope) || pk_from_hex(&author).is_err() || ops.len() > mine::PAGE_OPS {
            return;
        }
        let (known, revoked, key) = self.mine_view();
        let k = (scope.clone(), author.clone());
        let anchor = more.is_some()
            && self
                .mine_peers
                .lock()
                .unwrap()
                .get(device)
                .and_then(|m| m.wants.get(&k))
                .is_some_and(|w| w.anchor);
        let top = ops.last().map_or(0, |o| o.seq);
        // Back-pressure: the session reads on at once, so a device of mine that floods ops would
        // otherwise queue merges without end while the space's thread is slow. Past the gate the
        // frame is dropped, and what it carried is asked for again by a want
        let Some(permit) = self.mine_ops_gate.take(device, MINE_OPS_PER_PEER, MINE_OPS_TOTAL) else {
            let mut mp = self.mine_peers.lock().unwrap();
            if let Some(m) = mp.get_mut(device).filter(|m| m.on) {
                let room = m.wants.len() < MINE_MAX_WANTS;
                match (more, m.wants.get_mut(&k)) {
                    // A page asked for: asked again
                    (Some(_), Some(w)) if w.sent => {
                        w.sent = false;
                        m.queue.push_front(k);
                    }
                    (None, None) if top > 0 && room => {
                        m.wants.insert(
                            k.clone(),
                            Want { target: top, after: 0, anchor: false, sent: false, stale: false },
                        );
                        m.queue.push_back(k);
                    }
                    (None, Some(w)) => w.raise(top),
                    _ => {}
                }
            }
            return;
        };
        let d = self.clone();
        let device = device.to_string();
        tokio::spawn(async move {
            let _permit = permit;
            let (sc, au) = (scope.clone(), author.clone());
            let refused_authors = revoked.clone();
            let Ok((merged, head)) = d
                .mine
                .run(move |s| {
                    // A revoked author's new ops are refused, whoever relays them
                    let author_ok = |x: &str| known.contains(x) && !refused_authors.contains(x);
                    let m = s.merge(&sc, &au, ops, key.as_ref(), &author_ok, anchor, now_ms());
                    (m, s.head(&sc, &au))
                })
                .await
            else {
                return;
            };
            for r in &merged.refused {
                log!("a space op from {} refused: {r}", &device[..8]);
            }
            if !merged.forks.is_empty() {
                log!(
                    "{} relayed a second op of {} at seq {:?} of a scope: a fork, reported in mine.status",
                    &device[..8],
                    &author[..8],
                    merged.forks
                );
            }
            {
                let mut mp = d.mine_peers.lock().unwrap();
                if let Some(m) = mp.get_mut(&device) {
                    match more {
                        Some(more) => {
                            if let Some(w) = m.wants.get_mut(&k) {
                                let clean = merged.refused.is_empty();
                                // Short of an op the peer showed since: on from here
                                let short = head < w.target && (head > w.after || w.stale);
                                if (more && head > w.after || short) && clean {
                                    w.after = head;
                                    w.anchor = false;
                                    w.sent = false;
                                    w.stale = false;
                                    m.queue.push_front(k.clone());
                                } else if merged.behind && clean && !w.anchor {
                                    // The peer's floor rose since its summary: start above it
                                    w.after = head;
                                    w.anchor = true;
                                    w.sent = false;
                                    m.queue.push_front(k.clone());
                                } else if clean && head > w.after && head < w.target {
                                    // New ops dropped while this want was out (they did not follow
                                    // the head) lie above the page it was served: asked for too
                                    w.after = head;
                                    w.sent = false;
                                    m.queue.push_front(k.clone());
                                } else {
                                    m.wants.remove(&k);
                                }
                            }
                        }
                        // A new op that does not follow the head: what lies between is asked for
                        None if merged.behind && m.on => match m.wants.get_mut(&k) {
                            Some(w) => w.raise(top),
                            None => {
                                m.wants.insert(
                                    k.clone(),
                                    Want {
                                        target: top,
                                        after: head,
                                        anchor: false,
                                        sent: false,
                                        stale: false,
                                    },
                                );
                                m.queue.push_back(k.clone());
                            }
                        },
                        None => {}
                    }
                }
            }
            d.mine_pump(&device);
            d.mine_check_caught_up(&device);
            if merged.added.is_empty() {
                return;
            }
            if !revoked.contains(&author) {
                d.emit("mine.changed", json!({"scope": scope, "devices": [author], "from": device}));
            }
            d.mine_send(&scope, &author, merged.added, Some(&device));
        });
    }

    /// A signal of one of my devices for one scope: to the core, never logged and never relayed.
    fn on_mine_signal(&self, device: &str, scope: String, payload: String) {
        if !mine::is_id(&scope) || payload.len() > MAX_SIGNAL {
            return;
        }
        {
            let mut mp = self.mine_peers.lock().unwrap();
            let m = mp.entry(device.to_string()).or_default();
            let now = Instant::now();
            if !m.budget.get_or_insert_with(|| SignalBudget::new(now)).take(now) {
                return;
            }
        }
        let name = self.peers.lock().unwrap().get(device).map(|p| p.name.clone()).unwrap_or_default();
        self.emit(
            "mine.signal",
            json!({"scope": scope, "device": device, "deviceName": name, "payload": payload}),
        );
    }

    /// Devices revoked: their catch-ups end, and the scopes holding their ops change for the core.
    fn mine_revoked(self: &Arc<Self>, revoked: Vec<String>) {
        {
            let mut mp = self.mine_peers.lock().unwrap();
            for d in &revoked {
                mp.remove(d);
            }
        }
        if !self.cfg.mine {
            return;
        }
        let d = self.clone();
        let me = self.me();
        tokio::spawn(async move {
            let authors = revoked.clone();
            let Ok(scopes) = d.mine.run(move |s| s.scopes_of(&authors)).await else { return };
            for sc in scopes {
                d.emit("mine.changed", json!({"scope": sc, "devices": revoked, "from": me}));
            }
        });
    }

    // ---- profile --------------------------------------------------------------------------

    fn save_profile(&self, p: &Profile) {
        if let Err(e) = self.store.save_json(PROFILE_FILE, p.to_file()) {
            log!("could not save the profile: {e:#}");
        }
    }

    /// What the profile's reads and writes need of the identity, taken apart from the profile's lock.
    fn profile_ctx(&self) -> Result<(ProfileKey, SecretKey, View, String), RpcError> {
        let id = self.id.lock().unwrap();
        let sk = id
            .device_sk
            .clone()
            .ok_or_else(|| RpcError::app("locked", "load this device's key first (identity.load)"))?;
        let list = match (&id.cert, &id.list) {
            (Some(_), Some(list)) if !id.revoked() => list,
            _ => return Err(RpcError::app("not-enrolled", "this device is not enrolled")),
        };
        let key = id.profile_key.clone().ok_or_else(|| {
            RpcError::app("no-profile-key", "this device has not received the person's profile key yet")
        })?;
        let me = pk_hex(&sk.public());
        Ok((key, sk, list.view(), me))
    }

    fn profile_read(&self) -> RpcResult {
        let (key, _, view, me) = self.profile_ctx()?;
        Ok(self.profile.lock().unwrap().read(&key, &view, &me))
    }

    async fn profile_write(&self, p: ProfileWriteParams) -> RpcResult {
        let (key, sk, view, _) = self.profile_ctx()?;
        let mark = self.mark();
        let (out, ops) = {
            let mut prof = self.profile.lock().unwrap();
            let r = prof.write(&key, &sk, &view, p.writes).map_err(|e| RpcError::params(format!("{e:#}")))?;
            if !r.1.is_empty() {
                self.save_profile(&prof);
            }
            r
        };
        // This device's ops carry its next seqs: stored before another device holds them, or a
        // crash would sign those seqs again and the older edit could win
        if !ops.is_empty() {
            self.flushed(mark).await?;
        }
        self.send_profile_ops(ops, None);
        Ok(out)
    }

    fn profile_switches(&self) -> Value {
        json!(self.profile.lock().unwrap().switches)
    }

    fn profile_set_switches(&self, p: SetSwitchesParams) -> RpcResult {
        for item in p.secrets.keys() {
            match check_item(item) {
                Ok(kind) if kind.is_secret() => {}
                _ => return Err(RpcError::params(format!("secrets: {item} is not a secret item"))),
            }
        }
        let mut prof = self.profile.lock().unwrap();
        let s = &mut prof.switches;
        for (field, value) in [
            (&mut s.plugins, p.plugins),
            (&mut s.mcp_servers, p.mcp_servers),
            (&mut s.user_files, p.user_files),
            (&mut s.settings, p.settings),
            (&mut s.claudio_settings, p.claudio_settings),
        ] {
            if let Some(v) = value {
                *field = v;
            }
        }
        s.secrets.extend(p.secrets);
        self.save_profile(&prof);
        Ok(json!(prof.switches))
    }

    fn profile_confirm(&self, p: ConfirmParams) -> RpcResult {
        check_item(&p.item).map_err(|e| RpcError::params(format!("item: {e}")))?;
        if let Some(op) = &p.op
            && (op.len() != 64 || hex::decode(op).is_err())
        {
            return Err(RpcError::params("op: an op hash"));
        }
        let mut prof = self.profile.lock().unwrap();
        match p.op {
            Some(op) => {
                prof.switches.confirmed.insert(p.item, op.to_ascii_lowercase());
            }
            None => {
                prof.switches.confirmed.remove(&p.item);
            }
        }
        self.save_profile(&prof);
        Ok(json!(prof.switches))
    }

    fn send_profile_ops(&self, ops: Vec<Op>, except: Option<&str>) {
        if ops.is_empty() {
            return;
        }
        let chunks = profile::chunks(ops);
        let peers = self.peers.lock().unwrap();
        for (dev, p) in peers.iter() {
            if Some(dev.as_str()) == except {
                continue;
            }
            for c in &chunks {
                p.send(Out::Frame(Ctl::ProfileOps { ops: c.clone() }));
            }
        }
    }

    fn profile_summary_frame(&self) -> Ctl {
        let has_key = self.id.lock().unwrap().profile_key.is_some();
        let authors =
            self.profile.lock().unwrap().summary().into_iter().map(|(d, m, h)| (Id(d), m, Id(h))).collect();
        Ctl::ProfileSummary { authors, has_key }
    }

    /// A peer's summary: it gets the ops of every author we disagree on, and the key if it lacks it.
    fn on_profile_summary(&self, device: &str, authors: Vec<(Id, u64, Id)>, has_key: bool) {
        let theirs: Vec<(String, u64, String)> =
            authors.into_iter().map(|(Id(d), m, Id(h))| (d, m, h)).collect();
        let ops = self.profile.lock().unwrap().missing_for(&theirs);
        let key = if has_key { None } else { self.id.lock().unwrap().profile_key.clone() };
        let peers = self.peers.lock().unwrap();
        let Some(p) = peers.get(device) else { return };
        for c in profile::chunks(ops) {
            p.send(Out::Frame(Ctl::ProfileOps { ops: c }));
        }
        if let Some(k) = key {
            p.send(Out::Frame(Ctl::ProfileKey { key: Id(profile::key_hex(&k)) }));
        }
    }

    fn on_profile_ops(&self, device: &str, ops: Vec<Op>) {
        let (view, key) = {
            let id = self.id.lock().unwrap();
            (id.list.as_ref().map(|l| l.view()), id.profile_key.clone())
        };
        let Some(view) = view else { return };
        let report = {
            let mut prof = self.profile.lock().unwrap();
            // A revoked device's ops are kept (and left out of the projection), as on every device
            let r = prof.merge(ops, key.as_ref(), |d| view.devices.contains_key(d));
            if !r.added.is_empty() {
                self.save_profile(&prof);
            }
            r
        };
        for r in &report.refused {
            log!("profile op from {} refused: {r}", &device[..8]);
        }
        if report.added.is_empty() {
            return;
        }
        self.emit("profile.changed", json!({"items": report.items, "from": device}));
        self.send_profile_ops(report.added, Some(device));
    }

    /// The profile key from another device of the person, taken only if it opens what is held.
    fn on_profile_key(&self, device: &str, key: Id) {
        if self.id.lock().unwrap().profile_key.is_some() {
            return;
        }
        let Ok(key) = profile::key_from_hex(&key.0) else { return };
        let items = {
            let mut prof = self.profile.lock().unwrap();
            if !prof.opens_with(&key) {
                log!("the profile key from {} does not open the profile held: refused", &device[..8]);
                return;
            }
            if prof.drop_unreadable(&key) > 0 {
                self.save_profile(&prof);
            }
            prof.items()
        };
        {
            let mut id = self.id.lock().unwrap();
            if id.profile_key.is_some() {
                return;
            }
            id.profile_key = Some(key);
        }
        self.emit_keys();
        self.emit("profile.changed", json!({"items": items, "from": device}));
    }

    /// A graceful stop: every peer sees the close at once instead of waiting for the heartbeat.
    ///
    /// The core kills a daemon that has not stopped 3 s after its SIGTERM, and a slow disk may
    /// not have written what is queued by then. Accepted rather than waited for: every answer that
    /// said a change was stored, and everything this device signed before it left the device, was
    /// on disk already; what a kill loses here is what the daemon learns again (address hints,
    /// kinds, last-seen times, sync rounds' state, peers' ops a session or a ref brings again).
    pub async fn shutdown(&self) {
        // Pending signatures end refused: their waiters see the confirmation will never come
        self.signing.lock().unwrap().pending.clear();
        let pending: Vec<oneshot::Sender<Decision>> =
            self.enrolments.lock().unwrap().requests.values_mut().filter_map(|p| p.decide.take()).collect();
        drop(pending);
        self.sync.live.close_all();
        if let Ok(Err(e)) = self.mine.run(|s| s.save()).await {
            log!("could not save the space's state: {e:#}");
        }
        if let Some(ep) = self.endpoint.get() {
            let _ = tokio::time::timeout(Duration::from_secs(2), ep.close()).await;
        }
        {
            let id = self.id.lock().unwrap();
            self.persist(&id);
        }
        if let Err(e) = self.stored().await {
            log!("stopping with files not written: {}", e.message);
        }
    }
}

pub(crate) fn endpoint_addr(pk: &PublicKey, hints: &KnownAddrs) -> EndpointAddr {
    let mut addr = EndpointAddr::new(*pk);
    for a in &hints.addrs {
        addr = addr.with_ip_addr(*a);
    }
    if let Some(r) = hints.relay.as_ref().and_then(|r| r.parse::<RelayUrl>().ok()) {
        addr = addr.with_relay_url(r);
    }
    addr
}

/// Whether the other side closed this connection because it keeps another one with this device.
fn closed_as_duplicate(conn: &Connection) -> bool {
    matches!(
        conn.close_reason(),
        Some(iroh::endpoint::ConnectionError::ApplicationClosed(c)) if c.error_code == close::DUPLICATE.into()
    )
}

fn bad_state(e: impl std::fmt::Display) -> RpcError {
    RpcError::app("bad-state", format!("{e:#}"))
}

/// The scopes whose count of ops moved.
fn changed_scopes(before: &BTreeMap<String, u64>, after: &BTreeMap<String, u64>) -> Vec<String> {
    before.iter().filter(|(sc, n)| after.get(*sc) != Some(n)).map(|(sc, _)| sc.clone()).collect()
}

/// What the space's methods take of the identity.
struct MineCtx {
    key: Option<SpaceKey>,
    sk: SecretKey,
    me: String,
    revoked: HashSet<String>,
}

impl MineCtx {
    fn key(&self) -> Result<SpaceKey, RpcError> {
        self.key.clone().ok_or_else(|| {
            RpcError::app("no-profile-key", "this device has not received the person's profile key yet")
        })
    }

    /// The scope a call names: its id, or the core's share key, hashed here and never kept.
    fn scope(&self, scope: &Option<String>, share_key: &Option<String>) -> Result<String, RpcError> {
        match (scope, share_key) {
            (Some(s), None) if mine::is_id(s) => Ok(s.clone()),
            (Some(_), None) => Err(RpcError::params("a scope is 64 lower-case hex digits")),
            (None, Some(k)) if !k.is_empty() && k.len() <= 2048 => Ok(mine::scope_id(&self.key()?, k)),
            _ => Err(RpcError::params("give either a scope or a shareKey")),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MineAppendParams {
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    share_key: Option<String>,
    #[serde(default)]
    chat: Option<String>,
    payload: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MineReadParams {
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    share_key: Option<String>,
    /// Per author, the highest seq the core already folded
    #[serde(default)]
    after: BTreeMap<String, u64>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MineSignalParams {
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    share_key: Option<String>,
    payload: String,
    /// One device of mine; every one that has the space when absent
    #[serde(default)]
    to: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MineStatusParams {
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    share_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MineConfigureParams {
    retention: mine::Retention,
    /// Say how many ops the retention would drop now, and change nothing
    #[serde(default)]
    dry_run: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MineClearParams {
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    share_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignalParams {
    project: String,
    payload: String,
    #[serde(default)]
    to: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LoadParams {
    device_key: String,
    person_key: Option<String>,
    /// For a device without the person key: the profile key another device handed over
    profile_key: Option<String>,
    /// Used only when the state file is gone and the device issues itself a new certificate
    device_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadKeysParams {
    /// Larger than every `seq` used before since the daemon started
    seq: u64,
    proof: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConfirmSignatureParams {
    id: String,
    /// `approve` or `deny`
    decision: String,
    proof: String,
    /// The wrap key the core keeps, to open the person key; for `approve` only
    wrap_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreatePersonParams {
    person_name: String,
    device_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RecoverParams {
    file: String,
    passphrase: String,
    device_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExportParams {
    passphrase: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EnrolStartParams {
    qr: String,
    device_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EnrolOpenParams {
    ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApproveParams {
    /// The new device's id, from the request the person picked
    device: String,
    /// The code the person typed, read off the new device's screen
    code: String,
    #[serde(default)]
    with_person_key: bool,
    replaces: Option<String>,
    /// What the new device takes from the profile: its first switches; the defaults when absent
    takes: Option<InitialSwitches>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetKindParams {
    kind: DeviceKind,
}

/// How the person approved a new device, beyond the code: what it is handed and what it takes.
struct Approval<'a> {
    with_person_key: bool,
    replaces: Option<&'a str>,
    takes: Option<InitialSwitches>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DenyParams {
    device: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevokeParams {
    device: String,
    reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RenameParams {
    device: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PingParams {
    device: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProfileWriteParams {
    writes: Vec<WriteReq>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetSwitchesParams {
    plugins: Option<bool>,
    mcp_servers: Option<bool>,
    user_files: Option<bool>,
    settings: Option<bool>,
    claudio_settings: Option<bool>,
    #[serde(default)]
    secrets: BTreeMap<String, bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConfirmParams {
    item: String,
    op: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The freeze of 2026-12-22: `state.json` was fsynced under `id`, so one slow write parked the
    /// runtime's workers and every RPC timed out. Here the writer stays inside a write until the
    /// test lets it go, and the reads still answer at once.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_write_stuck_on_a_slow_disk_holds_up_no_status_or_presence() {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-slow-disk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (started_tx, started_rx) = std::sync::mpsc::channel::<PathBuf>();
        let started_tx = Mutex::new(started_tx);
        let release = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let gate = release.clone();
        let mut cfg = Config::new(dir.clone());
        cfg.relay = RelayChoice::Off;
        cfg.binds = vec!["127.0.0.1:0".parse().unwrap()];
        let writes = AtomicU64::new(0);
        cfg.write_hook = Some(WriteHook(Arc::new(move |p: &std::path::Path| {
            // The first write is the slow one; the rest queue behind it
            if writes.fetch_add(1, Ordering::SeqCst) > 0 {
                return Ok(());
            }
            let _ = started_tx.lock().unwrap().send(p.to_path_buf());
            let (open, cv) = &*gate;
            // Bounded, so a daemon that waits for the disk under a lock fails the test, not hangs it
            let held = open.lock().unwrap();
            let _ = cv.wait_timeout_while(held, Duration::from_secs(5), |open| !*open).unwrap();
            Ok(())
        })));
        let d = Daemon::new(cfg).unwrap();
        let d2 = d.clone();
        let create = tokio::spawn(async move {
            d2.call("identity.createPerson", json!({"personName": "Jose", "deviceName": "A"})).await
        });
        let first = tokio::task::spawn_blocking(move || started_rx.recv_timeout(Duration::from_secs(30)))
            .await
            .unwrap()
            .expect("the writer started a write");
        assert!(first.ends_with(personkey::FILE), "{}", first.display());

        // Each read answers well within the bound while the write is stuck. Measured, not timed
        // out: a worker blocked on a lock could not run a timer either
        let bound = Duration::from_secs(1);
        let t0 = Instant::now();
        for _ in 0..20 {
            let status = d.call("identity.status", json!({})).await.unwrap();
            assert_eq!(status["state"], json!("enrolled"));
            d.call("presence.list", json!({})).await.unwrap();
            d.call("devices.list", json!({})).await.unwrap();
        }
        // More snapshots queue behind it and return at once: the newest is written
        for port in 1..=50 {
            let mut id = d.id.lock().unwrap();
            id.port = Some(port);
            d.persist(&id);
        }
        let took = t0.elapsed();
        assert!(took < bound, "the reads took {took:?} while a write was in progress");
        // The call that stored the person key answers only once its file is on disk
        assert!(!create.is_finished(), "identity.createPerson waits for the sealed person key");
        {
            let (open, cv) = &*release;
            *open.lock().unwrap() = true;
            cv.notify_all();
        }
        create.await.unwrap().unwrap();
        d.shutdown().await;
        assert!(dir.join(personkey::FILE).exists());
        let stored = Store::open(&dir).unwrap().load().unwrap();
        assert!(stored.person.is_some());
        assert!(stored.cert.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A daemon writing through `hook`, its device enrolled as a person of its own whose key the
    /// test holds, for the project calls that sign with it (the confirmation is not under test).
    fn person_with_hook(tag: &str, name: &str, hook: Option<WriteHook>) -> (Arc<Daemon>, SecretKey, PathBuf) {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut cfg = Config::new(dir.clone());
        cfg.git_sync = None;
        cfg.write_hook = hook;
        let d = Daemon::new(cfg).unwrap();
        let person = SecretKey::generate();
        let me = SecretKey::generate();
        {
            let mut id = d.id.lock().unwrap();
            let cert = DeviceCert::issue(&person, &me.public(), "A");
            id.list = Some(DeviceList::genesis(&person, name, cert.clone()).unwrap());
            id.sealed = Some(
                SealedPersonKey::seal(&person, &pk_hex(&me.public()), &personkey::new_wrap_key()).unwrap(),
            );
            id.profile_key = Some(profile::derive_key(&person));
            id.device_sk = Some(me.clone());
            id.stored_device = Some(pk_hex(&me.public()));
            id.cert = Some(cert);
        }
        (d, person, dir)
    }

    /// A project call signed with the person key, as `project_call` runs it once confirmed.
    fn signed(d: &Daemon, person: &SecretKey, method: &str, p: Value) -> Value {
        let me = project::Me { person_sk: Some(person.clone()), ..d.project_me().unwrap() };
        let r = d.projects.lock().unwrap().call(method, p, Ok(&me), now_ms());
        r.unwrap().0
    }

    /// Review finding: a write the disk refused was only logged, so the call answered OK and its
    /// ops left the device (after a restart their seqs were signed again), and the next append
    /// went on after the missing frames.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_change_the_disk_refused_answers_bad_state_and_is_not_announced() {
        let fail: Arc<Mutex<Option<&'static str>>> = Arc::new(Mutex::new(None));
        let f = fail.clone();
        let hook = WriteHook(Arc::new(move |p: &std::path::Path| {
            if let Some(suffix) = *f.lock().unwrap()
                && p.to_string_lossy().ends_with(suffix)
            {
                anyhow::bail!("no space left on device");
            }
            Ok(())
        }));
        let (d, person, dir) = person_with_hook("refused", "Jose", Some(hook));
        let project = signed(&d, &person, "project.create", json!({"name": "Board"}))["project"]
            .as_str()
            .unwrap()
            .to_string();
        d.stored().await.unwrap();
        let mut events = d.subscribe();
        let append = json!({"project": project, "ops": [{"type": "post", "text": "kick-off"}]});
        *fail.lock().unwrap() = Some(".log");
        let e = d.call("project.append", append.clone()).await.unwrap_err();
        assert_eq!(e.reason, Some("bad-state"), "{}", e.message);
        assert!(e.message.contains("no space left"), "{}", e.message);
        // Room again, but the log is behind memory: it takes nothing more, so it never has a gap
        *fail.lock().unwrap() = None;
        let e = d.call("project.append", append).await.unwrap_err();
        assert_eq!(e.reason, Some("bad-state"), "{}", e.message);
        while let Ok((kind, _)) = events.try_recv() {
            assert_ne!(kind, "project.changed", "a change that is not stored is not announced");
        }
        // A profile edit whose file was refused
        *fail.lock().unwrap() = Some(PROFILE_FILE);
        let e = d
            .call("profile.write", json!({"writes": [{"item": "settings:model", "value": "opus"}]}))
            .await
            .unwrap_err();
        assert_eq!(e.reason, Some("bad-state"), "{}", e.message);
        // Stored once the disk takes it
        *fail.lock().unwrap() = None;
        d.call("profile.write", json!({"writes": [{"item": "settings:model", "value": "sonnet"}]}))
            .await
            .unwrap();
        d.shutdown().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Review finding: `project.leave` forgot the sync state before the queued removal ran, so a
    /// live session or a recheck in between read the old `sync.json` back, and a rejoin started
    /// from it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_project_left_keeps_no_sync_state_read_back_while_its_files_were_removed() {
        let (started_tx, started_rx) = std::sync::mpsc::channel::<PathBuf>();
        let started_tx = Mutex::new(started_tx);
        let release = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let gate = release.clone();
        let hook = WriteHook(Arc::new(move |p: &std::path::Path| {
            // Only the removal of a project's directory is held
            if p.parent().and_then(|d| d.file_name())
                != Some(std::ffi::OsStr::new(project::store::PROJECTS_DIR))
            {
                return Ok(());
            }
            let _ = started_tx.lock().unwrap().send(p.to_path_buf());
            let (open, cv) = &*gate;
            let held = open.lock().unwrap();
            let _ = cv.wait_timeout_while(held, Duration::from_secs(30), |open| !*open).unwrap();
            Ok(())
        }));
        let (owner, jose, owner_dir) = person_with_hook("leave-owner", "Jose", None);
        let (d, ana, dir) = person_with_hook("leave-member", "Ana", Some(hook));
        let project = signed(&owner, &jose, "project.create", json!({"name": "Board"}))["project"]
            .as_str()
            .unwrap()
            .to_string();
        let invite =
            json!({"project": project, "person": pk_hex(&ana.public()), "name": "Ana", "ttlMs": 600_000});
        let ticket = signed(&owner, &jose, "project.invite", invite)["ticket"].as_str().unwrap().to_string();
        signed(&d, &ana, "project.join", json!({"ticket": ticket}));
        let d2 = d.clone();
        let p2 = project.clone();
        let leave = tokio::spawn(async move { d2.call("project.leave", json!({"project": p2})).await });
        let removing = tokio::task::spawn_blocking(move || started_rx.recv_timeout(Duration::from_secs(30)))
            .await
            .unwrap()
            .expect("the writer started removing the project");
        assert!(removing.ends_with(&project), "{}", removing.display());
        // A live session reads the project's sync state while its files are still there
        d.sync.with_state(&project, |_| ());
        {
            let (open, cv) = &*release;
            *open.lock().unwrap() = true;
            cv.notify_all();
        }
        leave.await.unwrap().unwrap();
        assert!(!d.sync.holds_state(&project), "the state read back meanwhile is forgotten too");
        assert!(!removing.exists());
        d.shutdown().await;
        owner.shutdown().await;
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&owner_dir);
    }

    #[test]
    fn any_data_from_a_device_keeps_it_online_and_a_relay_path_waits_at_least_15_s() {
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let mut live = Liveness::new(t0, 100);
        // Spike S1 remote: control frames held back 9 s behind a forwarded transfer on the relay,
        // while the transfer's datagrams kept arriving
        for i in 1..=9 {
            live.received(100 + i * 50, t0 + s(i));
        }
        assert_eq!(live.lost(t0 + s(10), s(3)), None, "the transfer's data counts");
        live.frame(t0 + s(10));
        // Silent: lost after the window, and a count that went down (a connection closed) is no data
        live.received(20, t0 + s(11));
        assert_eq!(live.lost(t0 + s(13), s(3)), None);
        assert_eq!(live.lost(t0 + s(14), s(3)), Some(s(4)));
        // A relay path's window is at least 15 s, whatever the direct one
        let mut cfg = Config::new(std::env::temp_dir().join(format!("cm-live-{}", std::process::id())));
        cfg.offline_after = s(3);
        let d = Daemon::new(cfg).unwrap();
        assert_eq!(d.offline_window(false), s(3));
        assert_eq!(d.offline_window(true), s(15));
        let _ = std::fs::remove_dir_all(&d.cfg.data_dir);
    }

    /// A connection between two loopback endpoints, as seen by the one that dialled.
    async fn loopback(dialler: SecretKey, acceptor: SecretKey) -> (Connection, Endpoint, Endpoint) {
        let bind = |sk: SecretKey, alpns: Vec<Vec<u8>>| {
            Endpoint::builder(presets::Minimal)
                .secret_key(sk)
                .alpns(alpns)
                .relay_mode(RelayMode::Disabled)
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")
                .unwrap()
                .bind()
        };
        let server = bind(acceptor, vec![DEVICE_ALPN.to_vec()]).await.unwrap();
        let client = bind(dialler, vec![]).await.unwrap();
        let s = server.clone();
        tokio::spawn(async move {
            if let Some(incoming) = s.accept().await {
                let _ = incoming.await;
            }
        });
        let addr = EndpointAddr::new(server.id()).with_ip_addr(server.bound_sockets()[0]);
        let conn = client.connect(addr, DEVICE_ALPN).await.unwrap();
        (conn, client, server)
    }

    /// A daemon whose device A holds the person key, sealed, beside a device B; the core is pid 4242.
    struct Signer {
        d: Arc<Daemon>,
        secret: [u8; 32],
        wrap: WrapKey,
        other: String,
        dir: PathBuf,
    }

    const CORE: Caller = Caller { pid: Some(4242) };

    fn signer(tag: &str, ttl: Duration) -> Signer {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let secret = crate::keys::random_bytes::<32>();
        let mut cfg = Config::new(dir.clone());
        cfg.capability = Some(Arc::new(Capability::new(secret, CORE.pid)));
        cfg.signature_ttl = ttl;
        let d = Daemon::new(cfg).unwrap();
        let person = SecretKey::generate();
        let me = SecretKey::generate();
        let other = SecretKey::generate();
        let wrap = personkey::new_wrap_key();
        {
            let mut id = d.id.lock().unwrap();
            let mine = DeviceCert::issue(&person, &me.public(), "A");
            let mut list = DeviceList::genesis(&person, "Jose", mine.clone()).unwrap();
            let theirs = DeviceCert::issue(&person, &other.public(), "B");
            list.append(&person, Change::Enrol { cert: theirs, holds_person_key: false }).unwrap();
            id.sealed = Some(SealedPersonKey::seal(&person, &pk_hex(&me.public()), &wrap).unwrap());
            id.device_sk = Some(me.clone());
            id.stored_device = Some(pk_hex(&me.public()));
            id.cert = Some(mine);
            id.list = Some(list);
        }
        Signer { d, secret, wrap, other: pk_hex(&other.public()), dir }
    }

    impl Signer {
        fn confirm(&self, id: &str, decision: &str, secret: &[u8; 32], wrap: Option<&WrapKey>) -> Value {
            let mut p = json!({"id": id, "decision": decision, "proof": signing::proof(secret, &signing::confirm_msg(id, decision))});
            if let Some(w) = wrap {
                p["wrapKey"] = json!(personkey::wrap_key_hex(w));
            }
            p
        }

        fn revoked(&self) -> bool {
            self.d.id.lock().unwrap().list.as_ref().unwrap().is_revoked(&self.other)
        }

        async fn pending(&self) -> Value {
            for _ in 0..500 {
                let list = self.d.call("signing.list", json!({})).await.unwrap();
                if let Some(first) = list["requests"].get(0) {
                    return first.clone();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!("no signature became pending");
        }
    }

    impl Drop for Signer {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// The owner's decision of 2026-12-19: nothing is signed with the person key until the person
    /// confirms it, through the core's capability, from the core's process.
    #[tokio::test(flavor = "multi_thread")]
    async fn nothing_is_signed_without_the_persons_confirmation() {
        let t = signer("confirm", Duration::from_secs(30));
        // A request from another process than the core's is refused before anything waits
        let e = t.d.call_as("devices.revoke", json!({"device": t.other}), &Caller { pid: Some(1) }).await;
        assert_eq!(e.unwrap_err().reason, Some("not-the-core"));
        let e = t.d.call_as("devices.revoke", json!({"device": t.other}), &Caller { pid: None }).await;
        assert_eq!(e.unwrap_err().reason, Some("not-the-core"));

        let d = t.d.clone();
        let other = t.other.clone();
        let req =
            tokio::spawn(async move { d.call_as("devices.revoke", json!({"device": other}), &CORE).await });
        let pending = t.pending().await;
        assert_eq!(pending["kind"], json!("revoke"));
        assert_eq!(pending["data"]["name"], json!("B"));
        assert!(pending["summary"].as_str().unwrap().contains("Revoke the device"), "{pending}");
        let id = pending["id"].as_str().unwrap().to_string();
        // Waiting: nothing was signed
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!t.revoked());
        assert!(!req.is_finished());

        // Without the capability: a wrong proof, another secret, another process
        let mut forged = t.confirm(&id, "approve", &t.secret, Some(&t.wrap));
        forged["proof"] = json!("00".repeat(32));
        let e = t.d.call_as("signing.confirm", forged, &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("no-capability"));
        let other_secret = t.confirm(&id, "approve", &[9u8; 32], Some(&t.wrap));
        let e = t.d.call_as("signing.confirm", other_secret, &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("no-capability"));
        let right = t.confirm(&id, "approve", &t.secret, Some(&t.wrap));
        let e = t.d.call_as("signing.confirm", right.clone(), &Caller { pid: Some(4243) }).await.unwrap_err();
        assert_eq!(e.reason, Some("no-capability"));
        let e = t.d.call("signing.confirm", right.clone()).await.unwrap_err();
        assert_eq!(e.reason, Some("no-capability"));
        // A proof for a refusal does not approve
        let mut swapped = t.confirm(&id, "deny", &t.secret, None);
        swapped["decision"] = json!("approve");
        swapped["wrapKey"] = json!(personkey::wrap_key_hex(&t.wrap));
        let e = t.d.call_as("signing.confirm", swapped, &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("no-capability"));
        // The capability with a wrap key that does not open the person key: still waiting
        let wrong_wrap = t.confirm(&id, "approve", &t.secret, Some(&personkey::new_wrap_key()));
        let e = t.d.call_as("signing.confirm", wrong_wrap, &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("wrong-wrap-key"));
        assert!(!t.revoked());
        assert_eq!(t.pending().await["id"], json!(id));

        // The core's confirmation signs it, once
        t.d.call_as("signing.confirm", right.clone(), &CORE).await.unwrap();
        req.await.unwrap().unwrap();
        assert!(t.revoked());
        let e = t.d.call_as("signing.confirm", right, &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("no-such-signature"));
        let list = t.d.call("signing.list", json!({})).await.unwrap();
        assert_eq!(list["requests"], json!([]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_denied_or_expired_signature_signs_nothing() {
        let t = signer("expire", Duration::from_millis(300));
        let mut events = t.d.subscribe();
        // Refused by the person
        let d = t.d.clone();
        let other = t.other.clone();
        let req = tokio::spawn(async move {
            d.call_as("devices.rename", json!({"device": other, "name": "Stolen"}), &CORE).await
        });
        let id = t.pending().await["id"].as_str().unwrap().to_string();
        t.d.call_as("signing.confirm", t.confirm(&id, "deny", &t.secret, None), &CORE).await.unwrap();
        assert_eq!(req.await.unwrap().unwrap_err().reason, Some("signature-denied"));
        // Nobody answers: it expires, and a late confirmation finds nothing
        let started = Instant::now();
        let e = t.d.call_as("devices.revoke", json!({"device": t.other}), &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("signature-expired"));
        assert!(started.elapsed() >= Duration::from_millis(250), "{:?}", started.elapsed());
        assert!(!t.revoked());
        let view = t.d.id.lock().unwrap().list.as_ref().unwrap().view();
        assert_eq!(view.devices[&t.other].name, "B");
        let mut outcomes = Vec::new();
        while let Ok((m, p)) = events.try_recv() {
            if m == "signing.resolved" {
                outcomes.push(p["outcome"].as_str().unwrap().to_string());
            }
        }
        assert_eq!(outcomes, ["denied", "expired"]);
        // Too many at once are refused rather than queued without end
        let mut waiting = Vec::new();
        for _ in 0..signing::MAX_PENDING {
            let d = t.d.clone();
            let other = t.other.clone();
            waiting.push(tokio::spawn(async move {
                d.call_as("devices.revoke", json!({"device": other}), &CORE).await
            }));
        }
        for _ in 0..500 {
            if t.d.signing.lock().unwrap().pending.len() == signing::MAX_PENDING {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let e = t.d.call_as("devices.revoke", json!({"device": t.other}), &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("too-many-pending"));
        for w in waiting {
            assert_eq!(w.await.unwrap().unwrap_err().reason, Some("signature-expired"));
        }
    }

    /// The keys reach the core alone: the event says they changed, `identity.readKeys` hands
    /// them over with the capability, each proof once, and the wrap key only once.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_keys_are_read_only_with_the_capability() {
        let t = signer("readkeys", Duration::from_secs(5));
        t.d.id.lock().unwrap().unclaimed_wrap = Some(personkey::new_wrap_key());
        let read = |seq: u64, secret: &[u8; 32]| json!({"seq": seq, "proof": signing::proof(secret, &signing::read_keys_msg(seq))});
        let e = t.d.call_as("identity.readKeys", read(1, &[1u8; 32]), &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("no-capability"));
        let e = t.d.call_as("identity.readKeys", read(1, &t.secret), &Caller { pid: Some(7) }).await;
        assert_eq!(e.unwrap_err().reason, Some("no-capability"));
        let keys = t.d.call_as("identity.readKeys", read(1, &t.secret), &CORE).await.unwrap();
        assert!(keys["personWrapKey"].is_string() && keys["deviceKey"].is_string(), "{keys}");
        assert!(keys.get("personKey").is_none());
        let e = t.d.call_as("identity.readKeys", read(1, &t.secret), &CORE).await.unwrap_err();
        assert_eq!(e.reason, Some("no-capability"));
        let again = t.d.call_as("identity.readKeys", read(2, &t.secret), &CORE).await.unwrap();
        assert!(again["personWrapKey"].is_null(), "handed over once: {again}");
    }

    /// Security review of the sealed person key: a summary says what the owner's key would set and
    /// whom it names by id, so a request cannot pass a rule or an invitee off as another
    #[tokio::test(flavor = "multi_thread")]
    async fn an_owner_signature_says_what_it_sets_and_whom() {
        let t = signer("summary", Duration::from_secs(5));
        let (ana, bea) = ("a1".repeat(32), "b2".repeat(32));
        let policy = json!({"project": "p", "ops": [{"type": "project.policy", "create": "people", "creators": [ana], "agents": false, "arrival": "people", "arrivalPeople": [bea]}]});
        let (_, words, _) = t.d.project_signature("project.append", &policy);
        assert!(words.contains("you and a1a1a1a1 create items, no agent"), "{words}");
        assert!(words.contains("assigned items go to b2b2b2b2"), "{words}");
        let approval = json!({"project": "p", "ops": [{"type": "project.approval", "approvers": "owner", "required": 3}]});
        let (_, words, _) = t.d.project_signature("project.append", &approval);
        assert!(words.contains("let only you approve shared memory, 3 approvals binding"), "{words}");
        let invite = json!({"project": "p", "person": ana, "name": "Bob", "role": "viewer"});
        let (_, words, data) = t.d.project_signature("project.invite", &invite);
        assert!(words.contains("Invite Bob (person a1a1a1a1)"), "{words}");
        assert_eq!(data["person"], json!(ana));
        // The owner's own person: a ticket for the owner's other devices, said as such
        let mine = t.d.id.lock().unwrap().list.as_ref().unwrap().person().to_string();
        let own = json!({"project": "p", "person": mine.to_ascii_uppercase(), "name": "Jose"});
        let (kind, words, data) = t.d.project_signature("project.invite", &own);
        assert_eq!(kind, "project-invite");
        assert!(words.starts_with("Let your other devices join"), "{words}");
        assert_eq!(data["role"], json!("owner"));
    }

    /// A device of the owner's that the person revoked joins nothing with the owner's own ticket:
    /// `project.join` needs this device enrolled and in good standing before it reads the ticket.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_revoked_device_of_the_owner_does_not_join_with_the_owners_ticket() {
        let t = signer("own-ticket-revoked", Duration::from_secs(5));
        let device = pk_hex(&t.d.id.lock().unwrap().device_sk.clone().unwrap().public());
        let sealed = t.d.id.lock().unwrap().sealed.clone().unwrap();
        let person = sealed.open(&device, &t.wrap).unwrap();
        // The owner's ticket for this same person, issued by another device of theirs
        let first = SecretKey::generate();
        let issuer = crate::project::Me {
            device: pk_hex(&first.public()),
            cert: DeviceCert::issue(&person, &first.public(), "First"),
            device_sk: first,
            person: pk_hex(&person.public()),
            person_name: Some("Jose".into()),
            holds_person_key: true,
            person_sk: Some(person.clone()),
            peers: Vec::new(),
        };
        let mut owners = crate::project::Projects::open(&t.dir.join("first"));
        let (v, _) = owners.call("project.create", json!({"name": "Board"}), Ok(&issuer), now_ms()).unwrap();
        let invite = json!({"project": v["project"], "person": issuer.person, "name": "Jose"});
        let (inv, _) = owners.call("project.invite", invite, Ok(&issuer), now_ms()).unwrap();
        let ticket = inv["ticket"].as_str().unwrap().to_string();
        let read = t.d.call_as("project.ticket", json!({"ticket": ticket}), &CORE).await.unwrap();
        assert_eq!(read["forMe"], json!(true), "the ticket is this device's person's");
        // This device revoked by its person: it joins nothing, whatever the ticket says
        let entry =
            t.d.id
                .lock()
                .unwrap()
                .list
                .as_mut()
                .unwrap()
                .append(&person, Change::Revoke { device: device.clone(), reason: "lost".into() });
        t.d.after_new_entries(vec![entry.unwrap()], None);
        let err = t.d.call_as("project.join", json!({"ticket": ticket}), &CORE).await.unwrap_err();
        assert_eq!(err.reason, Some("not-enrolled"));
        assert!(t.d.with_projects(|ps| ps.ids()).is_empty());
    }

    /// Security review, finding 3: a device revoked between its admission and the registration of
    /// its session is refused there, instead of keeping a live session.
    #[tokio::test(flavor = "multi_thread")]
    async fn register_refuses_a_device_revoked_after_its_admission() {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-register-{}", std::process::id()));
        let d = Daemon::new(Config::new(dir.clone())).unwrap();
        let person = SecretKey::generate();
        let me = SecretKey::generate();
        let other = SecretKey::generate();
        let other_cert = DeviceCert::issue(&person, &other.public(), "B");
        {
            let mut id = d.id.lock().unwrap();
            let mine = DeviceCert::issue(&person, &me.public(), "A");
            let mut list = DeviceList::genesis(&person, "Jose", mine.clone()).unwrap();
            list.append(&person, Change::Enrol { cert: other_cert.clone(), holds_person_key: false })
                .unwrap();
            id.device_sk = Some(me.clone());
            id.stored_device = Some(pk_hex(&me.public()));
            id.cert = Some(mine);
            id.list = Some(list);
        }
        let other_id = pk_hex(&other.public());
        // Admitted while in good standing...
        let name = d.admit(&other_id, &other_cert).unwrap();
        // ...then revoked before its session registers
        let entry =
            d.id.lock()
                .unwrap()
                .list
                .as_mut()
                .unwrap()
                .append(&person, Change::Revoke { device: other_id.clone(), reason: "lost".into() });
        d.after_new_entries(vec![entry.unwrap()], None);
        let (conn, client, server) = loopback(other, me).await;
        let (tx, _rx) = mpsc::channel(4);
        assert!(!d.register(&other_id, &name, &conn, &other_id, tx));
        assert!(d.peers.lock().unwrap().is_empty());
        let closed = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await.unwrap();
        assert!(matches!(closed, iroh::endpoint::ConnectionError::LocallyClosed), "{closed:?}");
        client.close().await;
        server.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
    /// Review M7: each `MineOps` frame spawned a job on the space's unbounded queue and the
    /// session read on at once, so a flooding device of mine could fill this daemon's memory while
    /// the space's thread was slow. Here the thread is held up and one device floods.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_flooding_device_queues_only_so_many_space_jobs_and_another_still_gets_through() {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-mine-flood-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let d = Daemon::new(Config::new(dir.clone())).unwrap();
        let (release, held) = std::sync::mpsc::channel::<()>();
        let blocker = d.mine.clone();
        let stuck = tokio::spawn(async move {
            blocker
                .run(move |_| {
                    let _ = held.recv();
                })
                .await
        });
        while d.mine.queued() > 0 {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        let scope = "ab".repeat(32);
        let author = pk_hex(&SecretKey::generate().public());
        let flood = pk_hex(&SecretKey::generate().public());
        for _ in 0..1000 {
            d.on_mine_ops(&flood, scope.clone(), author.clone(), Vec::new(), None);
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        let queued = d.mine.queued();
        assert!(queued <= MINE_OPS_PER_PEER, "{queued} jobs of one device wait for the space");
        let quiet = pk_hex(&SecretKey::generate().public());
        d.on_mine_ops(&quiet, scope.clone(), author.clone(), Vec::new(), None);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(d.mine.queued(), queued + 1, "another device still gets through");
        release.send(()).unwrap();
        stuck.await.unwrap().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while d.mine.queued() > 0 {
            assert!(Instant::now() < deadline, "the queue drains");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        d.shutdown().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
