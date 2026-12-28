//! Forwarding between a person's devices (plan §7.5): a request the entry device's core sends to
//! one of the person's other devices, served by that device's core and streamed back.
//!
//! ```text
//! entry core --unix socket--> entry daemon ==forward ALPN==> target daemon --unix socket--> target core
//!            forward.open                  one QUIC stream                  forward.serve / .accept
//! ```
//!
//! - **The ALPN** `claudio-mesh/forward/1` is admitted like the device one: the dialler shows its
//!   certificate first and the acceptor answers only once it is a device of its own person, for the
//!   key the handshake proved, not revoked. A revocation closes the device's forwarding connections.
//! - **One QUIC stream per request**, carrying tunnel frames (below): the request (`REQ`), its body
//!   or its WebSocket messages, then the answer's head, body or messages.
//! - **Who asks.** The target daemon hands its core the request together with a claim, `from:
//!   {person, device, deviceName}`, in the answer to `forward.accept` on the daemon's own Unix
//!   socket: a socket only this user reaches, which the core dialled itself. Nothing on the wire
//!   can carry the claim, and every request header outside [`REQUEST_HEADERS`] is dropped, so no
//!   header from the network can pass for it.
//!
//! Tunnel frames are `[kind: u8][length: u32 big-endian][payload]`, the same on the QUIC stream and
//! on the core's socket, so a daemon relays them as they are once it checked them.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Result, bail};
use iroh::endpoint::{Connection, RecvStream, SendStream};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{Notify, OwnedSemaphorePermit, mpsc};

use crate::capacity::Capacity;
use crate::daemon::{Daemon, RpcError, endpoint_addr};
use crate::keys::{pk_from_hex, pk_hex};
use crate::wire::{self, Ctl, DeviceKind, MAX_UNADMITTED_FRAME, close};

pub const FORWARD_ALPN: &[u8] = b"claudio-mesh/forward/1";

/// Tunnel frame kinds.
pub mod kind {
    /// The request: JSON [`super::Request`]. Only on the QUIC stream; the core sends it as `forward.open`'s params
    pub const REQ: u8 = 1;
    /// The answer's head: JSON [`super::Head`]
    pub const HEAD: u8 = 2;
    /// A piece of a body
    pub const DATA: u8 = 3;
    /// The end of a body
    pub const END: u8 = 4;
    /// The request failed: JSON `{reason, message}`; it ends the answer
    pub const ERROR: u8 = 5;
    pub const WS_TEXT: u8 = 6;
    pub const WS_BINARY: u8 = 7;
    /// JSON `{code, reason}`
    pub const WS_CLOSE: u8 = 8;
}

/// A request, a head, an error or a close: small JSON.
pub const MAX_META: usize = 64 << 10;
/// One piece of a body or one WebSocket message.
pub const MAX_DATA: usize = 1 << 20;
/// A request body larger than this is refused (`too-large`); `--forward-max-body` changes it.
pub const DEFAULT_MAX_BODY: u64 = 64 << 20;
/// Forwarding over a relay path (plan §7.6d): n0's public relays carried about 120 KiB/s per pair of
/// devices, both ways together, and a transfer at that rate held the heartbeat back for seconds. A
/// body is paced to half that by default, `--relay-forward-rate` changes it (a relay of the owner's
/// own carries far more), and 0 leaves it unpaced.
pub const DEFAULT_RELAY_RATE: u64 = 64 << 10;
/// The largest body forwarded on a relay path; past it the request is refused with
/// `too-large-for-relay` rather than sent for minutes. `--relay-max-body` changes it.
pub const DEFAULT_RELAY_MAX_BODY: u64 = 4 << 20;
/// The reason a body over the relay's limit is refused with
pub const TOO_LARGE_FOR_RELAY: &str = "too-large-for-relay";
/// The reason an answer ends with when the connection to the device was lost on its way: the entry
/// core may ask a GET again once, and otherwise tells the person the device could not be reached
pub const CONNECTION_LOST: &str = "connection-lost";
/// A paced body goes out in pieces of at most this, so control frames slip in between
const PACED_PIECE: usize = 16 << 10;
/// Requests waiting for the target's core to take them; past this the next is refused (`busy`).
pub const MAX_PENDING: usize = 64;
/// How long the target's core has to take a request before it is refused (`not-serving`).
pub const ACCEPT_WITHIN: Duration = Duration::from_secs(5);
/// After one side of a WebSocket closed, how long the other has to close too.
const CLOSE_GRACE: Duration = Duration::from_secs(2);
/// Frames queued towards one side; a side that does not read holds the other back, never grows this.
const QUEUE: usize = 16;
/// The QUIC error code of a stream given up (the core left, or a frame broke the rules).
const RESET: u32 = 1;

pub const METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];

/// Paths never forwarded: one hop only. A forwarded request reaches no route that forwards again
/// (Servers' gateway and links, and the forwarding routes under `/api/forward`).
pub const ONE_HOP: &[&str] = &["/api/servers", "/api/server-links", "/api/forward"];

/// The request headers that reach the target's core; every other one is dropped (no credential,
/// cookie, origin or host from the entry side, and nothing that could pass for the claim).
pub const REQUEST_HEADERS: &[&str] = &[
    "accept",
    "accept-language",
    "cache-control",
    "content-type",
    "if-match",
    "if-modified-since",
    "if-none-match",
    "last-event-id",
    "range",
    "sec-websocket-protocol",
];

/// The answer headers that reach the entry core; no cookie, and no length (the body is streamed).
pub const RESPONSE_HEADERS: &[&str] = &[
    "accept-ranges",
    "cache-control",
    "content-disposition",
    "content-language",
    "content-range",
    "content-type",
    "etag",
    "last-modified",
    "location",
    "retry-after",
    "sec-websocket-protocol",
    "vary",
    "x-accel-buffering",
];

const MAX_HEADERS: usize = 64;
const MAX_HEADER_VALUE: usize = 8 << 10;
const MAX_PATH: usize = 4096;

// ---- frames ------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub kind: u8,
    pub body: Vec<u8>,
}

