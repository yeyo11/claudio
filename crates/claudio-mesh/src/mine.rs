//! The "My devices" space (docs/plans/my-devices-channel.md, work item W1): a log of the person's
//! own, beside the profile, keyed by repository and carried only between the person's own devices
//! on the device ALPN, after admission. Other people's devices never receive a byte of it.
//!
//! ```text
//! <data dir>/mine/                 0700
//!   <scope id>/                    0700
//!     <device id>.log              0600  that device's ops, frames of [length u32 LE][postcard], appended
//!     <device id>.idx              0600  the author's head, floor, gaps and seq → offset every 1,024 ops
//!   state.json                     0600  the clock, each author's head and floor per scope, the retention
//! ```
//!
//! - **A scope** is one repository: a BLAKE3 keyed hash of the core's share key under the space key
//!   ([`scope_id`]), so neither a file name nor a frame names a repository.
//! - **An op** is signed by the device that wrote it over a domain of its own, and its payload is
//!   sealed with XChaCha20-Poly1305 under the space key, bound to the author, scope and seq. The
//!   payload is one JSON object the core interprets: the daemon never reads it, so a new kind is a
//!   core change and an older daemon stores and forwards what it does not understand.
//! - **One chain per author and scope** (`seq`, `prev`), checked as a run. A device that holds
//!   nothing of an author below someone else's floor takes the first op it is served as an anchor,
//!   on its signature, and checks the chain from there ([`Space::merge`] with `anchor`).
//! - **Head and floor.** For each author the head (highest seq held, and its hash) and the floor
//!   (lowest seq still held) are kept. Clearing or retention drops ops but keeps the head, so a
//!   summary never asks again for what was dropped, and the author's next op chains to that head.
//! - **Nothing is dropped by default.** Retention (by age, by count per scope, by number of scopes)
//!   applies only once the core sets it with `mine.configure`; a stored `null` is off.
//! - **Ops of a revoked device** that a device took before it learned of the revocation are kept,
//!   summarised and served, and left out of reads, so every device shows the same stream whatever
//!   order the revocation and the op arrived in. A device that knows of the revocation asks for and
//!   takes no op of it any more (the daemon refuses it as an unknown author's), so a stolen device
//!   cannot fill the person's disks with ops nobody reads.
//! - **At rest.** No key and no plaintext on disk: the space key lives in memory, derived from the
//!   profile key the core's vault holds.
//!
//! [`Space`] does its own file work, synchronously; the daemon runs it on a thread of its own
//! ([`Handle`]), so no lock is held while a file is read or written and no runtime worker waits on
//! the disk.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, OpenOptions};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow, bail};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::keys::{FORMAT_VERSION, hexb, pk_from_hex, pk_hex, random_bytes, sign, signed_msg, verify};
use crate::profile::{H, ProfileKey, Sealed};
use crate::project::{MAX_FUTURE_MS, hlc::MAX_DRIFT_MS};
use crate::writer::write_atomic;

pub const MINE_DIR: &str = "mine";
const STATE_FILE: &str = "state.json";
/// What a daemon announces in `Ctl::Status.mine`: the version of the space's frames it speaks. 2
/// added the head hash to `MineSummary` and its `last` mark; a daemon speaks the space only with a
/// peer that announced at least its own version (1 was never released)
pub const MINE_VERSION: u8 = 2;
/// BLAKE3's key-derivation context for the space key, from the profile key: never reused elsewhere
const KEY_CONTEXT: &str = "claudio-mesh 2027 mine key v1";
/// BLAKE3's key-derivation context for the key that hashes share keys into scope ids, from the
/// space key: sealing and naming scopes never share a key
const SCOPE_CONTEXT: &str = "claudio-mesh 2027 mine scope v1";
const OP_DOMAIN: &str = "claudio-mesh/mine-op";
const OP_ID_DOMAIN: &str = "claudio-mesh/mine-op-id";
const PAYLOAD_DOMAIN: &str = "claudio-mesh/mine-payload";

/// Protocol bound: one op's sealed payload (the core's text bound, 32 KiB, sits well inside it)
pub const MAX_PAYLOAD: usize = 64 << 10;
/// Protocol bound: a chat id
pub const MAX_CHAT: usize = 256;
/// Paging: ops per `MineOps` answer
pub const PAGE_OPS: usize = 512;
/// Paging: bytes of ops per `MineOps` answer, under the 4 MiB frame cap with room to spare
pub const PAGE_BYTES: usize = 3 << 20;
/// Paging: scopes per `MineSummary` frame; more repositories mean more frames, never an eviction
pub const SUMMARY_SCOPES: usize = 256;
/// A `.idx` mark every this many ops of a log
pub const IDX_EVERY: u64 = 1024;
/// Paging of `mine.read`: the most ops one call returns
pub const MAX_READ: usize = 2048;
/// Paging of `mine.read`: about the most bytes of ops one call returns, so a page of long posts stays
/// far under the core's 8 MiB line (always at least one op)
pub const READ_BYTES: usize = 4 << 20;
/// A frame in a log; an op is a little over [`MAX_PAYLOAD`]
const MAX_LOG_FRAME: usize = 1 << 20;
pub const DAY_MS: u64 = 86_400_000;

pub type SpaceKey = Zeroizing<[u8; 32]>;
/// One scope of a summary: its id and, per author, `(device, floor, head, head hash)`
pub type ScopeRanges = (String, Vec<(String, u64, u64, String)>);
/// Per scope, per author: the lowest seq a retention keeps (`u64::MAX`: none)
type Cuts = BTreeMap<String, BTreeMap<String, u64>>;

/// The space key: every device that holds the profile key derives the same one, with no new handover.
pub fn space_key(profile: &ProfileKey) -> SpaceKey {
    Zeroizing::new(blake3::derive_key(KEY_CONTEXT, &profile[..]))
}

/// The scope id of a repository, from the share key the core computes for it (its normalised
/// remote): equal for every clone and worktree of it on the person's devices, and opaque to anyone
/// without the space key. It is keyed by a key derived from the space key, not by the key that
/// seals payloads.
pub fn scope_id(key: &SpaceKey, share_key: &str) -> String {
    let scope_key = Zeroizing::new(blake3::derive_key(SCOPE_CONTEXT, &key[..]));
    blake3::keyed_hash(&scope_key, share_key.as_bytes()).to_hex().to_string()
}