impl Frame {
    pub fn json<T: Serialize>(kind: u8, v: &T) -> Frame {
        Frame { kind, body: serde_json::to_vec(v).unwrap_or_default() }
    }

    pub fn error(reason: &str, message: &str) -> Frame {
        Frame::json(kind::ERROR, &json!({"reason": reason, "message": message}))
    }
}

fn max_len(k: u8) -> Option<usize> {
    match k {
        kind::REQ | kind::HEAD | kind::ERROR | kind::WS_CLOSE => Some(MAX_META),
        kind::DATA | kind::WS_TEXT | kind::WS_BINARY => Some(MAX_DATA),
        kind::END => Some(0),
        _ => None,
    }
}

/// The next frame, or `None` when the stream ended between two frames. The buffer grows with the
/// bytes that arrive, never from the announced length alone.
pub async fn read_frame<R: AsyncRead + Unpin>(r: &mut R) -> Result<Option<Frame>> {
    let mut k = [0u8; 1];
    if r.read(&mut k).await? == 0 {
        return Ok(None);
    }
    let mut len = [0u8; 4];
    r.read_exact(&mut len).await?;
    let len = u32::from_be_bytes(len) as usize;
    let Some(max) = max_len(k[0]) else { bail!("a frame of unknown kind {}", k[0]) };
    if len > max {
        bail!("a frame of kind {} and {len} bytes, at most {max}", k[0]);
    }
    let mut body = Vec::with_capacity(len.min(64 << 10));
    (&mut *r).take(len as u64).read_to_end(&mut body).await?;
    if body.len() < len {
        bail!("the stream ended inside a frame");
    }
    Ok(Some(Frame { kind: k[0], body }))
}

pub async fn write_frame<W: AsyncWrite + Unpin>(w: &mut W, f: &Frame) -> Result<()> {
    let mut buf = Vec::with_capacity(f.body.len() + 5);
    buf.push(f.kind);
    buf.extend_from_slice(&(f.body.len() as u32).to_be_bytes());
    buf.extend_from_slice(&f.body);
    w.write_all(&buf).await?;
    Ok(())
}

// ---- what a request is -------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Http,
    /// A WebSocket (the terminal's): a `GET` the target's core upgrades with a `101` head
    Ws,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub kind: Kind,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// The API version the entry device's web speaks: the target's core must answer it
    #[serde(default)]
    pub api_version: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Head {
    pub status: u16,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
}

/// The API versions a core answers correctly (`API_VERSION_MIN..=API_VERSION`, docs/servers.md).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApiRange {
    pub current: u32,
    pub min: u32,
}

impl ApiRange {
    /// Whether a web that speaks `v` can drive a core of this range; the message says which side
    /// needs an update.
    pub fn check(&self, v: u32) -> Result<(), String> {
        if v > self.current {
            Err(format!(
                "the device's core answers API versions {} to {}, older than the {v} asked: update that device",
                self.min, self.current
            ))
        } else if v < self.min {
            Err(format!(
                "the device's core answers API versions {} to {}, newer than the {v} asked: update this device",
                self.min, self.current
            ))
        } else {
            Ok(())
        }
    }
}

/// `forward.open`'s params: the device, then the request.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenParams {
    pub device: String,
    pub kind: Kind,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub api_version: Option<u32>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServeParams {
    pub api_version: ApiRange,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptParams {
    pub id: String,
}

/// Why a path is not forwarded, or `Ok`. The gateway's rules (spike S1b): under `/api/`, no dot
/// segment, empty segment, backslash, control character, or encoded slash, backslash, dot or NUL,
/// and nothing under [`ONE_HOP`].
pub fn check_path(path: &str) -> Result<(), String> {
    if path.len() > MAX_PATH {
        return Err(format!("a path of at most {MAX_PATH} bytes"));
    }
    let (p, q) = path.split_once('?').unwrap_or((path, ""));
    if !p.starts_with("/api/") {
        return Err("only paths under /api/ are forwarded".into());
    }
    if path.bytes().any(|b| b < 0x21 || b == 0x7f || b == b'#') {
        return Err("a control character, space or fragment in the path".into());
    }
    if p.contains('\\') || p.contains("//") {
        return Err("a backslash or an empty segment in the path".into());
    }
    let lower = p.to_ascii_lowercase();
    if ["%2f", "%5c", "%2e", "%00"].iter().any(|e| lower.contains(e)) || q.contains("%00") {
        return Err("an encoded slash, backslash, dot or NUL in the path".into());
    }
    if p.split('/').any(|s| s == "." || s == "..") {
        return Err("a dot segment in the path".into());
    }
    if ONE_HOP.iter().any(|h| p == *h || p.starts_with(&format!("{h}/"))) {
        return Err("one hop only: this path forwards again".into());
    }
    Ok(())
}

pub fn check_request(method: &str, k: Kind, path: &str) -> Result<(), String> {
    if !METHODS.contains(&method) {
        return Err(format!("the method {method} is not forwarded"));
    }
    if k == Kind::Ws && method != "GET" {
        return Err("a WebSocket opens with GET".into());
    }
    check_path(path)
}

/// The headers of `h` that `allowed` names, lowercased, without line breaks or NULs.
pub fn keep_headers(h: &BTreeMap<String, String>, allowed: &[&str]) -> BTreeMap<String, String> {
    h.iter()
        .filter_map(|(k, v)| {
            let k = k.to_ascii_lowercase();
            let clean = v.len() <= MAX_HEADER_VALUE && !v.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0);
            (allowed.contains(&k.as_str()) && clean).then(|| (k, v.clone()))
        })
        .take(MAX_HEADERS)
        .collect()
}

/// An error frame from the other side, kept to a known shape: a short reason and a bounded message.
fn sanitize_error(f: &Frame) -> Frame {
    let v: Value = serde_json::from_slice(&f.body).unwrap_or(Value::Null);
    let reason = v["reason"]
        .as_str()
        .filter(|r| !r.is_empty() && r.len() <= 40 && r.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'))
        .unwrap_or("forward-failed");
    let message: String =
        v["message"].as_str().unwrap_or("the forwarded request failed").chars().take(1000).collect();
    Frame::error(reason, &message)
}

// ---- the daemon's state ------------------------------------------------------------------

/// The latest status one of my other devices sent with its heartbeat.
#[derive(Clone, Debug, Default)]
pub struct PeerStatus {
    pub api: Option<ApiRange>,
    pub capacity: Option<Capacity>,
    pub kind: Option<DeviceKind>,
}

/// Who asked: the device the handshake proved and its admission checked, and its person.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub person: String,
    pub device: String,
    pub device_name: String,
}

struct Serving {
    conn: u64,
    api: ApiRange,
    tx: mpsc::UnboundedSender<String>,
}

pub struct Incoming {
    pub claim: Claim,
    pub req: Request,
    pub send: SendStream,
    pub recv: RecvStream,
    pub path: Path,
}

/// Paces what one daemon sends to one device over a relay: a byte budget of `rate` a second, shared
/// by every forwarded stream to it. Each send waits for its turn on a virtual clock, so a burst
/// goes out at the rate, and an idle pacer lets the next piece go at once.
pub struct Pacer {
    rate: u64,
    next: Mutex<tokio::time::Instant>,
}

impl Pacer {
    pub fn new(rate: u64) -> Self {
        Pacer { rate: rate.max(1), next: Mutex::new(tokio::time::Instant::now()) }
    }

    /// Waits until `n` more bytes may go.
    pub async fn take(&self, n: usize) {
        let start = {
            let mut next = self.next.lock().unwrap();
            let start = (*next).max(tokio::time::Instant::now());
            *next = start + Duration::from_secs_f64(n as f64 / self.rate as f64);
            start
        };
        tokio::time::sleep_until(start).await;
    }
}

/// The relay's rules for one forwarded request, as both daemons apply them on their side.
#[derive(Clone, Default)]
pub struct Path {
    /// The request goes through a relay
    pub relayed: bool,
    /// What paces the bytes sent to the device; `None` off a relay or when pacing is off
    pub pacer: Option<Arc<Pacer>>,
}

/// Every lock here is a leaf: nothing else is locked while one of them is held.
pub struct Forwarding {
    pub max_body: u64,
    /// Pacing on a relay path, in bytes a second (0: none)
    pub relay_rate: u64,
    /// The largest body forwarded on a relay path
    pub relay_max_body: u64,
    pacers: Mutex<HashMap<String, Arc<Pacer>>>,
    /// The forwarding connection to each of my devices, dialled on first use
    out: Mutex<HashMap<String, Connection>>,
    /// Admitted forwarding connections from my devices, closed when one is revoked
    inbound: Mutex<HashMap<String, Vec<Connection>>>,
    /// The core serving forwarded requests here: its API range, and where to announce them
    serving: Mutex<Option<Serving>>,
    pending: Mutex<HashMap<String, Incoming>>,
    next: AtomicU64,
    capacity: Mutex<Option<Capacity>>,
    /// This device's kind, as its core said it (`presence.setKind`)
    kind: Mutex<Option<DeviceKind>>,
    /// Bumped whenever this device's status changes, so each session sends it once more
    seq: AtomicU64,
    peers: Mutex<HashMap<String, PeerStatus>>,
}

impl Forwarding {
    pub fn new(max_body: u64) -> Self {
        Forwarding {
            max_body,
            relay_rate: DEFAULT_RELAY_RATE,
            relay_max_body: DEFAULT_RELAY_MAX_BODY.min(max_body),
            pacers: Mutex::new(HashMap::new()),
            out: Mutex::new(HashMap::new()),
            inbound: Mutex::new(HashMap::new()),
            serving: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
            capacity: Mutex::new(None),
            kind: Mutex::new(None),
            seq: AtomicU64::new(1),
            peers: Mutex::new(HashMap::new()),
        }
    }

    pub fn relay_limits(mut self, rate: u64, max_body: u64) -> Self {
        self.relay_rate = rate;
        self.relay_max_body = max_body;
        self
    }

    /// The rules for a request to or from `device` on `conn`.
    pub fn path(&self, d: &Daemon, device: &str, conn: &Connection) -> Path {
        let relayed = d.relayed(conn);
        let pacer = (relayed && self.relay_rate > 0).then(|| {
            let mut pacers = self.pacers.lock().unwrap();
            pacers.entry(device.to_string()).or_insert_with(|| Arc::new(Pacer::new(self.relay_rate))).clone()
        });
        Path { relayed, pacer }
    }

    /// The body limit of a request on `path`, and the reason a body over it is refused with.
    pub fn body_limit(&self, path: &Path) -> (u64, &'static str) {
        if path.relayed && self.relay_max_body < self.max_body {
            (self.relay_max_body, TOO_LARGE_FOR_RELAY)
        } else {
            (self.max_body, "too-large")
        }
    }

    /// Datagrams received from `device` on the forwarding connections with it, both directions.
    pub fn received_from(&self, device: &str) -> u64 {
        let out = self.out.lock().unwrap().get(device).map_or(0, |c| c.stats().udp_rx.datagrams);
        let inbound: u64 = self
            .inbound
            .lock()
            .unwrap()
            .get(device)
            .map_or(0, |cs| cs.iter().map(|c| c.stats().udp_rx.datagrams).sum());
        out.saturating_add(inbound)
    }

    pub fn seq(&self) -> u64 {
        self.seq.load(Ordering::Relaxed)
    }

    /// The `Status` frame for my other devices: what my core reported.
    pub fn status_frame(&self) -> Ctl {
        let api = self.serving.lock().unwrap().as_ref().map(|s| s.api);
        let capacity = self.capacity.lock().unwrap().clone();
        let kind = *self.kind.lock().unwrap();
        // The space's announcement is the daemon's to fill in (`Daemon::status_frame`)
        Ctl::Status { api, capacity, kind, mine: None }
    }