pub fn is_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// A chat id's shape: 1 to [`MAX_CHAT`] bytes, no control characters.
pub fn check_chat(chat: &str) -> Result<()> {
    if chat.is_empty() || chat.len() > MAX_CHAT {
        bail!("a chat id has 1 to {MAX_CHAT} bytes");
    }
    if chat.chars().any(char::is_control) {
        bail!("a chat id has no control characters");
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Op {
    pub v: u32,
    #[serde(with = "hexb")]
    pub scope: String,
    /// The device that wrote it, and signed it
    #[serde(with = "hexb")]
    pub device: String,
    pub seq: u64,
    /// The hash of the author's op of seq − 1 in this scope; none for seq 1
    pub prev: Option<H>,
    pub at_ms: u64,
    pub c: u32,
    /// The chat that made it, when an agent did
    pub chat: Option<String>,
    pub sealed: Sealed,
    #[serde(with = "hexb")]
    pub sig: String,
}

impl Op {
    fn unsigned(&self) -> Op {
        Op { sig: String::new(), ..self.clone() }
    }

    pub fn hash(&self) -> String {
        blake3::hash(&signed_msg(OP_ID_DOMAIN, self)).to_hex().to_string()
    }

    fn order(&self) -> (u64, u32, &str) {
        (self.at_ms, self.c, self.device.as_str())
    }

    /// Shape only, without the signature.
    fn check_shape(&self) -> Result<()> {
        if self.v != FORMAT_VERSION {
            bail!("op of version {}", self.v);
        }
        if !is_id(&self.scope) {
            bail!("a scope is 64 hex digits");
        }
        pk_from_hex(&self.device)?;
        match (&self.prev, self.seq) {
            (_, 0) => bail!("a seq starts at 1"),
            (Some(_), 1) => bail!("the first op has no prev"),
            (None, s) if s > 1 => bail!("an op after the first names its prev"),
            (Some(H(p)), _) if !is_id(p) => bail!("a prev is an op hash"),
            _ => {}
        }
        if let Some(c) = &self.chat {
            check_chat(c)?;
        }
        if self.sealed.nonce.len() != 48 {
            bail!("a nonce has 24 bytes");
        }
        if self.sealed.ct.len() > (MAX_PAYLOAD + 16) * 2 {
            bail!("a payload of over {MAX_PAYLOAD} bytes");
        }
        Ok(())
    }

    /// Shape and signature, without looking at any other op.
    pub fn check(&self) -> Result<()> {
        self.check_shape()?;
        verify(&self.device, OP_DOMAIN, &self.unsigned(), &self.sig)
    }

    /// Rough bytes on the wire, to cut pages
    fn weight(&self) -> usize {
        self.sealed.ct.len() / 2 + self.chat.as_ref().map_or(0, String::len) + 256
    }
}

fn aad(device: &str, scope: &str, seq: u64) -> Vec<u8> {
    signed_msg(PAYLOAD_DOMAIN, &(device, scope, seq))
}

/// Seals a payload to the person's devices, bound to its author, scope and seq.
pub fn seal(key: &SpaceKey, device: &str, scope: &str, seq: u64, payload: &Value) -> Result<Sealed> {
    let plain = Zeroizing::new(serde_json::to_vec(payload)?);
    let nonce: [u8; 24] = random_bytes();
    let ct = XChaCha20Poly1305::new_from_slice(&key[..])
        .map_err(|_| anyhow!("bad space key"))?
        .encrypt(&XNonce::from(nonce), Payload { msg: &plain, aad: &aad(device, scope, seq) })
        .map_err(|_| anyhow!("sealing failed"))?;
    Ok(Sealed { nonce: hex::encode(nonce), ct: hex::encode(ct) })
}

/// The payload of an op.
pub fn open(key: &SpaceKey, op: &Op) -> Result<Value> {
    let nonce: [u8; 24] = hex::decode(&op.sealed.nonce)?.try_into().map_err(|_| anyhow!("bad nonce"))?;
    let ct = hex::decode(&op.sealed.ct)?;
    let plain = Zeroizing::new(
        XChaCha20Poly1305::new_from_slice(&key[..])
            .map_err(|_| anyhow!("bad space key"))?
            .decrypt(&XNonce::from(nonce), Payload { msg: &ct, aad: &aad(&op.device, &op.scope, op.seq) })
            .map_err(|_| anyhow!("the payload does not open with the space key"))?,
    );
    Ok(serde_json::from_slice(&plain)?)
}

/// An op as the socket hands it to the core, opened (docs/plans/my-devices-channel.md §4.6): `at`
/// nested as in the op itself, and the payload as the one JSON object it seals.
pub fn op_json(op: &Op, payload: Value) -> Value {
    json!({
        "scope": op.scope,
        "device": op.device,
        "seq": op.seq,
        "op": op.hash(),
        "at": {"atMs": op.at_ms, "c": op.c},
        "chat": op.chat,
        "payload": payload,
    })
}

/// The optional retention, each part off (`None`) unless the person switched it on.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Retention {
    #[serde(default)]
    pub max_age_days: Option<u64>,
    #[serde(default)]
    pub max_ops_per_scope: Option<u64>,
    #[serde(default)]
    pub max_scopes: Option<u64>,
}

impl Retention {
    pub fn check(&self) -> Result<()> {
        for (name, v) in [
            ("maxAgeDays", self.max_age_days),
            ("maxOpsPerScope", self.max_ops_per_scope),
            ("maxScopes", self.max_scopes),
        ] {
            if v == Some(0) {
                bail!("{name} is a positive integer, or null for off");
            }
        }
        Ok(())
    }

    pub fn is_off(&self) -> bool {
        *self == Retention::default()
    }
}

/// What this device knows of one author in one scope. Saved as the author's `.idx`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
struct Author {
    v: u32,
    /// The highest seq held or ever held, and its hash
    head: u64,
    head_hash: Option<String>,
    /// The lowest seq held; `head + 1` when none is
    floor: u64,
    count: u64,
    /// Bytes of the log covered by this record
    len: u64,
    /// Seqs missing between the floor and the head (an anchor above what was held)
    gaps: Vec<(u64, u64)>,
    /// `(seq, offset)` of every [`IDX_EVERY`]-th frame of the log, from its first
    marks: Vec<(u64, u64)>,
    /// The latest `at_ms` held
    last_at: u64,
}

impl Author {
    fn fresh() -> Author {
        Author { v: 1, floor: 1, ..Default::default() }
    }

    fn take(&mut self, op: &Op, hash: String, offset: u64, size: u64) {
        if self.count == 0 {
            // Nothing held: the floor moves up to it, and what lies below is not a gap but cleared
            self.floor = op.seq;
        } else if op.seq > self.head + 1 {
            self.gaps.push((self.head + 1, op.seq - 1));
        }
        if self.count.is_multiple_of(IDX_EVERY) {
            self.marks.push((op.seq, offset));
        }
        self.count += 1;
        self.len = offset + size;
        self.head = op.seq;
        self.head_hash = Some(hash);
        self.last_at = self.last_at.max(op.at_ms);
    }

    /// Where to start reading for the ops above `after`.
    fn offset_for(&self, after: u64) -> u64 {
        self.marks.iter().take_while(|(s, _)| *s <= after + 1).last().map_or(0, |(_, o)| *o)
    }

    fn holds(&self) -> bool {
        self.count > 0
    }
}

#[derive(Default)]
struct ScopeState {
    authors: BTreeMap<String, Author>,
    last_write_ms: u64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AuthorFile {
    head: u64,
    head_hash: Option<String>,
    floor: u64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ScopeFile {
    #[serde(default)]
    last_write_ms: u64,
    #[serde(default)]
    authors: BTreeMap<String, AuthorFile>,
    /// Per author, the first fork found of its chain in this scope
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    forks: BTreeMap<String, Fork>,
}

/// Two ops one author signed at the same seq of one scope: a device restored from a backup, or a
/// data directory copied to a second machine, that wrote before it had caught up. Found when an
/// op arrives at a seq held here with another hash, or names another op as its `prev`; reported in
/// `mine.status`, never resolved here.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Fork {
    /// The seq the two ops share
    pub seq: u64,
    /// The hash held here at that seq
    pub here: Option<String>,
    /// The hash the other op has, or the one the arriving op named as its `prev`
    pub there: Option<String>,
    /// When this device found it
    pub at_ms: u64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StateFile {
    v: u32,
    #[serde(default)]
    clock: (u64, u32),
    #[serde(default)]
    retention: Retention,
    #[serde(default)]
    scopes: BTreeMap<String, ScopeFile>,
}

/// What a run of ops from a peer did here.
#[derive(Debug, Default)]
pub struct Merged {
    /// Ops new here, in order: what is relayed to the other devices
    pub added: Vec<Op>,
    pub refused: Vec<String>,
    /// An op above the head + 1 was not taken: what lies between is to be asked for
    pub behind: bool,
    /// Seqs at which the run's author signed another op than the one held here
    pub forks: Vec<u64>,
}

/// A frame reader over one log, from an offset.
struct Frames {
    r: BufReader<File>,
    at: u64,
}

impl Frames {
    fn open(path: &Path, from: u64) -> Result<Option<Frames>> {
        let mut f = match File::open(path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e).with_context(|| format!("opening {}", path.display())),
        };
        f.seek(SeekFrom::Start(from))?;
        Ok(Some(Frames { r: BufReader::new(f), at: from }))
    }

    /// The next whole frame: its offset, its size and the op; `None` at the end or at a torn or
    /// unreadable frame (`self.at` then stays where it began).
    fn next_op(&mut self) -> Option<(u64, u64, Op)> {
        let mut len = [0u8; 4];
        if self.r.read_exact(&mut len).is_err() {
            return None;
        }
        let len = u32::from_le_bytes(len) as usize;
        if len > MAX_LOG_FRAME {
            return None;
        }
        let mut body = vec![0u8; len];
        if self.r.read_exact(&mut body).is_err() {
            return None;
        }
        let op = postcard::from_bytes::<Op>(&body).ok()?;
        let at = self.at;
        let size = 4 + len as u64;
        self.at += size;
        Some((at, size, op))
    }
}

fn frame(op: &Op) -> Result<Vec<u8>> {
    let body = postcard::to_allocvec(op)?;
    let mut buf = Vec::with_capacity(body.len() + 4);
    buf.extend_from_slice(&(body.len() as u32).to_le_bytes());
    buf.extend_from_slice(&body);
    Ok(buf)
}

fn mkdir(p: &Path) -> Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(p)
        .with_context(|| format!("creating {}", p.display()))
}

pub struct Space {
    dir: PathBuf,
    scopes: BTreeMap<String, ScopeState>,
    clock: (u64, u32),
    retention: Retention,
    /// `state.json` is behind memory
    dirty: bool,
    /// Authors whose `.idx` is behind memory
    stale_idx: BTreeSet<(String, String)>,
    /// Appends are synced before they return (off only in tests that write thousands of ops)
    sync: bool,
    /// Logs a failed write could not be cut back on: they take nothing more until the space opens
    /// again and its scan cuts what the write left
    broken: BTreeSet<(String, String)>,
    /// Per scope and author, the first fork found of its chain
    forks: BTreeMap<(String, String), Fork>,
    #[cfg(test)]
    faults: Faults,
}

/// Disk failures a test injects into [`Space::write`].
#[cfg(test)]
#[derive(Default)]
struct Faults {
    /// Write only this many bytes of the next append, then fail
    short_write: Option<usize>,
    sync_fails: bool,
    truncate_fails: bool,
}

impl Space {
    /// The space under `dir` (`<data dir>/mine`), each log checked again whole: a frame that does
    /// not read, a chain that does not hold, or a signature at the end of a run that does not
    /// verify, cuts the log there. No author's head falls below the one `state.json` keeps: what a
    /// cut took is a gap, so this device never signs a seq it may already have sent.
    pub fn open(dir: &Path) -> Result<Space> {
        let state: StateFile = match std::fs::read(dir.join(STATE_FILE)) {
            // An unreadable state is no reason to keep the daemon from starting: the logs hold the
            // heads of what they hold, and only the heads of cleared scopes are lost
            Ok(b) => serde_json::from_slice(&b).unwrap_or_else(|e| {
                eprintln!("claudio-mesh: mine/state.json is unreadable, read again from the logs: {e}");
                StateFile::default()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => StateFile::default(),
            Err(e) => return Err(e).context("reading mine/state.json"),
        };
        let mut space = Space {
            dir: dir.to_path_buf(),
            scopes: BTreeMap::new(),
            clock: state.clock,
            retention: state.retention,
            dirty: false,
            stale_idx: BTreeSet::new(),
            sync: true,
            broken: BTreeSet::new(),
            forks: BTreeMap::new(),
            #[cfg(test)]
            faults: Faults::default(),
        };
        let scopes: Vec<String> = match std::fs::read_dir(dir) {
            Ok(rd) => {
                rd.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| is_id(n)).collect()
            }
            Err(_) => Vec::new(),
        };
        for scope in scopes {
            let sdir = dir.join(&scope);
            let Ok(rd) = std::fs::read_dir(&sdir) else { continue };
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                // A rewrite a crash cut before its rename: the log it was to replace is whole
                if name.ends_with(".tmp") {
                    let _ = std::fs::remove_file(e.path());
                    continue;
                }
                let Some(device) = name.strip_suffix(".log") else { continue };
                if !is_id(device) {
                    continue;
                }
                let a = space.load_author(&scope, device)?;
                space.scopes.entry(scope.clone()).or_default().authors.insert(device.to_string(), a);
            }
        }
        // What the logs no longer hold: the heads kept after a clear or a retention, and those a
        // cut at start took (a torn write, a disk that lied about a sync, damage)
        for (scope, sf) in state.scopes {
            let s = space.scopes.entry(scope.clone()).or_default();
            s.last_write_ms = s.last_write_ms.max(sf.last_write_ms);
            for (device, af) in sf.authors {
                let a = s.authors.entry(device.clone()).or_insert_with(Author::fresh);
                if af.head > a.head {
                    if a.holds() {
                        eprintln!(
                            "claudio-mesh: the log of {} in a scope ends at {}, below the head {} it held",
                            &device[..8.min(device.len())],
                            a.head,
                            af.head
                        );
                        a.gaps.push((a.head + 1, af.head));
                    } else {
                        a.floor = af.head + 1;
                    }
                    a.head = af.head;
                    a.head_hash = af.head_hash;
                    space.stale_idx.insert((scope.clone(), device));
                }
            }
            for (device, f) in sf.forks {
                space.forks.insert((scope.clone(), device), f);
            }
        }
        for s in space.scopes.values_mut() {
            let latest = s.authors.values().map(|a| a.last_at).max().unwrap_or(0);
            s.last_write_ms = s.last_write_ms.max(latest);
        }
        space.save()?;
        Ok(space)
    }

    fn log_path(&self, scope: &str, device: &str) -> PathBuf {
        self.dir.join(scope).join(format!("{device}.log"))
    }

    fn idx_path(&self, scope: &str, device: &str) -> PathBuf {
        self.dir.join(scope).join(format!("{device}.idx"))
    }

    /// One author's log, checked frame by frame from its start: damage anywhere in it is found,
    /// not only past what the `.idx` covers. What does not check out is cut off the log, and the
    /// log is read again. The `.idx` is written again when it differs from what the log holds.
    fn load_author(&mut self, scope: &str, device: &str) -> Result<Author> {
        let log = self.log_path(scope, device);
        loop {
            let file_len = std::fs::metadata(&log).map(|m| m.len()).unwrap_or(0);
            let (a, cut) = self.scan(scope, device, file_len)?;
            let Some(at) = cut else {
                let idx = std::fs::read(self.idx_path(scope, device)).ok();
                if idx.as_deref() != postcard::to_allocvec(&a).ok().as_deref() {
                    self.stale_idx.insert((scope.to_string(), device.to_string()));
                }
                return Ok(a);
            };
            eprintln!("claudio-mesh: cut {} bytes off {}", file_len - at, log.display());
            OpenOptions::new().write(true).open(&log)?.set_len(at)?;
            self.stale_idx.insert((scope.to_string(), device.to_string()));
        }
    }

    /// Reads a log from its start: the author's record and where the log stops checking out. Each
    /// frame must follow the chain; the signature of the last op of each run (before a gap, and at
    /// the end) is verified, and through the chain it vouches for every op before it in the run.
    fn scan(&self, scope: &str, device: &str, file_len: u64) -> Result<(Author, Option<u64>)> {
        let log = self.log_path(scope, device);
        let mut a = Author::fresh();
        let Some(mut frames) = Frames::open(&log, 0)? else { return Ok((a, None)) };
        let mut run_start = 0;
        let mut last: Option<Op> = None;
        let first_bad = |from: u64| -> Result<u64> {
            let mut f = Frames::open(&log, from)?.ok_or_else(|| anyhow!("the log went away"))?;
            while let Some((at, _, op)) = f.next_op() {
                if op.check().is_err() {
                    return Ok(at);
                }
            }
            Ok(from)
        };
        while let Some((at, size, op)) = frames.next_op() {
            let shaped = op.device == device && op.scope == scope && op.check_shape().is_ok();
            let chained = op.seq == a.head + 1 && op.prev.as_ref().map(|h| &h.0) == a.head_hash.as_ref();
            let gap = op.seq > a.head + 1;
            if !shaped || !(chained || gap) {
                return Ok((a, Some(at)));
            }
            if gap && a.count > 0 {
                // The run before the gap ends here
                if last.as_ref().is_some_and(|o| o.check().is_err()) {
                    return Ok((a, Some(first_bad(run_start)?)));
                }
                run_start = at;
            }
            a.take(&op, op.hash(), at, size);
            last = Some(op);
        }
        if last.as_ref().is_some_and(|o| o.check().is_err()) {
            return Ok((a, Some(first_bad(run_start)?)));
        }
        if frames.at < file_len {
            return Ok((a, Some(frames.at)));
        }
        Ok((a, None))
    }

    /// `state.json` and the `.idx` files that are behind memory.
    pub fn save(&mut self) -> Result<()> {
        for (scope, device) in std::mem::take(&mut self.stale_idx) {
            let Some(a) = self.scopes.get(&scope).and_then(|s| s.authors.get(&device)) else { continue };
            let path = self.idx_path(&scope, &device);
            if !a.holds() {
                match std::fs::remove_file(&path) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                    _ => continue,
                }
            }
            if path.parent().is_some_and(Path::is_dir) {
                write_atomic(&path, &postcard::to_allocvec(a)?)?;
            }
        }
        if !self.dirty {
            return Ok(());
        }
        let state = StateFile {
            v: 1,
            clock: self.clock,
            retention: self.retention,
            scopes: self
                .scopes
                .iter()
                .map(|(id, s)| {
                    let authors = s
                        .authors
                        .iter()
                        .map(|(d, a)| {
                            (
                                d.clone(),
                                AuthorFile { head: a.head, head_hash: a.head_hash.clone(), floor: a.floor },
                            )
                        })
                        .collect();
                    let forks = self
                        .forks
                        .iter()
                        .filter(|((sc, _), _)| sc == id)
                        .map(|((_, d), f)| (d.clone(), f.clone()))
                        .collect();
                    (id.clone(), ScopeFile { last_write_ms: s.last_write_ms, authors, forks })
                })
                .collect(),
        };
        mkdir(&self.dir)?;
        write_atomic(&self.dir.join(STATE_FILE), &serde_json::to_vec_pretty(&state)?)?;
        self.dirty = false;
        Ok(())
    }

    fn author(&self, scope: &str, device: &str) -> Option<&Author> {
        self.scopes.get(scope).and_then(|s| s.authors.get(device))
    }

    /// The highest seq of `device` in `scope` held or ever held here.
    pub fn head(&self, scope: &str, device: &str) -> u64 {
        self.author(scope, device).map_or(0, |a| a.head)
    }

    /// The hash of `device`'s op of `seq` in `scope`, when it is held here or is the head (whose
    /// hash outlives a clear).
    pub fn hash_at(&self, scope: &str, device: &str, seq: u64) -> Option<String> {
        self.hashes_at(scope, device, &[seq]).remove(&seq)
    }

    /// The hashes of `device`'s ops of these seqs in `scope` that are held here, or the head.
    fn hashes_at(&self, scope: &str, device: &str, seqs: &[u64]) -> BTreeMap<u64, String> {
        let mut out = BTreeMap::new();
        let Some(a) = self.author(scope, device) else { return out };
        let mut want: BTreeSet<u64> = BTreeSet::new();
        for &seq in seqs {
            if seq == a.head
                && let Some(h) = &a.head_hash
            {
                out.insert(seq, h.clone());
            } else if a.holds()
                && seq >= a.floor
                && seq < a.head
                && !a.gaps.iter().any(|(lo, hi)| (*lo..=*hi).contains(&seq))
            {
                want.insert(seq);
            }
        }
        let (Some(&lo), Some(&hi)) = (want.first(), want.last()) else { return out };
        if let Ok(Some(mut frames)) = Frames::open(&self.log_path(scope, device), a.offset_for(lo - 1)) {
            while let Some((_, _, op)) = frames.next_op() {
                if want.contains(&op.seq) {
                    out.insert(op.seq, op.hash());
                }
                if op.seq >= hi {
                    break;
                }
            }
        }
        out
    }

    /// Notes a fork of `device`'s chain in `scope`, keeping the lowest seq found.
    fn note_fork(&mut self, scope: &str, device: &str, f: Fork) {
        let k = (scope.to_string(), device.to_string());
        if self.forks.get(&k).is_none_or(|old| f.seq < old.seq) {
            eprintln!(
                "claudio-mesh: {} signed two ops at seq {} of a scope: a device restored from a backup or a copied data directory",
                &device[..8.min(device.len())],
                f.seq
            );
            self.forks.insert(k, f);
            self.dirty = true;
        }
    }

    /// Ops held of `device` in `scope`.
    pub fn count(&self, scope: &str, device: &str) -> u64 {
        self.author(scope, device).map_or(0, |a| a.count)
    }

    #[cfg(test)]
    fn no_sync(mut self) -> Space {
        self.sync = false;
        self
    }

    pub fn retention(&self) -> Retention {
        self.retention
    }

    fn tick(&mut self, now: u64) -> (u64, u32) {
        self.clock =
            if now > self.clock.0 { (now, 0) } else { (self.clock.0, self.clock.1.saturating_add(1)) };
        self.dirty = true;
        self.clock
    }

    /// Appends ops of one author to its log, one write of whole frames, synced before the call
    /// returns: this device's own op must be on disk before it leaves the device. A write that
    /// fails (a full disk, a failed sync) is cut back off the log, so the log never holds bytes
    /// memory does not know; when even that fails, the log takes nothing more until the space
    /// opens again and its scan cuts them.
    fn write(&mut self, scope: &str, device: &str, ops: &[Op]) -> Result<()> {
        if ops.is_empty() {
            return Ok(());
        }
        let key = (scope.to_string(), device.to_string());
        if self.broken.contains(&key) {
            bail!(
                "a failed write could not be cut back off this log: it takes no more until the daemon starts again"
            );
        }
        let sdir = self.dir.join(scope);
        mkdir(&sdir)?;
        let path = self.log_path(scope, device);
        let mut buf = Vec::new();
        let mut sizes = Vec::with_capacity(ops.len());
        for op in ops {
            let f = frame(op)?;
            sizes.push(f.len() as u64);
            buf.extend_from_slice(&f);
        }
        let before = self.author(scope, device).map_or(0, |a| a.len);
        let new = !path.exists();
        let mut f = OpenOptions::new().create(true).write(true).truncate(false).mode(0o600).open(&path)?;
        let on_disk = f.metadata()?.len();
        if on_disk < before {
            bail!("the log is shorter than what this device holds of it");
        }
        if on_disk > before {
            // Bytes memory does not know, from a write whose failure left them: off first
            if let Err(e) = self.cut_back(&f, before) {
                self.broken.insert(key);
                return Err(e.context("cutting bytes this device does not know off the log"));
            }
        }
        if let Err(e) = self.put(&mut f, before, &buf, new.then_some(&sdir)) {
            if let Err(cut) = self.cut_back(&f, before) {
                eprintln!("claudio-mesh: a failed write could not be cut off {}: {cut:#}", path.display());
                self.broken.insert(key);
            }
            return Err(e);
        }
        let s = self.scopes.entry(scope.to_string()).or_default();
        let a = s.authors.entry(device.to_string()).or_insert_with(Author::fresh);
        let mut at = a.len;
        for (op, size) in ops.iter().zip(sizes) {
            a.take(op, op.hash(), at, size);
            at += size;
        }
        s.last_write_ms = s.last_write_ms.max(a.last_at);
        self.dirty = true;
        self.stale_idx.insert(key);
        Ok(())
    }

    /// Writes `buf` at `at` and syncs it, and the directory for a new file.
    fn put(&mut self, f: &mut File, at: u64, buf: &[u8], new_in: Option<&PathBuf>) -> Result<()> {
        f.seek(SeekFrom::Start(at))?;
        #[cfg(test)]
        if let Some(n) = self.faults.short_write.take() {
            f.write_all(&buf[..n.min(buf.len())])?;
            bail!("no space left on device (injected)");
        }
        f.write_all(buf)?;
        #[cfg(test)]
        if self.faults.sync_fails {
            bail!("the sync failed (injected)");
        }
        if self.sync {
            f.sync_data()?;
            if let Some(dir) = new_in {
                File::open(dir).and_then(|d| d.sync_all())?;
            }
        }
        Ok(())
    }

    /// Cuts the log back to `len`, and syncs the cut.
    fn cut_back(&self, f: &File, len: u64) -> Result<()> {
        #[cfg(test)]
        if self.faults.truncate_fails {
            bail!("the cut failed (injected)");
        }
        f.set_len(len)?;
        if self.sync {
            f.sync_data()?;
        }
        Ok(())
    }

    /// Signs and stores an op of this device (`mine.append`). The payload is one JSON object.
    pub fn append(
        &mut self,
        key: &SpaceKey,
        sk: &SecretKey,
        scope: &str,
        chat: Option<String>,
        payload: &Value,
        now: u64,
    ) -> std::result::Result<Op, (&'static str, String)> {
        if !is_id(scope) {
            return Err(("bad-params", "a scope is 64 lower-case hex digits".into()));
        }
        if let Some(c) = &chat {
            check_chat(c).map_err(|e| ("bad-params", e.to_string()))?;
        }
        if !payload.is_object() {
            return Err(("bad-params", "a payload is one JSON object".into()));
        }
        let size = serde_json::to_vec(payload).map_err(|e| ("bad-params", e.to_string()))?.len();
        if size > MAX_PAYLOAD {
            return Err(("too-large", format!("a payload of {size} bytes, at most {MAX_PAYLOAD}")));
        }
        let me = pk_hex(&sk.public());
        if let Some(f) = self.forks.get(&(scope.to_string(), me.clone())) {
            return Err((
                "forked",
                format!(
                    "this device signed two ops at seq {} of this scope (restored from a backup, or a copied data directory): it writes no more here",
                    f.seq
                ),
            ));
        }
        let (head, head_hash) = self.author(scope, &me).map_or((0, None), |a| (a.head, a.head_hash.clone()));
        let seq = head + 1;
        let (at_ms, c) = self.tick(now);
        let fail = |e: anyhow::Error| ("bad-state", format!("{e:#}"));
        let sealed = seal(key, &me, scope, seq, payload).map_err(fail)?;
        let mut op = Op {
            v: FORMAT_VERSION,
            scope: scope.to_string(),
            device: me.clone(),
            seq,
            prev: head_hash.map(H),
            at_ms,
            c,
            chat,
            sealed,
            sig: String::new(),
        };
        op.sig = sign(sk, OP_DOMAIN, &op.unsigned());
        self.write(scope, &me, std::slice::from_ref(&op)).map_err(fail)?;
        Ok(op)
    }

    /// Takes a run of one author's ops in one scope from a peer, in seq order. Each is checked
    /// (shape, signature, an author `known` as a device of this person, a payload that opens when
    /// the key is held, a clock at most [`MAX_FUTURE_MS`] ahead of `now`) and must follow the
    /// author's head. With `anchor`, the first op may sit above the head + 1: a device that holds
    /// nothing of the author below the peer's floor takes it on its signature and checks the chain
    /// from there. A well-signed op at a seq held here with another hash, or that names another op
    /// than the head as its `prev`, is a fork: noted and reported, never taken.
    #[allow(clippy::too_many_arguments)]
    pub fn merge(
        &mut self,
        scope: &str,
        device: &str,
        ops: Vec<Op>,
        key: Option<&SpaceKey>,
        known: &dyn Fn(&str) -> bool,
        anchor: bool,
        now: u64,
    ) -> Merged {
        let mut out = Merged::default();
        let (mut head, mut head_hash) =
            self.author(scope, device).map_or((0, None), |a| (a.head, a.head_hash.clone()));
        let mut take = Vec::new();
        // Ops at seqs held here, their signatures checked: compared with what is held below
        let mut held = Vec::new();
        let mut first = true;
        for op in ops {
            let short = op.hash()[..8].to_string();
            if op.scope != scope || op.device != device {
                out.refused.push(format!("{short}: not of the run's scope and author"));
                break;
            }
            if let Err(e) = op.check() {
                out.refused.push(format!("{short}: {e:#}"));
                break;
            }
            if !known(&op.device) {
                out.refused.push(format!("{short}: its author is not a device of this person"));
                break;
            }
            if op.seq <= head {
                // Held, or dropped here on purpose: the head says so. Compared once the run is read
                held.push((op.seq, op.hash()));
                first = false;
                continue;
            }
            if op.at_ms > now.saturating_add(MAX_FUTURE_MS) {
                out.refused.push(format!("{short}: its clock is ahead of this device's"));
                break;
            }
            if let Some(k) = key
                && let Err(e) = open(k, &op)
            {
                out.refused.push(format!("{short}: {e:#}"));
                break;
            }
            let follows = op.seq == head + 1 && op.prev.as_ref().map(|h| &h.0) == head_hash.as_ref();
            if !follows {
                if op.seq == head + 1 {
                    out.refused.push(format!("{short}: its prev is not the op of seq {head}"));
                    if head > 0 {
                        out.forks.push(head);
                        let f = Fork {
                            seq: head,
                            here: head_hash.clone(),
                            there: op.prev.as_ref().map(|h| h.0.clone()),
                            at_ms: now,
                        };
                        self.note_fork(scope, device, f);
                    }
                    break;
                }
                if !(anchor && first) {
                    out.behind = true;
                    break;
                }
            }
            first = false;
            head = op.seq;
            head_hash = Some(op.hash());
            take.push(op);
        }
        if !held.is_empty() {
            let seqs: Vec<u64> = held.iter().map(|(s, _)| *s).collect();
            let here = self.hashes_at(scope, device, &seqs);
            for (seq, there) in held {
                if let Some(h) = here.get(&seq)
                    && *h != there
                {
                    out.forks.push(seq);
                    let f = Fork { seq, here: Some(h.clone()), there: Some(there), at_ms: now };
                    self.note_fork(scope, device, f);
                }
            }
        }
        if let Err(e) = self.write(scope, device, &take) {
            out.refused.push(format!("could not store {} op(s): {e:#}", take.len()));
            return out;
        }
        // A clock further ahead than a device's may drift is not taken on: one device of mine with
        // a wrong clock must not drag every other device's clock into the future
        if let Some(last) = take.iter().rev().find(|o| o.at_ms <= now.saturating_add(MAX_DRIFT_MS)) {
            self.clock = self.clock.max((last.at_ms, last.c));
        }
        out.added = take;
        out
    }

    /// Up to [`PAGE_OPS`] ops (and [`PAGE_BYTES`]) of `device` in `scope` above `after`, and
    /// whether more are held: the answer to a `MineWant`. Below the floor, from the floor.
    pub fn serve(&self, scope: &str, device: &str, after: u64) -> Result<(Vec<Op>, bool)> {
        let Some(a) = self.author(scope, device).filter(|a| a.holds()) else {
            return Ok((Vec::new(), false));
        };
        if after >= a.head {
            return Ok((Vec::new(), false));
        }
        let Some(mut frames) = Frames::open(&self.log_path(scope, device), a.offset_for(after))? else {
            return Ok((Vec::new(), false));
        };
        let mut out = Vec::new();
        let mut bytes = 0;
        while let Some((_, _, op)) = frames.next_op() {
            if op.seq <= after {
                continue;
            }
            bytes += op.weight();
            if !out.is_empty() && (out.len() >= PAGE_OPS || bytes > PAGE_BYTES) {
                break;
            }
            out.push(op);
        }
        let more = out.last().is_some_and(|o| o.seq < a.head);
        Ok((out, more))
    }

    /// Per scope, per author: `(device, floor, head, head hash)`, cut into frames of
    /// [`SUMMARY_SCOPES`] scopes.
    pub fn summary(&self) -> Vec<Vec<ScopeRanges>> {
        let all: Vec<ScopeRanges> = self
            .scopes
            .iter()
            .map(|(id, s)| {
                let authors = s
                    .authors
                    .iter()
                    .filter_map(|(d, a)| Some((d.clone(), a.floor, a.head, a.head_hash.clone()?)))
                    .collect::<Vec<_>>();
                (id.clone(), authors)
            })
            .filter(|(_, a)| !a.is_empty())
            .collect();
        all.chunks(SUMMARY_SCOPES).map(<[_]>::to_vec).collect()
    }

    /// Ops held per scope: what a clear or a retention changed is where this moved.
    pub fn scope_counts(&self) -> BTreeMap<String, u64> {
        self.scopes.iter().map(|(id, s)| (id.clone(), s.authors.values().map(|a| a.count).sum())).collect()
    }

    /// The scopes that hold ops of any of these authors: what a revocation changes.
    pub fn scopes_of(&self, authors: &[String]) -> Vec<String> {
        self.scopes
            .iter()
            .filter(|(_, s)| s.authors.iter().any(|(d, a)| a.holds() && authors.contains(d)))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// The ops of a scope in clock order, for the core's incremental fold (`mine.read`): each
    /// author's ops above its cursor in `after`, at most `limit`. Returns the ops with their
    /// payloads, the new cursor, whether more follow, the gaps the cursor passed (seqs this
    /// device no longer holds or never held), and how many ops of `hidden` authors are left out.
    pub fn read(
        &self,
        key: &SpaceKey,
        scope: &str,
        after: &BTreeMap<String, u64>,
        limit: usize,
        hidden: &dyn Fn(&str) -> bool,
    ) -> Result<Value> {
        let limit = limit.clamp(1, MAX_READ);
        let Some(s) = self.scopes.get(scope) else {
            return Ok(
                json!({"ops": [], "cursor": {}, "floors": {}, "more": false, "gaps": [], "hidden": [], "unreadable": 0}),
            );
        };
        struct Cur<'a> {
            device: &'a str,
            a: &'a Author,
            from: u64,
            to: u64,
            frames: Option<Frames>,
            next: Option<Op>,
            /// Its log did not read to the end of what this device holds: the cursor stays
            broken: bool,
        }
        let mut curs: Vec<Cur> = Vec::new();
        let mut hidden_out = Vec::new();
        for (d, a) in &s.authors {
            if hidden(d) {
                if a.holds() {
                    hidden_out.push(json!({"device": d, "ops": a.count}));
                }
                continue;
            }
            let from = after.get(d).copied().unwrap_or(0);
            let wants = a.holds() && from < a.head;
            let mut frames =
                if wants { Frames::open(&self.log_path(scope, d), a.offset_for(from))? } else { None };
            let next = frames
                .as_mut()
                .and_then(|f| std::iter::from_fn(|| f.next_op().map(|(_, _, o)| o)).find(|o| o.seq > from));
            let broken = wants && frames.is_none();
            curs.push(Cur { device: d, a, from, to: from, frames, next, broken });
        }
        let mut ops = Vec::new();
        let mut bytes = 0usize;
        let mut unreadable = 0u64;
        while ops.len() < limit {
            let Some(i) = curs
                .iter()
                .enumerate()
                .filter_map(|(i, c)| c.next.as_ref().map(|o| (i, o.order())))
                .min_by(|a, b| a.1.cmp(&b.1))
                .map(|(i, _)| i)
            else {
                break;
            };
            let c = &mut curs[i];
            let op = c.next.take().expect("picked a cursor with an op");
            let item = open(key, &op).ok().map(|payload| op_json(&op, payload));
            if let Some(v) = &item {
                // A page stops at about READ_BYTES of ops, always past one: the core reads it as one line
                let size = serde_json::to_vec(v).map_or(0, |b| b.len()) + 1;
                if !ops.is_empty() && bytes + size > READ_BYTES {
                    c.next = Some(op);
                    break;
                }
                bytes += size;
            }
            c.to = op.seq;
            c.next = c.frames.as_mut().and_then(|f| f.next_op().map(|(_, _, o)| o));
            match item {
                Some(v) => ops.push(v),
                None => unreadable += 1,
            }
        }
        let mut cursor = serde_json::Map::new();
        let mut floors = serde_json::Map::new();
        let mut gaps = Vec::new();
        let mut more = false;
        for c in &mut curs {
            floors.insert(c.device.to_string(), json!(c.a.floor));
            let read_to_end = c.frames.as_ref().is_none_or(|f| f.at >= c.a.len);
            if c.next.is_some() {
                more = true;
            } else if c.broken || !read_to_end {
                // A frame that does not read stops the cursor before it: what lies behind is never
                // skipped for good. The next start finds the damage, cuts it and keeps the head,
                // and the read then reports what it took as a gap
                eprintln!(
                    "claudio-mesh: the log of {} in a scope does not read past seq {}",
                    &c.device[..8.min(c.device.len())],
                    c.to
                );
            } else {
                // Everything held was read: the cursor passes what this device does not hold
                c.to = c.to.max(c.a.head);
            }
            if c.to > c.from {
                cursor.insert(c.device.to_string(), json!(c.to));
            } else if c.from > 0 {
                cursor.insert(c.device.to_string(), json!(c.from));
            }
            let mut missing: Vec<(u64, u64)> = Vec::new();
            if c.a.floor > 1 {
                missing.push((1, c.a.floor - 1));
            }
            missing.extend(c.a.gaps.iter().copied());
            for (lo, hi) in missing {
                let (lo, hi) = (lo.max(c.from + 1), hi.min(c.to));
                if lo <= hi {
                    gaps.push(json!({"device": c.device, "from": lo, "to": hi}));
                }
            }
        }
        Ok(json!({
            "ops": ops,
            "cursor": cursor,
            "floors": floors,
            "more": more,
            "gaps": gaps,
            "hidden": hidden_out,
            "unreadable": unreadable,
        }))
    }

    /// Drops every op of a scope on this device and keeps each author's head (`mine.clear`).
    pub fn clear(&mut self, scope: &str) -> Result<u64> {
        let Some(s) = self.scopes.get(scope) else { return Ok(0) };
        let devices: Vec<String> =
            s.authors.iter().filter(|(_, a)| a.holds()).map(|(d, _)| d.clone()).collect();
        let mut dropped = 0;
        for d in devices {
            dropped += self.drop_below(scope, &d, u64::MAX)?;
        }
        self.dirty = true;
        self.save()?;
        Ok(dropped)
    }

    /// Rewrites an author's log without its ops below `cut` (a new file renamed over the old one,
    /// so a crash leaves one or the other) and keeps its head. Returns how many were dropped.
    fn drop_below(&mut self, scope: &str, device: &str, cut: u64) -> Result<u64> {
        let Some(old) = self.author(scope, device).cloned() else { return Ok(0) };
        if !old.holds() || cut <= old.floor {
            return Ok(0);
        }
        let log = self.log_path(scope, device);
        let mut kept = Author { head: old.head, head_hash: old.head_hash.clone(), ..Author::fresh() };
        let mut bytes = Vec::new();
        if cut <= old.head
            && let Some(mut frames) = Frames::open(&log, old.offset_for(cut.saturating_sub(1)))?
        {
            let mut a = Author::fresh();
            while let Some((_, _, op)) = frames.next_op() {
                if op.seq < cut {
                    continue;
                }
                let f = frame(&op)?;
                a.take(&op, op.hash(), bytes.len() as u64, f.len() as u64);
                bytes.extend_from_slice(&f);
            }
            if a.holds() {
                kept = a;
            }
        }
        let dropped = old.count - kept.count;
        if kept.holds() {
            write_atomic(&log, &bytes)?;
        } else {
            for p in [&log, &self.idx_path(scope, device)] {
                match std::fs::remove_file(p) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                    _ => {}
                }
            }
            kept.floor = kept.head + 1;
            kept.last_at = old.last_at;
        }
        let s = self.scopes.get_mut(scope).expect("the author's scope");
        s.authors.insert(device.to_string(), kept);
        self.dirty = true;
        self.stale_idx.insert((scope.to_string(), device.to_string()));
        Ok(dropped)
    }

    /// Each author's `(seq, at_ms, c)` held in a scope, read from its log.
    fn times(&self, scope: &str) -> Result<Vec<(String, u64, u64, u32)>> {
        let mut out = Vec::new();
        let Some(s) = self.scopes.get(scope) else { return Ok(out) };
        for (d, a) in &s.authors {
            if !a.holds() {
                continue;
            }
            if let Some(mut frames) = Frames::open(&self.log_path(scope, d), 0)? {
                while let Some((_, _, op)) = frames.next_op() {
                    out.push((d.clone(), op.seq, op.at_ms, op.c));
                }
            }
        }
        Ok(out)
    }

    /// What a retention drops: per scope, per author, the lowest seq kept (`u64::MAX`: none).
    fn plan(&self, r: &Retention, now: u64) -> Result<(Cuts, u64)> {
        let mut cuts = Cuts::new();
        let mut dropped = 0;
        if r.is_off() {
            return Ok((cuts, 0));
        }
        let mut live: Vec<(&String, u64)> = self
            .scopes
            .iter()
            .filter(|(_, s)| s.authors.values().any(Author::holds))
            .map(|(id, s)| (id, s.last_write_ms))
            .collect();
        // The least recently written scopes beyond the cap go whole
        live.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        let keep_scopes = r.max_scopes.map_or(usize::MAX, |n| n as usize);
        for (i, (id, _)) in live.iter().enumerate() {
            let s = &self.scopes[*id];
            if i >= keep_scopes {
                for (d, a) in &s.authors {
                    if a.holds() {
                        cuts.entry((*id).clone()).or_default().insert(d.clone(), u64::MAX);
                        dropped += a.count;
                    }
                }
                continue;
            }
            if r.max_age_days.is_none() && r.max_ops_per_scope.is_none() {
                continue;
            }
            let mut times = self.times(id)?;
            if let Some(days) = r.max_age_days {
                let cutoff = now.saturating_sub(days.saturating_mul(DAY_MS));
                times.retain(|(d, seq, at, _)| {
                    if *at < cutoff {
                        let e = cuts.entry((*id).clone()).or_default().entry(d.clone()).or_insert(0);
                        *e = (*e).max(seq + 1);
                        dropped += 1;
                        false
                    } else {
                        true
                    }
                });
            }
            if let Some(max) = r.max_ops_per_scope
                && times.len() as u64 > max
            {
                times.sort_by(|a, b| (a.2, a.3, &a.0).cmp(&(b.2, b.3, &b.0)));
                let over = times.len() - max as usize;
                for (d, seq, _, _) in &times[..over] {
                    let e = cuts.entry((*id).clone()).or_default().entry(d.clone()).or_insert(0);
                    *e = (*e).max(seq + 1);
                }
                dropped += over as u64;
            }
        }
        Ok((cuts, dropped))
    }

    /// How many ops a retention would drop now, without dropping any.
    pub fn preview(&self, r: &Retention, now: u64) -> Result<u64> {
        Ok(self.plan(r, now)?.1)
    }

    /// Sets the retention in force (`mine.configure`) and applies it; returns what it dropped.
    pub fn configure(&mut self, r: Retention, now: u64) -> Result<u64> {
        r.check()?;
        self.retention = r;
        self.dirty = true;
        let dropped = self.apply_retention(now)?;
        self.save()?;
        Ok(dropped)
    }

    /// Applies the retention in force; nothing when it is off, as it is by default.
    pub fn apply_retention(&mut self, now: u64) -> Result<u64> {
        let r = self.retention;
        let (cuts, _) = self.plan(&r, now)?;
        let mut dropped = 0;
        for (scope, authors) in cuts {
            for (d, cut) in authors {
                dropped += self.drop_below(&scope, &d, cut)?;
            }
        }
        if dropped > 0 {
            self.save()?;
        }
        Ok(dropped)
    }

    /// Each scope's size on this device, its authors' floors and heads, and the retention in force.
    pub fn status(&self) -> Value {
        let scopes: Vec<Value> = self
            .scopes
            .iter()
            .map(|(id, s)| {
                let authors: Vec<Value> = s
                    .authors
                    .iter()
                    .map(|(d, a)| json!({"device": d, "floor": a.floor, "head": a.head, "ops": a.count}))
                    .collect();
                let forks: Vec<Value> = self
                    .forks
                    .iter()
                    .filter(|((sc, _), _)| sc == id)
                    .map(|((_, d), f)| {
                        json!({"device": d, "seq": f.seq, "here": f.here, "there": f.there, "atMs": f.at_ms})
                    })
                    .collect();
                json!({
                    "scope": id,
                    "ops": s.authors.values().map(|a| a.count).sum::<u64>(),
                    "bytes": s.authors.values().map(|a| a.len).sum::<u64>(),
                    "lastWriteMs": s.last_write_ms,
                    "authors": authors,
                    "forks": forks,
                })
            })
            .collect();
        json!({"scopes": scopes, "retention": self.retention})
    }
}

impl Drop for Space {
    fn drop(&mut self) {
        if let Err(e) = self.save() {
            eprintln!("claudio-mesh: could not save the space's state: {e:#}");
        }
    }
}

type Job = Box<dyn FnOnce(&mut Space) + Send>;

/// The space's jobs that peers' frames started and that have not finished, per peer and in all.
#[derive(Clone, Default)]
pub struct Gate {
    inner: std::sync::Arc<std::sync::Mutex<GateCounts>>,
}

#[derive(Default)]
struct GateCounts {
    per: std::collections::HashMap<String, usize>,
    total: usize,
}

/// One job let through a [`Gate`]: it is counted until this is dropped.
pub struct Permit {
    gate: Gate,
    device: String,
}

impl Gate {
    /// A permit for one more job of `device`, unless it already has `per_peer` or all have `total`.
    pub fn take(&self, device: &str, per_peer: usize, total: usize) -> Option<Permit> {
        let mut g = self.inner.lock().unwrap();
        let mine = g.per.get(device).copied().unwrap_or(0);
        if mine >= per_peer || g.total >= total {
            return None;
        }
        g.per.insert(device.to_string(), mine + 1);
        g.total += 1;
        Some(Permit { gate: self.clone(), device: device.to_string() })
    }

    /// Jobs counted now, of `device` and in all
    pub fn counts(&self, device: &str) -> (usize, usize) {
        let g = self.inner.lock().unwrap();
        (g.per.get(device).copied().unwrap_or(0), g.total)
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        let mut g = self.gate.inner.lock().unwrap();
        g.total = g.total.saturating_sub(1);
        if let Some(n) = g.per.get_mut(&self.device) {
            *n -= 1;
            if *n == 0 {
                g.per.remove(&self.device);
            }
        }
    }
}