    /// This device's kind, sent to my other devices with the next heartbeat when it changed.
    pub fn set_kind(&self, kind: DeviceKind) {
        let mut k = self.kind.lock().unwrap();
        if *k != Some(kind) {
            *k = Some(kind);
            self.seq.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn report_capacity(&self, c: Capacity) {
        *self.capacity.lock().unwrap() = Some(c);
        self.seq.fetch_add(1, Ordering::Relaxed);
    }

    pub fn set_peer_status(&self, device: &str, s: PeerStatus) {
        let capacity = s.capacity.filter(Capacity::plausible);
        self.peers.lock().unwrap().insert(device.to_string(), PeerStatus { capacity, ..s });
    }

    pub fn peer_status(&self, device: &str) -> PeerStatus {
        self.peers.lock().unwrap().get(device).cloned().unwrap_or_default()
    }

    /// The core serves forwarded requests on connection `conn`; a newer call replaces an older one.
    pub fn serve(&self, conn: u64, api: ApiRange, tx: mpsc::UnboundedSender<String>) {
        *self.serving.lock().unwrap() = Some(Serving { conn, api, tx });
        self.seq.fetch_add(1, Ordering::Relaxed);
    }

    /// The serving connection closed: requests are refused until the core serves again.
    pub fn unserve(&self, conn: u64) {
        let mut s = self.serving.lock().unwrap();
        if s.as_ref().is_some_and(|s| s.conn == conn) {
            *s = None;
            drop(s);
            self.seq.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn take(&self, id: &str) -> Option<Incoming> {
        self.pending.lock().unwrap().remove(id)
    }

    /// The device went offline: its forwarding connection is dropped, and dialled again when needed.
    pub fn device_offline(&self, device: &str) {
        if let Some(c) = self.out.lock().unwrap().remove(device) {
            c.close(close::SHUTDOWN.into(), b"offline");
        }
    }

    /// The device was revoked: every forwarding connection with it ends now.
    pub fn device_revoked(&self, device: &str) {
        if let Some(c) = self.out.lock().unwrap().remove(device) {
            c.close(close::REVOKED.into(), b"revoked");
        }
        for c in self.inbound.lock().unwrap().remove(device).unwrap_or_default() {
            c.close(close::REVOKED.into(), b"revoked");
        }
    }

    /// This device was revoked: no forwarding at all from now on.
    pub fn all_revoked(&self) {
        for (_, c) in self.out.lock().unwrap().drain() {
            c.close(close::REVOKED.into(), b"revoked");
        }
        for (_, cs) in self.inbound.lock().unwrap().drain() {
            for c in cs {
                c.close(close::REVOKED.into(), b"revoked");
            }
        }
    }
}

// ---- the entry side: forward.open -------------------------------------------------------

pub struct Opened {
    pub name: String,
    pub kind: Kind,
    pub send: SendStream,
    pub recv: RecvStream,
    pub path: Path,
}

/// Checks a request, opens a stream to the device and sends it. Everything that can be answered
/// before the device is reached is answered here, at once: a device that is off is never waited on.
pub async fn open(d: &Arc<Daemon>, p: OpenParams) -> Result<Opened, RpcError> {
    check_request(&p.method, p.kind, &p.path).map_err(|m| RpcError::app("bad-path", m))?;
    let name = d.forward_target(&p.device)?;
    if let (Some(v), Some(range)) = (p.api_version, d.fwd.peer_status(&p.device).api) {
        range.check(v).map_err(|m| RpcError::app("version-mismatch", m))?;
    }
    let req = Request {
        kind: p.kind,
        method: p.method,
        path: p.path,
        headers: keep_headers(&p.headers, REQUEST_HEADERS),
        api_version: p.api_version,
    };
    // A pooled connection may have died with the device's last run: one fresh dial is worth trying
    let mut fresh = false;
    loop {
        let conn = connection(d, &p.device, fresh).await?;
        match conn.open_bi().await {
            Ok((mut send, recv)) => {
                write_frame(&mut send, &Frame::json(kind::REQ, &req))
                    .await
                    .map_err(|e| RpcError::app("forward-failed", format!("{e:#}")))?;
                let path = d.fwd.path(d, &p.device, &conn);
                return Ok(Opened { name, kind: p.kind, send, recv, path });
            }
            Err(e) if fresh => {
                return Err(RpcError::app("device-offline", format!("the device did not answer: {e}")));
            }
            Err(_) => {
                d.fwd.out.lock().unwrap().remove(&p.device);
                fresh = true;
            }
        }
    }
}

/// The forwarding connection to `device`: the pooled one, else a new one, admitted both ways.
async fn connection(d: &Arc<Daemon>, device: &str, fresh: bool) -> Result<Connection, RpcError> {
    if !fresh
        && let Some(c) = d.fwd.out.lock().unwrap().get(device).filter(|c| c.close_reason().is_none()).cloned()
    {
        return Ok(c);
    }
    let offline = |m: String| RpcError::app("device-offline", m);
    let ep = d.endpoint().ok_or_else(|| RpcError::app("not-enrolled", "no endpoint"))?;
    let pk = pk_from_hex(device).map_err(|e| RpcError::params(e.to_string()))?;
    let mine = d.my_cert().ok_or_else(|| RpcError::app("not-enrolled", "this device is not enrolled"))?;
    let conn = tokio::time::timeout(
        Duration::from_secs(3),
        ep.connect(endpoint_addr(&pk, &d.known(device)), FORWARD_ALPN),
    )
    .await
    .map_err(|_| offline("the device did not answer".into()))?
    .map_err(|e| offline(format!("the device did not answer: {e}")))?;
    let admitted = async {
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write_frame(&mut send, &Ctl::Hello { cert: mine }).await?;
        let reply = tokio::time::timeout(
            Duration::from_secs(5),
            wire::read_frame_max::<Ctl, _>(&mut recv, MAX_UNADMITTED_FRAME),
        )
        .await??;
        let Ctl::Hello { cert } = reply else { bail!("expected a hello") };
        d.admit(device, &cert)?;
        Ok::<_, anyhow::Error>((send, recv))
    }
    .await;
    let control = match admitted {
        Ok(c) => c,
        Err(e) => {
            conn.close(close::REFUSED.into(), b"refused");
            return Err(offline(format!("the device refused the forwarding connection: {e:#}")));
        }
    };
    // The control stream stays open for the connection's life; requests go on streams of their own
    let keep = conn.clone();
    tokio::spawn(async move {
        let _control = control;
        keep.closed().await;
    });
    let mut out = d.fwd.out.lock().unwrap();
    if let Some(other) = out.get(device).filter(|c| c.close_reason().is_none()).cloned() {
        // Another request dialled at the same time and won: one connection per device. The one
        // pooled is never replaced while it lives (a fresh dial only follows a pooled connection
        // that died): closing it would cut every request in flight on it
        conn.close(close::DUPLICATE.into(), b"duplicate");
        return Ok(other);
    }
    out.insert(device.to_string(), conn.clone());
    Ok(conn)
}

// ---- the target side ---------------------------------------------------------------------

/// A forwarding connection from one of my devices: admission first, then a stream per request.
pub async fn accept(d: Arc<Daemon>, conn: Connection, permit: OwnedSemaphorePermit) {
    let remote = pk_hex(&conn.remote_id());
    let r = async {
        let (send, mut recv) = tokio::time::timeout(Duration::from_secs(5), conn.accept_bi()).await??;
        let hello: Ctl = tokio::time::timeout(
            Duration::from_secs(5),
            wire::read_frame_max(&mut recv, MAX_UNADMITTED_FRAME),
        )
        .await??;
        let Ctl::Hello { cert } = hello else { bail!("expected a hello") };
        d.admit(&remote, &cert)?;
        Ok::<_, anyhow::Error>((send, recv))
    }
    .await;
    drop(permit);
    let (mut send, recv) = match r {
        Ok(x) => x,
        Err(e) => {
            // Nothing was sent: a refused dialler gets a close and no application byte
            conn.close(close::REFUSED.into(), b"refused");
            eprintln!("claudio-mesh: refused forwarding from {}: {e:#}", &remote[..8]);
            return;
        }
    };
    let Some(mine) = d.my_cert() else { return };
    d.fwd.inbound.lock().unwrap().entry(remote.clone()).or_default().push(conn.clone());
    // A revocation that arrived between the admission and the registration: its sweep may have
    // missed this connection, so the list is read again now that it is registered
    if d.is_revoked(&remote) || wire::write_frame(&mut send, &Ctl::Hello { cert: mine }).await.is_err() {
        conn.close(close::REVOKED.into(), b"revoked");
    } else {
        let _control = (send, recv);
        while let Ok((s, r)) = conn.accept_bi().await {
            let path = d.fwd.path(&d, &remote, &conn);
            tokio::spawn(target_stream(d.clone(), remote.clone(), s, r, path));
        }
    }
    if let Some(list) = d.fwd.inbound.lock().unwrap().get_mut(&remote) {
        list.retain(|c| c.stable_id() != conn.stable_id());
    }
}

async fn refuse(mut send: SendStream, reason: &str, message: &str) {
    let _ = write_frame(&mut send, &Frame::error(reason, message)).await;
    let _ = send.finish();
    let _ = tokio::time::timeout(Duration::from_secs(5), send.stopped()).await;
}

/// One forwarded request: checked, then announced to the core, which has [`ACCEPT_WITHIN`] to take it.
async fn target_stream(
    d: Arc<Daemon>,
    device: String,
    mut send: SendStream,
    mut recv: RecvStream,
    path: Path,
) {
    let first = tokio::time::timeout(Duration::from_secs(5), read_frame(&mut recv)).await;
    let req: Request = match first {
        Ok(Ok(Some(f))) if f.kind == kind::REQ => match serde_json::from_slice(&f.body) {
            Ok(r) => r,
            Err(e) => return refuse(send, "bad-params", &format!("not a request: {e}")).await,
        },
        _ => {
            let _ = send.reset(RESET.into());
            return;
        }
    };
    let Some(claim) = d.forward_claim(&device) else {
        return refuse(send, "refused", "this device is not admitted here").await;
    };
    if let Err(m) = check_request(&req.method, req.kind, &req.path) {
        return refuse(send, "bad-path", &m).await;
    }
    let req = Request { headers: keep_headers(&req.headers, REQUEST_HEADERS), ..req };
    let serving = d.fwd.serving.lock().unwrap().as_ref().map(|s| (s.api, s.tx.clone()));
    let Some((api, tx)) = serving else {
        return refuse(send, "not-serving", "the device's core does not serve forwarded requests").await;
    };
    if let Some(v) = req.api_version
        && let Err(m) = api.check(v)
    {
        return refuse(send, "version-mismatch", &m).await;
    }
    let id = format!("f{}", d.fwd.next.fetch_add(1, Ordering::Relaxed));
    let full = {
        let mut pending = d.fwd.pending.lock().unwrap();
        if pending.len() >= MAX_PENDING {
            Some(send)
        } else {
            pending.insert(id.clone(), Incoming { claim, req, send, recv, path });
            None
        }
    };
    if let Some(send) = full {
        return refuse(send, "busy", "too many forwarded requests wait for the core").await;
    }
    let note = json!({"jsonrpc": "2.0", "method": "forward.incoming", "params": {"id": id}}).to_string();
    if tx.send(note).is_err() {
        if let Some(i) = d.fwd.take(&id) {
            refuse(i.send, "not-serving", "the device's core does not serve forwarded requests").await;
        }
        return;
    }
    tokio::time::sleep(ACCEPT_WITHIN).await;
    if let Some(i) = d.fwd.take(&id) {
        refuse(i.send, "not-serving", "the device's core did not take the request").await;
    }
}

/// What `forward.accept` answers the core before the tunnel starts: the claim and the request.
pub fn accepted_json(i: &Incoming) -> Value {
    json!({
        "from": i.claim,
        "kind": i.req.kind,
        "method": i.req.method,
        "path": i.req.path,
        "headers": i.req.headers,
        "via": via(&i.path),
    })
}

/// How a forwarded request travels, as the cores are told: `relay` is slow (plan §7.6d).
pub fn via(path: &Path) -> &'static str {
    if path.relayed { "relay" } else { "direct" }
}

// ---- the relay ---------------------------------------------------------------------------

/// Where frames go: a task writing whole frames from a queue, so a reader given up mid-frame never
/// leaves a torn one behind. `kill` gives the destination up instead of ending it cleanly.
pub struct Sink {
    tx: Option<mpsc::Sender<Frame>>,
    kill: Arc<Notify>,
}

impl Sink {
    async fn send(&self, f: Frame) -> bool {
        match &self.tx {
            Some(tx) => tx.send(f).await.is_ok(),
            None => false,
        }
    }

    /// Ends it cleanly once what is queued is written
    fn end(&mut self) {
        self.tx = None;
    }

    fn kill(&mut self) {
        self.tx = None;
        // A permit is kept when the writer is not waiting yet, so a kill is never missed
        self.kill.notify_one();
    }
}

/// A frame written at the pacer's rate: a body piece cut into [`PACED_PIECE`]s, each waiting its
/// turn, so the device's control frames are never queued behind a megabyte on a relay.
async fn write_paced<W: AsyncWrite + Unpin>(w: &mut W, f: &Frame, pace: Option<&Pacer>) -> Result<()> {
    let Some(p) = pace else { return write_frame(w, f).await };
    if f.kind == kind::DATA && f.body.len() > PACED_PIECE {
        for piece in f.body.chunks(PACED_PIECE) {
            p.take(piece.len() + 5).await;
            write_frame(w, &Frame { kind: kind::DATA, body: piece.to_vec() }).await?;
        }
        return Ok(());
    }
    p.take(f.body.len() + 5).await;
    write_frame(w, f).await
}

fn sink<W, K, E, F>(mut w: W, pace: Option<Arc<Pacer>>, on_kill: K, on_end: E) -> Sink
where
    W: AsyncWrite + Unpin + Send + 'static,
    K: FnOnce(&mut W) + Send + 'static,
    E: FnOnce(W) -> F + Send + 'static,
    F: Future<Output = ()> + Send,
{
    let (tx, mut rx) = mpsc::channel::<Frame>(QUEUE);
    let kill = Arc::new(Notify::new());
    let killed = kill.clone();
    tokio::spawn(async move {
        loop {
            let next = tokio::select! {
                biased;
                _ = killed.notified() => {
                    on_kill(&mut w);
                    return;
                }
                f = rx.recv() => f,
            };
            let Some(f) = next else { break };
            let written = tokio::select! {
                biased;
                _ = killed.notified() => {
                    on_kill(&mut w);
                    return;
                }
                r = write_paced(&mut w, &f, pace.as_deref()) => r.is_ok(),
            };
            if !written {
                return;
            }
        }
        on_end(w).await;
    });
    Sink { tx: Some(tx), kill }
}

/// The QUIC side of a tunnel, paced on a relay path.
pub fn quic_sink(send: SendStream, pace: Option<Arc<Pacer>>) -> Sink {
    sink(
        send,
        pace,
        |s: &mut SendStream| {
            let _ = s.reset(RESET.into());
        },
        |mut s: SendStream| async move {
            let _ = s.finish();
            // The peer reads what is buffered before the stream is dropped
            let _ = tokio::time::timeout(Duration::from_secs(10), s.stopped()).await;
        },
    )
}

pub fn unix_sink<W: AsyncWrite + Unpin + Send + 'static>(w: W) -> Sink {
    sink(
        w,
        None,
        |_| {},
        |mut w: W| async move {
            let _ = w.shutdown().await;
        },
    )
}

#[derive(Debug)]
enum End {
    /// The side ended where it may
    Done,
    /// The side closed or failed before its end
    Gone(String),
    /// The QUIC connection the side came over was lost (closed, timed out, reset) before its end
    Lost(String),
    /// The side sent a frame against the rules
    Bad(&'static str, String),
}

/// A failed read: `Lost` when the connection under the stream went away, else `Gone`.
fn read_failed(e: &anyhow::Error) -> End {
    let lost = e.chain().any(|c| {
        c.downcast_ref::<std::io::Error>().is_some_and(|io| io.kind() == std::io::ErrorKind::NotConnected)
    });
    if lost { End::Lost(format!("{e:#}")) } else { End::Gone(format!("{e:#}")) }
}

/// The request side: a body then its end, or WebSocket messages up to a close.
async fn pump_request<R: AsyncRead + Unpin>(
    src: &mut R,
    dst: &Sink,
    k: Kind,
    (max_body, too_large): (u64, &'static str),
) -> End {
    let mut body: u64 = 0;
    let mut ended = false;
    loop {
        let f = match read_frame(src).await {
            Ok(Some(f)) => f,
            Ok(None) if ended => return End::Done,
            Ok(None) => return End::Gone("the request ended before its end".into()),
            Err(e) => return read_failed(&e),
        };
        if ended {
            return End::Bad("bad-frame", "a frame after the request's end".into());
        }
        match (k, f.kind) {
            (Kind::Http, kind::DATA) => {
                body += f.body.len() as u64;
                if body > max_body {
                    let over = if too_large == TOO_LARGE_FOR_RELAY { " the relay's limit of" } else { "" };
                    return End::Bad(too_large, format!("the request body is over{over} {max_body} bytes"));
                }
            }
            (Kind::Http, kind::END) => ended = true,
            (Kind::Ws, kind::WS_TEXT | kind::WS_BINARY) => {}
            (Kind::Ws, kind::WS_CLOSE) => {
                return if dst.send(f).await {
                    End::Done
                } else {
                    End::Gone("the other side is gone".into())
                };
            }
            _ => return End::Bad("bad-frame", format!("a frame of kind {} in a request", f.kind)),
        }
        if !dst.send(f).await {
            return End::Gone("the other side is gone".into());
        }
    }
}

/// The answer side: a head (headers kept to [`RESPONSE_HEADERS`]), then a body and its end, or,
/// after a `101`, WebSocket messages up to a close. An error frame ends it anywhere.
///
/// `limit`: on a relay path, the largest answer body sent, refused with `too-large-for-relay`
/// before the head when its length says so, else when it gets there. An event stream is never cut:
/// it carries small events for as long as it is open.
async fn pump_response<R: AsyncRead + Unpin>(src: &mut R, dst: &Sink, k: Kind, limit: Option<u64>) -> End {
    let gone = |e: String| End::Gone(e);
    let too_large = |max: u64| {
        End::Bad(TOO_LARGE_FOR_RELAY, format!("the answer is over the relay's limit of {max} bytes"))
    };
    let mut limit = limit;
    let upgraded = match read_frame(src).await {
        Err(e) => return read_failed(&e),
        Ok(None) => return gone("the answer ended before its head".into()),
        Ok(Some(f)) if f.kind == kind::ERROR => {
            return if dst.send(sanitize_error(&f)).await {
                End::Done
            } else {
                gone("the other side is gone".into())
            };
        }
        Ok(Some(f)) if f.kind == kind::HEAD => {
            let Ok(head) = serde_json::from_slice::<Head>(&f.body) else {
                return End::Bad("bad-frame", "a head that is not one".into());
            };
            if !(100..=599).contains(&head.status) || (head.status == 101 && k != Kind::Ws) {
                return End::Bad("bad-frame", format!("a head with status {}", head.status));
            }
            let up = head.status == 101;
            let header = |name: &str| {
                head.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim())
            };
            if up || header("content-type").is_some_and(|t| t.starts_with("text/event-stream")) {
                limit = None;
            }
            if let (Some(max), Some(len)) =
                (limit, header("content-length").and_then(|l| l.parse::<u64>().ok()))
                && len > max
            {
                return too_large(max);
            }
            let head = Head { status: head.status, headers: keep_headers(&head.headers, RESPONSE_HEADERS) };
            if !dst.send(Frame::json(kind::HEAD, &head)).await {
                return gone("the other side is gone".into());
            }
            up
        }
        Ok(Some(f)) => return End::Bad("bad-frame", format!("a frame of kind {} before the head", f.kind)),
    };
    let mut body: u64 = 0;
    loop {
        let f = match read_frame(src).await {
            Ok(Some(f)) => f,
            Ok(None) => return gone("the answer ended before its end".into()),
            Err(e) => return read_failed(&e),
        };
        if let Some(max) = limit
            && f.kind == kind::DATA
        {
            body += f.body.len() as u64;
            if body > max {
                return too_large(max);
            }
        }
        let last = match f.kind {
            kind::DATA if !upgraded => false,
            kind::END if !upgraded => true,
            kind::WS_TEXT | kind::WS_BINARY if upgraded => false,
            kind::WS_CLOSE if upgraded => true,
            kind::ERROR => {
                return if dst.send(sanitize_error(&f)).await {
                    End::Done
                } else {
                    gone("the other side is gone".into())
                };
            }
            other => return End::Bad("bad-frame", format!("a frame of kind {other} in an answer")),
        };
        if !dst.send(f).await {
            return gone("the other side is gone".into());
        }
        if last {
            return End::Done;
        }
    }
}

/// Relays one forwarded request until it is answered, or until one side leaves or breaks the
/// rules. `requester`: the entry daemon (the request comes from its core, the answer from the
/// device); otherwise the target (the request comes from the device, the answer from its core).
#[allow(clippy::too_many_arguments)]
pub async fn relay<A, B>(
    requester: bool,
    k: Kind,
    body_limit: (u64, &'static str),
    answer_limit: Option<u64>,
    req_src: &mut A,
    mut req_dst: Sink,
    resp_src: &mut B,
    mut resp_dst: Sink,
) where
    A: AsyncRead + Unpin + Send,
    B: AsyncRead + Unpin + Send,
{
    let (req_end, resp_end) = {
        let req = pump_request(req_src, &req_dst, k, body_limit);
        let resp = pump_response(resp_src, &resp_dst, k, answer_limit);
        tokio::pin!(req);
        tokio::pin!(resp);
        let mut req_end: Option<End> = None;
        let mut resp_end: Option<End> = None;
        let mut grace: Option<tokio::time::Instant> = None;
        loop {
            tokio::select! {
                e = &mut req, if req_end.is_none() => req_end = Some(e),
                e = &mut resp, if resp_end.is_none() => resp_end = Some(e),
                _ = tokio::time::sleep_until(grace.unwrap_or_else(tokio::time::Instant::now)), if grace.is_some() => break,
            }
            let failed = |e: &Option<End>| matches!(e, Some(End::Gone(_) | End::Lost(_) | End::Bad(..)));
            if failed(&req_end) || failed(&resp_end) {
                break;
            }
            match (&req_end, &resp_end, k) {
                // An answer complete ends a request; a WebSocket closed both ways ends too
                (_, Some(End::Done), Kind::Http) | (Some(End::Done), Some(End::Done), Kind::Ws) => break,
                // The entry core closed its socket before the whole answer came: it left
                (Some(End::Done), None, Kind::Http) if requester => {
                    req_end = Some(End::Gone("the core left".into()));
                    break;
                }
                // A WebSocket closed on one side: the other has a moment to close too
                (Some(End::Done), None, Kind::Ws) | (None, Some(End::Done), Kind::Ws) if grace.is_none() => {
                    grace = Some(tokio::time::Instant::now() + CLOSE_GRACE);
                }
                _ => {}
            }
        }
        (req_end, resp_end)
    };
    match (req_end, resp_end) {
        (Some(End::Bad(reason, message)), _) => {
            // The request side broke the rules: the asker is told, the receiving side given up
            let _ =
                tokio::time::timeout(Duration::from_secs(1), resp_dst.send(Frame::error(reason, &message)))
                    .await;
            req_dst.kill();
            resp_dst.end();
        }
        (Some(End::Gone(_) | End::Lost(_)), _) => {
            // The asker left (the entry core, or the entry daemon's stream was reset): give both up
            req_dst.kill();
            resp_dst.kill();
        }
        (_, Some(End::Bad(reason, message))) => {
            let _ =
                tokio::time::timeout(Duration::from_secs(1), resp_dst.send(Frame::error(reason, &message)))
                    .await;
            req_dst.kill();
            resp_dst.end();
        }
        (_, Some(End::Lost(m))) if requester => {
            // The connection to the device went away under the answer: said as such, so the core
            // can ask a GET again or tell the person the device could not be reached
            let message = format!("the connection to the device was lost before its answer's end: {m}");
            let _ = tokio::time::timeout(
                Duration::from_secs(1),
                resp_dst.send(Frame::error(CONNECTION_LOST, &message)),
            )
            .await;
            req_dst.kill();
            resp_dst.end();
        }
        (_, Some(End::Gone(m) | End::Lost(m))) => {
            // The answer broke off: the asker is told, the request side given up
            let (reason, message) = if requester {
                ("forward-failed", format!("the device's answer broke off: {m}"))
            } else {
                ("target-failed", format!("the device's core left before its answer's end: {m}"))
            };
            let _ =
                tokio::time::timeout(Duration::from_secs(1), resp_dst.send(Frame::error(reason, &message)))
                    .await;
            req_dst.kill();
            resp_dst.end();
        }
        // Answered, or a WebSocket closed (both ways, or one way and the grace ran out)
        _ => {
            req_dst.end();
            resp_dst.end();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_follow_the_gateway_rules_and_forward_one_hop_only() {
        for ok in ["/api/meta", "/api/chats?limit=20", "/api/chats/abc/stream", "/api/events?since=a%20b"] {
            assert!(check_path(ok).is_ok(), "{ok}");
        }
        for bad in [
            "/meta",
            "/api",
            "/api/../secrets",
            "/api/./meta",
            "/api//meta",
            "/api/a\\b",
            "/api/a%2Fb",
            "/api/a%2e%2e/b",
            "/api/a%5cb",
            "/api/a%00",
            "/api/a b",
            "/api/a\nb",
            "/api/meta#x",
            "/api/servers",
            "/api/servers/x/api/meta",
            "/api/server-links/1",
            "/api/forward/abc/api/meta",
        ] {
            assert!(check_path(bad).is_err(), "{bad}");
        }
        assert!(check_path(&format!("/api/{}", "a".repeat(5000))).is_err());
        assert!(check_request("TRACE", Kind::Http, "/api/meta").is_err());
        assert!(check_request("POST", Kind::Ws, "/api/terminal").is_err());
        assert!(check_request("DELETE", Kind::Http, "/api/chats/1").is_ok());
    }

    #[test]
    fn only_allowed_headers_pass_and_none_can_carry_a_credential() {
        let mut h = BTreeMap::new();
        h.insert("Authorization".to_string(), "Bearer owner".to_string());
        h.insert("cookie".to_string(), "s=1".to_string());
        h.insert("x-claudio-device".to_string(), "forged".to_string());
        h.insert("Accept".to_string(), "text/event-stream".to_string());
        h.insert("last-event-id".to_string(), "4990".to_string());
        h.insert("content-type".to_string(), "a\r\nb".to_string());
        let kept = keep_headers(&h, REQUEST_HEADERS);
        assert_eq!(kept.len(), 2, "{kept:?}");
        assert_eq!(kept["accept"], "text/event-stream");
        assert_eq!(kept["last-event-id"], "4990");
        let mut r = BTreeMap::new();
        r.insert("set-cookie".to_string(), "s=1".to_string());
        r.insert("content-length".to_string(), "9".to_string());
        r.insert("Content-Type".to_string(), "text/html".to_string());
        assert_eq!(keep_headers(&r, RESPONSE_HEADERS).into_keys().collect::<Vec<_>>(), vec!["content-type"]);
    }

    #[test]
    fn a_version_outside_the_range_names_the_side_to_update() {
        let r = ApiRange { current: 3, min: 2 };
        assert!(r.check(2).is_ok() && r.check(3).is_ok());
        assert!(r.check(4).unwrap_err().contains("update that device"));
        assert!(r.check(1).unwrap_err().contains("update this device"));
    }

    #[tokio::test]
    async fn frames_round_trip_and_a_length_over_the_cap_is_refused_before_any_body() {
        let (mut a, mut b) = tokio::io::duplex(1 << 16);
        let f = Frame { kind: kind::DATA, body: vec![7; 1000] };
        write_frame(&mut a, &f).await.unwrap();
        write_frame(&mut a, &Frame { kind: kind::END, body: vec![] }).await.unwrap();
        drop(a);
        assert_eq!(read_frame(&mut b).await.unwrap(), Some(f));
        assert_eq!(read_frame(&mut b).await.unwrap().unwrap().kind, kind::END);
        assert_eq!(read_frame(&mut b).await.unwrap(), None);

        let (mut a, mut b) = tokio::io::duplex(64);
        a.write_all(&[kind::HEAD]).await.unwrap();
        a.write_all(&(MAX_DATA as u32).to_be_bytes()).await.unwrap();
        let e = read_frame(&mut b).await.unwrap_err();
        assert!(e.to_string().contains("at most"), "{e}");
        let (mut a, mut b) = tokio::io::duplex(64);
        a.write_all(&[42, 0, 0, 0, 0]).await.unwrap();
        assert!(read_frame(&mut b).await.unwrap_err().to_string().contains("unknown kind"));
    }

    #[test]
    fn an_error_from_the_other_side_keeps_a_known_shape() {
        let f = Frame::json(kind::ERROR, &json!({"reason": "Not A Reason!", "message": "x".repeat(5000)}));
        let v: Value = serde_json::from_slice(&sanitize_error(&f).body).unwrap();
        assert_eq!(v["reason"], "forward-failed");
        assert_eq!(v["message"].as_str().unwrap().len(), 1000);
        let ok = Frame::error("not-serving", "no core");
        assert_eq!(sanitize_error(&ok), ok);
    }
}