/// The space on a thread of its own: jobs run one at a time, in order, and the daemon awaits
/// their answers without holding a lock or a runtime worker. `state.json` and the `.idx` files are
/// saved at most once a second, and when the thread ends.
#[derive(Clone)]
pub struct Handle {
    tx: std::sync::mpsc::Sender<Job>,
    /// Jobs sent and not yet run
    queued: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

impl Handle {
    pub fn spawn(mut space: Space) -> Handle {
        let (tx, rx) = std::sync::mpsc::channel::<Job>();
        let queued = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let q = queued.clone();
        std::thread::Builder::new()
            .name("claudio-mesh-mine".into())
            .spawn(move || {
                let mut saved = std::time::Instant::now();
                loop {
                    match rx.recv_timeout(std::time::Duration::from_secs(1)) {
                        Ok(job) => {
                            q.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
                            job(&mut space)
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                    if saved.elapsed() >= std::time::Duration::from_secs(1) {
                        saved = std::time::Instant::now();
                        if let Err(e) = space.save() {
                            eprintln!("claudio-mesh: could not save the space's state: {e:#}");
                        }
                    }
                }
            })
            .expect("starting the space's thread");
        Handle { tx, queued }
    }

    /// Jobs waiting for the space's thread
    pub fn queued(&self) -> usize {
        self.queued.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Runs `f` on the space's thread and returns its answer.
    pub async fn run<R: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Space) -> R + Send + 'static,
    ) -> Result<R> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.queued.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.tx
            .send(Box::new(move |s: &mut Space| {
                let _ = tx.send(f(s));
            }))
            .map_err(|_| anyhow!("the space's thread stopped"))?;
        rx.await.map_err(|_| anyhow!("the space's thread stopped"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// The wall clock the merges of these tests run at: after every op they write
    const NOW: u64 = 1_800_000_000_000;

    struct World {
        a: SecretKey,
        b: SecretKey,
        key: SpaceKey,
        scope: String,
        dirs: Vec<PathBuf>,
    }

    impl Drop for World {
        fn drop(&mut self) {
            for d in &self.dirs {
                let _ = std::fs::remove_dir_all(d);
            }
        }
    }

    fn world() -> World {
        let person = SecretKey::generate();
        let key = space_key(&crate::profile::derive_key(&person));
        let scope = scope_id(&key, "github.com/acme/board");
        World { a: SecretKey::generate(), b: SecretKey::generate(), key, scope, dirs: Vec::new() }
    }

    impl World {
        fn dir(&mut self, tag: &str) -> PathBuf {
            static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let d = std::env::temp_dir().join(format!("cm-mine-{tag}-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            self.dirs.push(d.clone());
            d.join(MINE_DIR)
        }

        fn known(&self) -> impl Fn(&str) -> bool + use<> {
            let set: HashSet<String> = [pk_hex(&self.a.public()), pk_hex(&self.b.public())].into();
            move |d: &str| set.contains(d)
        }

        fn post(&self, s: &mut Space, who: &SecretKey, text: &str, now: u64) -> Op {
            s.append(
                &self.key,
                who,
                &self.scope,
                Some("chat-1".into()),
                &json!({"kind": "post", "text": text}),
                now,
            )
            .unwrap()
        }
    }

    fn texts(v: &Value) -> Vec<String> {
        v["ops"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| o["payload"]["text"].as_str().unwrap().to_string())
            .collect()
    }

    fn all(s: &Space, w: &World) -> Value {
        s.read(&w.key, &w.scope, &BTreeMap::new(), MAX_READ, &|_| false).unwrap()
    }

    fn files_under(dir: &Path) -> Vec<PathBuf> {
        let mut out = Vec::new();
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                out.extend(files_under(&p));
            } else {
                out.push(p);
            }
        }
        out
    }

    #[test]
    fn the_space_key_and_scope_are_the_persons_and_a_payload_opens_only_with_its_key_author_scope_and_seq() {
        let mut w = world();
        let person = SecretKey::generate();
        let pk = crate::profile::derive_key(&person);
        assert_eq!(*space_key(&pk), *space_key(&pk));
        // Not the profile key itself: a key of its own
        assert_ne!(*space_key(&pk), *pk);
        // Two clones, one scope; another person's space key gives another scope
        assert_eq!(scope_id(&w.key, "github.com/acme/board"), w.scope);
        let other = space_key(&crate::profile::derive_key(&SecretKey::generate()));
        assert_ne!(scope_id(&other, "github.com/acme/board"), w.scope);
        assert!(is_id(&w.scope));

        let dir = w.dir("seal");
        let mut s = Space::open(&dir).unwrap();
        let op = w.post(&mut s, &w.a, "plain-secret-words", 1_000);
        assert_eq!(open(&w.key, &op).unwrap()["text"], json!("plain-secret-words"));
        assert!(open(&other, &op).is_err());
        let mut moved = op.clone();
        moved.scope = scope_id(&w.key, "github.com/acme/other");
        assert!(open(&w.key, &moved).is_err());
        let mut reseq = op.clone();
        reseq.seq = 2;
        assert!(open(&w.key, &reseq).is_err());
        let mut reauthor = op.clone();
        reauthor.device = pk_hex(&w.b.public());
        assert!(open(&w.key, &reauthor).is_err());
        drop(s);
        // Neither the plaintext, the key nor the repository's name is on disk
        for f in files_under(dir.parent().unwrap()) {
            let bytes = std::fs::read(&f).unwrap();
            let text = String::from_utf8_lossy(&bytes);
            assert!(!text.contains("plain-secret-words"), "{}", f.display());
            assert!(!text.contains("acme"), "{}", f.display());
            assert!(!bytes.windows(32).any(|win| win == &w.key[..]), "{}", f.display());
            let mode = std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&f).unwrap().permissions());
            assert_eq!(mode & 0o777, 0o600, "{}", f.display());
        }
    }

    #[test]
    fn a_tampered_or_foreign_op_is_refused() {
        let mut w = world();
        let mut a = Space::open(&w.dir("tamper-a")).unwrap();
        let op = w.post(&mut a, &w.a, "hello", 1_000);
        let device = op.device.clone();
        let mut b = Space::open(&w.dir("tamper-b")).unwrap();
        let known = w.known();

        let mut tampered = op.clone();
        tampered.sealed =
            seal(&w.key, &device, &w.scope, 1, &json!({"kind": "post", "text": "evil"})).unwrap();
        let r = b.merge(&w.scope, &device, vec![tampered], Some(&w.key), &known, false, NOW);
        assert!(r.added.is_empty() && r.refused[0].contains("signature"), "{:?}", r.refused);

        let mut resigned_chat = op.clone();
        resigned_chat.chat = Some("chat-2".into());
        assert!(
            b.merge(&w.scope, &device, vec![resigned_chat], Some(&w.key), &known, false, NOW)
                .added
                .is_empty()
        );

        // A stranger's op, though well signed by its own key
        let stranger = SecretKey::generate();
        let mut c = Space::open(&w.dir("tamper-c")).unwrap();
        let foreign = w.post(&mut c, &stranger, "hi", 1_000);
        let r = b.merge(&w.scope, &foreign.device, vec![foreign.clone()], Some(&w.key), &known, false, NOW);
        assert!(r.refused[0].contains("not a device of this person"), "{:?}", r.refused);

        // Sealed under another person's space key: refused once the key is held, kept without it
        let other = space_key(&crate::profile::derive_key(&SecretKey::generate()));
        let mut d = Space::open(&w.dir("tamper-d")).unwrap();
        let wrong =
            d.append(&other, &w.b, &w.scope, None, &json!({"kind": "post", "text": "x"}), 1_000).unwrap();
        let r = b.merge(&w.scope, &wrong.device.clone(), vec![wrong], Some(&w.key), &known, false, NOW);
        assert!(r.refused[0].contains("does not open"), "{:?}", r.refused);

        let r = b.merge(&w.scope, &device, vec![op], Some(&w.key), &known, false, NOW);
        assert_eq!(r.added.len(), 1);
        assert_eq!(texts(&all(&b, &w)), ["hello"]);
    }

    #[test]
    fn a_revoked_authors_ops_are_kept_and_left_out_whatever_the_order() {
        let mut w = world();
        let mut b = Space::open(&w.dir("revoked-b")).unwrap();
        let mut a = Space::open(&w.dir("revoked-a")).unwrap();
        let a1 = w.post(&mut a, &w.a, "before", 1_000);
        let a2 = w.post(&mut a, &w.a, "after", 2_000);
        let mine = w.post(&mut b, &w.b, "mine", 1_500);
        let a_id = a1.device.clone();
        let known = w.known();
        let revoked: HashSet<String> = [a_id.clone()].into();
        let hidden = |d: &str| revoked.contains(d);

        // The op, then the revocation
        b.merge(&w.scope, &a_id, vec![a1.clone()], Some(&w.key), &known, false, NOW);
        assert_eq!(texts(&all(&b, &w)), ["before", "mine"]);
        // The revocation, then an op: still taken (kept) and still left out
        b.merge(&w.scope, &a_id, vec![a2.clone()], Some(&w.key), &known, false, NOW);
        let r = b.read(&w.key, &w.scope, &BTreeMap::new(), 100, &hidden).unwrap();
        assert_eq!(texts(&r), ["mine"]);
        assert_eq!(r["hidden"], json!([{"device": a_id, "ops": 2}]));
        assert_eq!(b.count(&w.scope, &a_id), 2);
        // Still summarised: kept like any op, so every device ends with the same set
        let sum = b.summary();
        assert_eq!(sum[0][0].1.len(), 2);
        assert_eq!(b.scopes_of(std::slice::from_ref(&a_id)), vec![w.scope.clone()]);

        // Another device that learns of both in the other order shows the same
        let mut c = Space::open(&w.dir("revoked-c")).unwrap();
        c.merge(&w.scope, &a_id, vec![a1, a2], Some(&w.key), &known, false, NOW);
        c.merge(&w.scope, &mine.device.clone(), vec![mine], Some(&w.key), &known, false, NOW);
        let rc = c.read(&w.key, &w.scope, &BTreeMap::new(), 100, &hidden).unwrap();
        assert_eq!(rc["ops"], r["ops"]);
        assert_eq!(rc["hidden"], r["hidden"]);
    }

    #[test]
    fn the_run_check_takes_only_an_op_that_follows_the_head() {
        let mut w = world();
        let mut a = Space::open(&w.dir("run-a")).unwrap();
        let ops: Vec<Op> = (0..4).map(|i| w.post(&mut a, &w.a, &format!("p{i}"), 1_000 + i)).collect();
        let dev = ops[0].device.clone();
        let known = w.known();
        let mut b = Space::open(&w.dir("run-b")).unwrap();

        // A gap without an anchor: nothing past it is taken, and the caller is told to ask
        let r = b.merge(&w.scope, &dev, vec![ops[2].clone()], Some(&w.key), &known, false, NOW);
        assert!(r.added.is_empty() && r.behind);
        // In order: taken; again: nothing new and no complaint
        let r = b.merge(&w.scope, &dev, ops[..2].to_vec(), Some(&w.key), &known, false, NOW);
        assert_eq!(r.added.len(), 2);
        let r = b.merge(&w.scope, &dev, ops[..2].to_vec(), Some(&w.key), &known, false, NOW);
        assert!(r.added.is_empty() && r.refused.is_empty() && !r.behind);

        // A fork: another op 3 signed by the same author on another prev
        let mut fork = ops[2].clone();
        fork.prev = Some(H(ops[0].hash()));
        fork.sig = sign(&w.a, OP_DOMAIN, &fork.unsigned());
        let r = b.merge(&w.scope, &dev, vec![fork], Some(&w.key), &known, false, NOW);
        assert!(r.refused[0].contains("prev"), "{:?}", r.refused);
        // An op 1 that names a prev is badly shaped
        let mut shaped = ops[0].clone();
        shaped.prev = Some(H(ops[1].hash()));
        shaped.sig = sign(&w.a, OP_DOMAIN, &shaped.unsigned());
        assert!(shaped.check().is_err());

        let r = b.merge(&w.scope, &dev, ops[2..].to_vec(), Some(&w.key), &known, false, NOW);
        assert_eq!(r.added.len(), 2);
        assert_eq!(texts(&all(&b, &w)), ["p0", "p1", "p2", "p3"]);
        // And the run survives a restart, checked again
        drop(b);
        let b = Space::open(&w.dirs[1].join(MINE_DIR)).unwrap();
        assert_eq!(b.head(&w.scope, &dev), 4);
    }

    #[test]
    fn a_device_below_anothers_floor_anchors_on_the_first_op_and_shows_the_gap() {
        let mut w = world();
        let mut a = Space::open(&w.dir("anchor-a")).unwrap();
        for i in 0..10 {
            w.post(&mut a, &w.a, &format!("p{i}"), 1_000 + i);
        }
        let dev = pk_hex(&w.a.public());
        let known = w.known();
        // A device that cleared, then got more: its floor is 9
        let mut b = Space::open(&w.dir("anchor-b")).unwrap();
        let (page, _) = a.serve(&w.scope, &dev, 0).unwrap();
        b.merge(&w.scope, &dev, page[..8].to_vec(), Some(&w.key), &known, false, NOW);
        b.clear(&w.scope).unwrap();
        b.merge(&w.scope, &dev, page[8..].to_vec(), Some(&w.key), &known, false, NOW);
        let sum = b.summary();
        assert_eq!(sum[0][0].1, vec![(dev.clone(), 9, 10, page[9].hash())]);

        // C holds nothing: it asks above 0 and B serves from its floor
        let mut c = Space::open(&w.dir("anchor-c")).unwrap();
        let (page, more) = b.serve(&w.scope, &dev, 0).unwrap();
        assert_eq!((page.first().unwrap().seq, page.len(), more), (9, 2, false));
        // Without the anchor rule the run waits for what it lacks
        assert!(c.merge(&w.scope, &dev, page.clone(), Some(&w.key), &known, false, NOW).behind);
        let r = c.merge(&w.scope, &dev, page, Some(&w.key), &known, true, NOW);
        assert_eq!(r.added.len(), 2);
        let read = all(&c, &w);
        assert_eq!(texts(&read), ["p8", "p9"]);
        assert_eq!(read["gaps"], json!([{"device": dev, "from": 1, "to": 8}]));
        assert_eq!(read["cursor"][&dev], json!(10));
        // The chain is checked from the anchor on: a forged op 11 on a wrong prev is refused
        let next = w.post(&mut a, &w.a, "p10", 2_000);
        let mut bad = next.clone();
        bad.prev = Some(H("00".repeat(32)));
        bad.sig = sign(&w.a, OP_DOMAIN, &bad.unsigned());
        assert!(!c.merge(&w.scope, &dev, vec![bad], Some(&w.key), &known, true, NOW).refused.is_empty());
        assert_eq!(c.merge(&w.scope, &dev, vec![next], Some(&w.key), &known, false, NOW).added.len(), 1);
        // A device holding ops below a peer's floor keeps them, and shows the hole between
        let mut d = Space::open(&w.dir("anchor-d")).unwrap();
        let (low, _) = a.serve(&w.scope, &dev, 0).unwrap();
        d.merge(&w.scope, &dev, low[..3].to_vec(), Some(&w.key), &known, false, NOW);
        let (high, _) = c.serve(&w.scope, &dev, 3).unwrap();
        assert_eq!(d.merge(&w.scope, &dev, high, Some(&w.key), &known, true, NOW).added.len(), 3);
        let read = all(&d, &w);
        assert_eq!(texts(&read), ["p0", "p1", "p2", "p8", "p9", "p10"]);
        assert_eq!(read["gaps"], json!([{"device": dev, "from": 4, "to": 8}]));
        drop(d);
        let d = Space::open(&w.dirs[3].join(MINE_DIR)).unwrap();
        assert_eq!(texts(&all(&d, &w)), ["p0", "p1", "p2", "p8", "p9", "p10"]);
    }

    #[test]
    fn clear_keeps_the_head_so_nothing_is_asked_again_and_the_next_op_chains_to_it() {
        let mut w = world();
        let mut a = Space::open(&w.dir("clear-a")).unwrap();
        let ops: Vec<Op> = (0..5).map(|i| w.post(&mut a, &w.a, &format!("p{i}"), 1_000 + i)).collect();
        let dev = ops[0].device.clone();
        assert_eq!(a.clear(&w.scope).unwrap(), 5);
        assert_eq!(a.count(&w.scope, &dev), 0);
        assert_eq!(a.head(&w.scope, &dev), 5);
        assert!(texts(&all(&a, &w)).is_empty());
        // The summary still says 5, from a floor of 6: a peer with 5 sees nothing to send or ask
        assert_eq!(a.summary()[0][0].1, vec![(dev.clone(), 6, 5, ops[4].hash())]);
        // Old ops served again by a peer are not taken back
        let known = w.known();
        let r = a.merge(&w.scope, &dev, ops.clone(), Some(&w.key), &known, false, NOW);
        assert!(r.added.is_empty() && r.refused.is_empty());
        // Across a restart too, from state.json alone
        let dir = w.dirs[0].join(MINE_DIR);
        drop(a);
        assert!(!dir.join(&w.scope).join(format!("{dev}.log")).exists());
        let mut a = Space::open(&dir).unwrap();
        assert_eq!(a.head(&w.scope, &dev), 5);
        let six = w.post(&mut a, &w.a, "p5", 2_000);
        assert_eq!((six.seq, six.prev.clone().unwrap().0), (6, ops[4].hash()));
        // A device that held 1..5 takes op 6 as following its own head
        let mut b = Space::open(&w.dir("clear-b")).unwrap();
        b.merge(&w.scope, &dev, ops, Some(&w.key), &known, false, NOW);
        assert_eq!(b.merge(&w.scope, &dev, vec![six], Some(&w.key), &known, false, NOW).added.len(), 1);
        let read = all(&a, &w);
        assert_eq!(texts(&read), ["p5"]);
        assert_eq!(read["gaps"], json!([{"device": dev, "from": 1, "to": 5}]));
    }

    #[test]
    fn no_retention_applies_by_default_and_each_part_applies_only_when_switched_on() {
        let mut w = world();
        let dir = w.dir("retention");
        let mut s = Space::open(&dir).unwrap().no_sync();
        let now = 400 * DAY_MS;
        let old = now - 40 * DAY_MS;
        // 10,000 ops older than 30 days, and no mine.configure
        let dev = pk_hex(&w.a.public());
        let mut ops = Vec::new();
        for i in 0..10_000u64 {
            let op = w.post(&mut s, &w.a, &format!("p{i}"), old + i);
            if i < 2 {
                ops.push(op);
            }
        }
        assert_eq!(s.retention(), Retention::default());
        assert_eq!(s.apply_retention(now).unwrap(), 0);
        drop(s);
        let mut s = Space::open(&dir).unwrap();
        assert_eq!(s.count(&w.scope, &dev), 10_000);
        assert_eq!(s.apply_retention(now).unwrap(), 0);

        // By age: a preview says how much first, and nothing is dropped by it
        let by_age = Retention { max_age_days: Some(30), ..Default::default() };
        assert_eq!(s.preview(&by_age, now).unwrap(), 10_000);
        assert_eq!(s.count(&w.scope, &dev), 10_000);
        let recent = w.post(&mut s, &w.a, "recent", now - DAY_MS);
        assert_eq!(s.configure(by_age, now).unwrap(), 10_000);
        assert_eq!(texts(&all(&s, &w)), ["recent"]);
        assert_eq!((s.head(&w.scope, &dev), s.count(&w.scope, &dev)), (10_001, 1));
        // Off again: what is new stays
        s.configure(Retention::default(), now).unwrap();
        for i in 0..5 {
            w.post(&mut s, &w.a, &format!("n{i}"), now + i);
        }
        assert_eq!(s.count(&w.scope, &dev), 6);
        let _ = recent;

        // By count, all devices together, the oldest first
        let known = w.known();
        let mut b = Space::open(&w.dir("retention-b")).unwrap();
        let b_op = w.post(&mut b, &w.b, "from-b", now - 1);
        s.merge(&w.scope, &b_op.device.clone(), vec![b_op], Some(&w.key), &known, false, NOW);
        assert_eq!(
            s.configure(Retention { max_ops_per_scope: Some(3), ..Default::default() }, now).unwrap(),
            4
        );
        assert_eq!(texts(&all(&s, &w)), ["n2", "n3", "n4"]);
        s.configure(Retention::default(), now).unwrap();

        // By scope: the least recently written goes whole
        let other = scope_id(&w.key, "github.com/acme/other");
        s.append(&w.key, &w.a, &other, None, &json!({"kind": "note", "text": "newer"}), now + 100).unwrap();
        assert_eq!(
            s.configure(Retention { max_scopes: Some(1), ..Default::default() }, now + 200).unwrap(),
            3
        );
        assert!(texts(&all(&s, &w)).is_empty());
        assert_eq!(s.count(&other, &dev), 1);
        // A retention of 0 is refused: off is null
        assert!(s.configure(Retention { max_age_days: Some(0), ..Default::default() }, now).is_err());
        let _ = ops;
    }

    #[test]
    fn a_log_rewrite_is_atomic_and_the_idx_is_rebuilt_when_missing_or_bad() {
        let mut w = world();
        let dir = w.dir("atomic");
        let mut s = Space::open(&dir).unwrap().no_sync();
        for i in 0..3000u64 {
            w.post(&mut s, &w.a, &format!("p{i}"), 1_000 + i);
        }
        let dev = pk_hex(&w.a.public());
        drop(s);
        let log = dir.join(&w.scope).join(format!("{dev}.log"));
        let idx = dir.join(&w.scope).join(format!("{dev}.idx"));
        let before = std::fs::read(&log).unwrap();
        assert!(idx.exists());

        // A rewrite a crash cut before its rename leaves a temporary file: the log is whole
        std::fs::write(log.with_file_name(format!("{dev}.log.tmp")), &before[..before.len() / 3]).unwrap();
        let s = Space::open(&dir).unwrap();
        assert_eq!(s.count(&w.scope, &dev), 3000);
        assert!(!log.with_file_name(format!("{dev}.log.tmp")).exists());
        drop(s);

        // The .idx gone: rebuilt from the log, and a read from the middle seeks with it
        std::fs::remove_file(&idx).unwrap();
        let s = Space::open(&dir).unwrap();
        assert!(idx.exists());
        let a = s.author(&w.scope, &dev).unwrap().clone();
        assert_eq!(a.marks.len(), 3);
        assert_eq!(a.marks[2].0, 2049);
        let mut after = BTreeMap::new();
        after.insert(dev.clone(), 2500u64);
        let r = s.read(&w.key, &w.scope, &after, 2, &|_| false).unwrap();
        assert_eq!(texts(&r), ["p2500", "p2501"]);
        assert_eq!(r["more"], json!(true));
        drop(s);

        // A garbled state.json neither keeps the space from opening nor loses what the logs hold
        let state = std::fs::read(dir.join(STATE_FILE)).unwrap();
        std::fs::write(dir.join(STATE_FILE), b"{not json").unwrap();
        assert_eq!(Space::open(&dir).unwrap().count(&w.scope, &dev), 3000);
        std::fs::write(dir.join(STATE_FILE), state).unwrap();

        // A garbled .idx is no worse than none
        std::fs::write(&idx, b"garbage").unwrap();
        let s = Space::open(&dir).unwrap();
        assert_eq!(s.author(&w.scope, &dev).unwrap(), &a);
        drop(s);

        // A torn tail is cut, and an .idx that covers more than the log is not trusted
        let f = OpenOptions::new().append(true).open(&log).unwrap();
        f.set_len(before.len() as u64 - 10).unwrap();
        let s = Space::open(&dir).unwrap();
        assert_eq!(s.count(&w.scope, &dev), 2999);
        drop(s);

        // A forged op at the end of the log, signed by nobody, is cut on load
        let mut s = Space::open(&dir).unwrap();
        let mut forged = w.post(&mut s, &w.a, "real", 9_000);
        drop(s);
        let f = OpenOptions::new().write(true).open(&log).unwrap();
        let len = std::fs::metadata(&log).unwrap().len();
        f.set_len(len - frame(&forged).unwrap().len() as u64).unwrap();
        forged.sealed =
            seal(&w.key, &dev, &w.scope, forged.seq, &json!({"kind": "post", "text": "forged"})).unwrap();
        OpenOptions::new().append(true).open(&log).unwrap().write_all(&frame(&forged).unwrap()).unwrap();
        let s = Space::open(&dir).unwrap();
        assert_eq!(s.count(&w.scope, &dev), 2999);

        // A rewrite (a retention) replaces the file whole, through a temporary file renamed over it
        let mut s = s;
        s.configure(Retention { max_ops_per_scope: Some(10), ..Default::default() }, 10_000).unwrap();
        assert_eq!(s.count(&w.scope, &dev), 10);
        assert!(!log.with_file_name(format!("{dev}.log.tmp")).exists());
        drop(s);
        let s = Space::open(&dir).unwrap();
        assert_eq!(s.count(&w.scope, &dev), 10);
        assert_eq!(s.head(&w.scope, &dev), 2999);
    }

    #[test]
    fn three_hundred_scopes_go_in_two_summary_frames_and_a_catch_up_comes_in_pages() {
        let mut w = world();
        let mut s = Space::open(&w.dir("pages")).unwrap().no_sync();
        for i in 0..300 {
            let scope = scope_id(&w.key, &format!("github.com/acme/r{i}"));
            s.append(&w.key, &w.a, &scope, None, &json!({"kind": "post", "text": "x"}), 1_000).unwrap();
        }
        let frames = s.summary();
        assert_eq!(frames.iter().map(Vec::len).collect::<Vec<_>>(), [256, 44]);
        for f in &frames {
            let ctl = crate::wire::Ctl::MineSummary {
                scopes: f
                    .iter()
                    .map(|(sc, a)| {
                        (
                            crate::wire::Id(sc.clone()),
                            a.iter()
                                .map(|(d, l, h, x)| {
                                    (crate::wire::Id(d.clone()), *l, *h, crate::wire::Id(x.clone()))
                                })
                                .collect(),
                        )
                    })
                    .collect(),
                last: true,
            };
            assert!(postcard::to_allocvec(&ctl).unwrap().len() < crate::wire::MAX_FRAME);
        }

        // 1,300 ops of one author: pages of 512, 512 and 276
        let dev = pk_hex(&w.a.public());
        for i in 0..1_300u64 {
            w.post(&mut s, &w.a, &format!("p{i}"), 2_000 + i);
        }
        let mut after = 0;
        let mut sizes = Vec::new();
        loop {
            let (page, more) = s.serve(&w.scope, &dev, after).unwrap();
            sizes.push(page.len());
            after = page.last().map_or(after, |o| o.seq);
            if !more {
                break;
            }
        }
        assert_eq!(sizes, [512, 512, 276]);
        assert_eq!(after, 1_300);
        // A big page stays under the frame cap
        let big = json!({"kind": "post", "text": "y".repeat(60_000)});
        let other = scope_id(&w.key, "github.com/acme/big");
        for _ in 0..80 {
            s.append(&w.key, &w.a, &other, None, &big, 3_000).unwrap();
        }
        let (page, more) = s.serve(&other, &dev, 0).unwrap();
        assert!(more && page.len() < 80);
        let ctl = crate::wire::Ctl::MineOps {
            scope: crate::wire::Id(other),
            device: crate::wire::Id(dev),
            ops: page,
            more: Some(true),
        };
        assert!(postcard::to_allocvec(&ctl).unwrap().len() < crate::wire::MAX_FRAME);
        // A payload over the bound is refused with the reason
        let huge = json!({"kind": "post", "text": "z".repeat(MAX_PAYLOAD)});
        assert_eq!(s.append(&w.key, &w.a, &w.scope, None, &huge, 4_000).unwrap_err().0, "too-large");
    }
    fn log_of(dir: &Path, w: &World, who: &SecretKey) -> PathBuf {
        dir.join(&w.scope).join(format!("{}.log", pk_hex(&who.public())))
    }

    /// Review H1: `mine.read` limited the count of a page, never its bytes, so 256 posts of 32 KiB
    /// passed the core's 8 MiB line and the core dropped its socket on every fold.
    #[test]
    fn a_read_page_stops_at_about_four_mib_of_ops_and_says_more() {
        let mut w = world();
        let mut s = Space::open(&w.dir("read-bytes")).unwrap().no_sync();
        let long = "y".repeat(32 << 10);
        for i in 0..300u64 {
            w.post(&mut s, &w.a, &format!("{i:03}{long}"), 1_000 + i);
        }
        let mut after = BTreeMap::new();
        let mut seen = Vec::new();
        let mut pages = 0;
        loop {
            let r = s.read(&w.key, &w.scope, &after, MAX_READ, &|_| false).unwrap();
            let line = serde_json::to_vec(&r).unwrap().len();
            assert!(line <= READ_BYTES + (MAX_PAYLOAD + 1024), "a page of {line} bytes");
            let ops = r["ops"].as_array().unwrap();
            assert!(!ops.is_empty(), "a page holds at least one op");
            seen.extend(ops.iter().map(|o| o["payload"]["text"].as_str().unwrap()[..3].to_string()));
            pages += 1;
            after = serde_json::from_value(r["cursor"].clone()).unwrap();
            if r["more"] != json!(true) {
                break;
            }
        }
        assert!(pages >= 3, "{pages} pages");
        assert_eq!(seen, (0..300).map(|i| format!("{i:03}")).collect::<Vec<_>>());
    }

    /// Review H2: a short write (a full disk) left a partial frame that nothing cut, and the next
    /// append landed after it at an offset memory did not know.
    #[test]
    fn a_short_write_leaves_the_log_as_it_was_and_the_next_append_follows() {
        let mut w = world();
        let dir = w.dir("short-write");
        let mut s = Space::open(&dir).unwrap();
        w.post(&mut s, &w.a, "p0", 1_000);
        w.post(&mut s, &w.a, "p1", 1_001);
        let len = std::fs::metadata(log_of(&dir, &w, &w.a)).unwrap().len();
        s.faults.short_write = Some(10);
        let e = s.append(&w.key, &w.a, &w.scope, None, &json!({"kind": "post", "text": "lost"}), 1_002);
        assert_eq!(e.unwrap_err().0, "bad-state");
        assert_eq!(std::fs::metadata(log_of(&dir, &w, &w.a)).unwrap().len(), len, "the partial frame is cut");
        s.faults.short_write = None;
        let p2 = w.post(&mut s, &w.a, "p2", 1_003);
        assert_eq!(p2.seq, 3, "the failed op took no seq");
        let r = all(&s, &w);
        assert_eq!(texts(&r), ["p0", "p1", "p2"]);
        assert_eq!(r["cursor"][pk_hex(&w.a.public())], json!(3));
        drop(s);
        let s = Space::open(&dir).unwrap();
        assert_eq!(
            (s.count(&w.scope, &pk_hex(&w.a.public())), s.head(&w.scope, &pk_hex(&w.a.public()))),
            (3, 3)
        );
        assert_eq!(texts(&all(&s, &w)), ["p0", "p1", "p2"]);
    }

    /// Review H2: when only the sync failed, a whole op stayed in the file that memory did not
    /// know, and the next op took the same seq: two ops at seq 3 on disk, the second cut at start.
    #[test]
    fn a_failed_sync_leaves_no_op_in_the_log_that_memory_does_not_know() {
        let mut w = world();
        let dir = w.dir("sync-fails");
        let mut s = Space::open(&dir).unwrap();
        w.post(&mut s, &w.a, "p0", 1_000);
        w.post(&mut s, &w.a, "p1", 1_001);
        s.faults.sync_fails = true;
        let e = s.append(&w.key, &w.a, &w.scope, None, &json!({"kind": "post", "text": "unsynced"}), 1_002);
        assert_eq!(e.unwrap_err().0, "bad-state");
        s.faults.sync_fails = false;
        let p2 = w.post(&mut s, &w.a, "p2", 1_003);
        assert_eq!(p2.seq, 3);
        assert_eq!(texts(&all(&s, &w)), ["p0", "p1", "p2"]);
        drop(s);
        let s = Space::open(&dir).unwrap();
        assert_eq!(texts(&all(&s, &w)), ["p0", "p1", "p2"], "nothing is cut at start");
    }

    /// Review H2: a log the failed write could not be cut back on takes no more writes, so it
    /// never holds an op after bytes memory does not know; a restart cuts it and it writes again.
    #[test]
    fn a_log_whose_cut_fails_takes_no_more_writes_until_the_space_opens_again() {
        let mut w = world();
        let dir = w.dir("cut-fails");
        let mut s = Space::open(&dir).unwrap();
        let p0 = w.post(&mut s, &w.a, "p0", 1_000);
        s.faults.short_write = Some(7);
        s.faults.truncate_fails = true;
        assert!(
            s.append(&w.key, &w.a, &w.scope, None, &json!({"kind": "post", "text": "x"}), 1_001).is_err()
        );
        s.faults = Faults::default();
        let e =
            s.append(&w.key, &w.a, &w.scope, None, &json!({"kind": "post", "text": "y"}), 1_002).unwrap_err();
        assert!(e.1.contains("no more"), "{}", e.1);
        // A peer's op for that log is not stored either
        let mut b = Space::open(&w.dir("cut-fails-b")).unwrap();
        b.merge(&w.scope, &p0.device.clone(), vec![p0], Some(&w.key), &w.known(), false, NOW);
        let theirs = w.post(&mut b, &w.a, "from-b", 1_003);
        let r = s.merge(&w.scope, &theirs.device.clone(), vec![theirs], Some(&w.key), &w.known(), false, NOW);
        assert!(r.added.is_empty() && !r.refused.is_empty());
        // Another author's log still writes
        w.post(&mut s, &w.b, "other-author", 1_004);
        drop(s);
        let mut s = Space::open(&dir).unwrap();
        assert_eq!(w.post(&mut s, &w.a, "p1", 1_005).seq, 2);
        assert_eq!(texts(&all(&s, &w)), ["p0", "other-author", "p1"]);
    }

    /// Review H2: `open` took the log's head over the one in `state.json` whenever the log still
    /// held something, so a log cut at start let this device sign seqs it had already sent.
    #[test]
    fn open_never_lets_an_authors_head_fall_below_the_one_in_state_json() {
        let mut w = world();
        let dir = w.dir("head-floor");
        let mut s = Space::open(&dir).unwrap();
        let ops: Vec<Op> = (0..5).map(|i| w.post(&mut s, &w.a, &format!("p{i}"), 1_000 + i)).collect();
        drop(s);
        // The last two frames lost (a disk that lied about a sync); state.json still says 5
        let log = log_of(&dir, &w, &w.a);
        let cut: u64 = ops[3..].iter().map(|o| frame(o).unwrap().len() as u64).sum();
        let len = std::fs::metadata(&log).unwrap().len();
        OpenOptions::new().write(true).open(&log).unwrap().set_len(len - cut).unwrap();
        let mut s = Space::open(&dir).unwrap();
        let dev = pk_hex(&w.a.public());
        assert_eq!((s.head(&w.scope, &dev), s.count(&w.scope, &dev)), (5, 3));
        let six = w.post(&mut s, &w.a, "p5", 2_000);
        assert_eq!((six.seq, six.prev.clone().unwrap().0), (6, ops[4].hash()));
        let r = all(&s, &w);
        assert_eq!(texts(&r), ["p0", "p1", "p2", "p5"]);
        assert_eq!(r["gaps"], json!([{"device": dev, "from": 4, "to": 5}]));
        drop(s);
        let s = Space::open(&dir).unwrap();
        assert_eq!((s.head(&w.scope, &dev), s.count(&w.scope, &dev)), (6, 4));
    }

    /// Review H2 and L1: `read` stopped at a frame it could not read and moved the cursor to the
    /// head anyway, so the core skipped what lay behind it for good. Damage inside what the `.idx`
    /// covered was not found at start either.
    #[test]
    fn a_damaged_frame_never_lets_the_cursor_pass_and_is_found_at_start() {
        let mut w = world();
        let dir = w.dir("damaged");
        let mut s = Space::open(&dir).unwrap().no_sync();
        let dev = pk_hex(&w.a.public());
        let ops: Vec<Op> = (0..3000u64).map(|i| w.post(&mut s, &w.a, &format!("p{i}"), 1_000 + i)).collect();
        s.save().unwrap();
        // Garble op 1,500's length prefix, inside what the .idx covers, while the space is open
        let log = log_of(&dir, &w, &w.a);
        let at: u64 = ops[..1499].iter().map(|o| frame(o).unwrap().len() as u64).sum();
        let mut bytes = std::fs::read(&log).unwrap();
        bytes[at as usize..at as usize + 4].copy_from_slice(&u32::MAX.to_le_bytes());
        std::fs::write(&log, &bytes).unwrap();
        let mut after = BTreeMap::new();
        let mut got = 0;
        loop {
            let r = s.read(&w.key, &w.scope, &after, MAX_READ, &|_| false).unwrap();
            got += r["ops"].as_array().unwrap().len();
            after = serde_json::from_value(r["cursor"].clone()).unwrap();
            if r["more"] != json!(true) {
                break;
            }
        }
        assert_eq!(got, 1499);
        assert_eq!(after.get(&dev), Some(&1499), "the cursor stops before the frame it could not read");
        drop(s);
        // At start the damage is found and cut, the head kept, and the read reports the gap
        let s = Space::open(&dir).unwrap();
        assert_eq!((s.count(&w.scope, &dev), s.head(&w.scope, &dev)), (1499, 3000));
        let mut after = BTreeMap::new();
        after.insert(dev.clone(), 1499u64);
        let r = s.read(&w.key, &w.scope, &after, MAX_READ, &|_| false).unwrap();
        assert_eq!(r["gaps"], json!([{"device": dev, "from": 1500, "to": 3000}]));
        assert_eq!(r["cursor"][&dev], json!(3000));
    }

    /// Review M1 and the owner's ruling 4: a device restored from a backup signs a second op at a
    /// seq it already used. `merge` skipped any `seq <= head` without comparing hashes, then refused
    /// the next op with only a log line. The fork is now found and reported, on both sides.
    #[test]
    fn a_restored_device_that_writes_again_is_reported_as_a_fork_on_both_sides() {
        let mut w = world();
        let dir_a = w.dir("fork-a");
        let mut a = Space::open(&dir_a).unwrap();
        let dev = pk_hex(&w.a.public());
        let one = w.post(&mut a, &w.a, "p1", 1_000);
        drop(a);
        // The backup, taken after op 1
        let backup = w.dir("fork-backup");
        copy_dir(&dir_a, &backup);
        let mut a = Space::open(&dir_a).unwrap();
        let two = w.post(&mut a, &w.a, "p2", 2_000);
        let three = w.post(&mut a, &w.a, "p3", 3_000);
        let mut b = Space::open(&w.dir("fork-b")).unwrap();
        let known = w.known();
        assert_eq!(
            b.merge(&w.scope, &dev, vec![one, two.clone(), three], Some(&w.key), &known, false, NOW)
                .added
                .len(),
            3
        );
        assert!(b.status()["scopes"][0]["forks"].as_array().unwrap().is_empty());

        // The restored copy writes a second op 2
        let mut restored = Space::open(&backup).unwrap();
        let two_again = w.post(&mut restored, &w.a, "p2-again", 4_000);
        let three_again = w.post(&mut restored, &w.a, "p3-again", 4_001);
        let r =
            b.merge(&w.scope, &dev, vec![two_again.clone(), three_again], Some(&w.key), &known, false, NOW);
        assert!(r.added.is_empty());
        let forks = b.status()["scopes"][0]["forks"].clone();
        assert_eq!(forks.as_array().unwrap().len(), 1, "{forks}");
        assert_eq!(
            (&forks[0]["device"], &forks[0]["seq"], &forks[0]["here"], &forks[0]["there"]),
            (&json!(dev), &json!(2), &json!(two.hash()), &json!(two_again.hash()))
        );
        assert_eq!(r.forks, vec![2, 3], "both of its ops sit at seqs held here");

        // The restored device meets the op it lost: the fork is reported there too, and it writes
        // no more on that chain
        let (page, _) = b.serve(&w.scope, &dev, 1).unwrap();
        let r = restored.merge(&w.scope, &dev, page, Some(&w.key), &known, false, NOW);
        assert!(r.added.is_empty());
        assert_eq!(restored.status()["scopes"][0]["forks"][0]["seq"], json!(2));
        let e = restored.append(&w.key, &w.a, &w.scope, None, &json!({"kind": "post", "text": "x"}), 5_000);
        assert_eq!(e.unwrap_err().0, "forked");
        // Reported across a restart, never silent
        drop(restored);
        let restored = Space::open(&backup).unwrap();
        assert_eq!(restored.status()["scopes"][0]["forks"][0]["seq"], json!(2));
        // Another author's ops at a held seq that match are no fork
        let again = b.serve(&w.scope, &dev, 0).unwrap().0;
        let mut c = Space::open(&w.dir("fork-c")).unwrap();
        c.merge(&w.scope, &dev, again.clone(), Some(&w.key), &known, false, NOW);
        assert!(c.merge(&w.scope, &dev, again, Some(&w.key), &known, false, NOW).forks.is_empty());
        assert!(c.status()["scopes"][0]["forks"].as_array().unwrap().is_empty());
    }

    /// A summary's head hash that differs from the one held at that seq: what the daemon asks for
    /// again so the signed op itself proves the fork.
    #[test]
    fn the_hash_at_a_held_seq_is_read_from_the_log_or_the_head() {
        let mut w = world();
        let mut s = Space::open(&w.dir("hash-at")).unwrap();
        let ops: Vec<Op> = (0..5).map(|i| w.post(&mut s, &w.a, &format!("p{i}"), 1_000 + i)).collect();
        let dev = pk_hex(&w.a.public());
        assert_eq!(s.hash_at(&w.scope, &dev, 3), Some(ops[2].hash()));
        assert_eq!(s.hash_at(&w.scope, &dev, 5), Some(ops[4].hash()));
        assert_eq!(s.hash_at(&w.scope, &dev, 6), None);
        s.clear(&w.scope).unwrap();
        assert_eq!(s.hash_at(&w.scope, &dev, 5), Some(ops[4].hash()), "the head's hash outlives a clear");
        assert_eq!(s.hash_at(&w.scope, &dev, 3), None);
        assert_eq!(s.summary()[0][0].1, vec![(dev, 6, 5, ops[4].hash())]);
    }

    /// Review M2: `merge` took any op's time as the clock, so one device of mine with a wrong clock
    /// dragged every device's clock into the future for good. The project log's two bounds apply.
    #[test]
    fn an_op_from_a_clock_far_ahead_is_refused_and_no_clock_is_dragged_forward() {
        let mut w = world();
        let now = 1_800_000_000_000u64;
        let mut a = Space::open(&w.dir("clock-a")).unwrap();
        let future = w.post(&mut a, &w.a, "from-2099", 4_070_908_800_000);
        let mut b = Space::open(&w.dir("clock-b")).unwrap();
        let known = w.known();
        let r = b.merge(&w.scope, &future.device.clone(), vec![future], Some(&w.key), &known, false, now);
        assert!(r.added.is_empty() && r.refused[0].contains("clock"), "{:?}", r.refused);
        assert_eq!(w.post(&mut b, &w.b, "mine", now).at_ms, now);
        // Five minutes ahead is taken (devices' clocks differ), but this device's clock stays its own
        let mut c = Space::open(&w.dir("clock-c")).unwrap();
        let soon = w.post(&mut c, &w.a, "soon", now + 5 * 60_000);
        assert_eq!(
            b.merge(&w.scope, &soon.device.clone(), vec![soon], Some(&w.key), &known, false, now).added.len(),
            1
        );
        assert_eq!(w.post(&mut b, &w.b, "mine-2", now + 1).at_ms, now + 1);
        // Within a minute it is taken on, so this device's next op sorts after it
        let mut d = Space::open(&w.dir("clock-d")).unwrap();
        let near = w.post(&mut d, &w.a, "near", now + 30_000);
        let mut e = Space::open(&w.dir("clock-e")).unwrap();
        assert_eq!(
            e.merge(&w.scope, &near.device.clone(), vec![near], Some(&w.key), &known, false, now).added.len(),
            1
        );
        assert_eq!(w.post(&mut e, &w.b, "after-near", now).at_ms, now + 30_000);
    }

    /// Review L5: the space key both sealed payloads and keyed the scope ids.
    #[test]
    fn the_scope_id_is_keyed_by_a_key_of_its_own_not_the_sealing_key() {
        let w = world();
        let share = "github.com/acme/board";
        assert_ne!(w.scope, blake3::keyed_hash(&w.key, share.as_bytes()).to_hex().to_string());
        assert_eq!(scope_id(&w.key, share), w.scope);
    }

    /// Review M7: every `MineOps` frame of a peer started a job on an unbounded queue. The gate
    /// lets a peer hold only so many at once, and every peer together only so many more.
    #[test]
    fn the_gate_bounds_one_peers_jobs_and_all_peers_jobs() {
        let g = Gate::default();
        let held: Vec<Permit> = (0..10).filter_map(|_| g.take("flood", 4, 6)).collect();
        assert_eq!(held.len(), 4);
        assert_eq!(g.counts("flood"), (4, 4));
        let other: Vec<Permit> = (0..10).filter_map(|_| g.take("quiet", 4, 6)).collect();
        assert_eq!(other.len(), 2, "the total bounds every peer together");
        drop(held);
        assert_eq!(g.counts("flood"), (0, 2));
        assert!(g.take("flood", 4, 6).is_some());
    }

    fn copy_dir(from: &Path, to: &Path) {
        mkdir(to).unwrap();
        for e in std::fs::read_dir(from).unwrap() {
            let e = e.unwrap();
            let dest = to.join(e.file_name());
            if e.path().is_dir() {
                copy_dir(&e.path(), &dest);
            } else {
                std::fs::copy(e.path(), dest).unwrap();
            }
        }
    }
}
