//! The person's profile (plan §7.6, "My configuration follows me"): the desired configuration of the
//! person's Claude accounts, as signed operations in the person's own log, synced only between the
//! person's devices.
//!
//! - **An item** is `<kind>:<name>` (`plugin:x@m`, `mcp:github`, `settings:model`, `file:CLAUDE.md`,
//!   …). The daemon checks the kind, the name and the size; the value is JSON it never reads. The
//!   core collects the items from the default account and applies them back (`packages/core/src/mesh/`).
//! - **An operation** sets or removes one item, in the shared scope or as an override for one device
//!   (platform-specific values: paths, binaries). It is signed by the device that wrote it, carries a
//!   hybrid logical clock, the op the writer saw (`base`) and where the change came from (`origin`).
//! - **Last writer wins per item and scope**, on `(atMs, counter, device id)`. A write of another
//!   device on the same base that lost is kept and shown as the item's `conflict`.
//! - **Sealed.** Every value is sealed with XChaCha20-Poly1305 under the person's profile key, so
//!   neither the disk nor a relay sees a value. The key is derived from the person key; a device
//!   enrolled without it receives the profile key from another device over their admitted session.
//!   Like the other keys it never touches the disk: the core's vault keeps it.
//! - **Compaction.** Only the latest op of each `(item, scope, author)` is kept: LWW and conflicts only
//!   look at those, and the log stays bounded by items × scopes × devices. The rule depends only on the
//!   set of ops, so devices that hold the same ops hold the same compacted log.
//! - **Ops of a revoked device** are kept and excluded from the projection, so every device shows the
//!   same profile whatever order the revocation and the op arrived in.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use anyhow::{Result, anyhow, bail};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::devlist::View;
use crate::keys::{
    FORMAT_VERSION, hexb, now_ms, pk_from_hex, pk_hex, random_bytes, sign, signed_msg, verify,
};

const OP_DOMAIN: &str = "claudio-mesh/profile-op";
const OP_ID_DOMAIN: &str = "claudio-mesh/profile-op-id";
const VALUE_DOMAIN: &str = "claudio-mesh/profile-value";
const SUMMARY_DOMAIN: &str = "claudio-mesh/profile-summary";
/// BLAKE3's key-derivation context for the profile key: globally unique, never reused elsewhere
const KEY_CONTEXT: &str = "claudio-mesh 2026-12-17 profile key v1";

/// The JSON of one value; a skill directory or a long `CLAUDE.md` fits, a cache does not
pub const MAX_VALUE: usize = 1 << 20;
/// Ops kept after compaction: thousands of items on a handful of devices
pub const MAX_OPS: usize = 16_384;
pub const MAX_NAME: usize = 512;
/// Writes in one `profile.write`
pub const MAX_WRITES: usize = 4096;
pub const PROFILE_FILE: &str = "profile.json";
/// Ops per frame are cut at about this many bytes, well under the 4 MiB frame cap
pub const CHUNK_BYTES: usize = 2 << 20;

pub type ProfileKey = Zeroizing<[u8; 32]>;

/// The profile key of a person: every device holding the person key derives the same one.
pub fn derive_key(person: &SecretKey) -> ProfileKey {
    let sk = Zeroizing::new(person.to_bytes());
    Zeroizing::new(blake3::derive_key(KEY_CONTEXT, &sk[..]))
}

pub fn key_from_hex(s: &str) -> Result<ProfileKey> {
    let bytes = Zeroizing::new(hex::decode(s.trim()).map_err(|_| anyhow!("profile key is not hex"))?);
    let arr: [u8; 32] = bytes.as_slice().try_into().map_err(|_| anyhow!("profile key is not 32 bytes"))?;
    Ok(Zeroizing::new(arr))
}

pub fn key_hex(k: &ProfileKey) -> String {
    hex::encode(&k[..])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Plugin,
    Marketplace,
    Mcp,
    File,
    Settings,
    Claudio,
    Signin,
    Secret,
}

impl Kind {
    fn from_prefix(s: &str) -> Option<Kind> {
        Some(match s {
            "plugin" => Kind::Plugin,
            "marketplace" => Kind::Marketplace,
            "mcp" => Kind::Mcp,
            "file" => Kind::File,
            "settings" => Kind::Settings,
            "claudio" => Kind::Claudio,
            "signin" => Kind::Signin,
            "secret" => Kind::Secret,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Kind::Plugin => "plugin",
            Kind::Marketplace => "marketplace",
            Kind::Mcp => "mcp",
            Kind::File => "file",
            Kind::Settings => "settings",
            Kind::Claudio => "claudio",
            Kind::Signin => "signin",
            Kind::Secret => "secret",
        }
    }

    /// Off by default and switched on one by one
    pub fn is_secret(self) -> bool {
        matches!(self, Kind::Signin | Kind::Secret)
    }
}

/// The kind of a well-formed item: `<kind>:<name>`, a name of 1 to 512 bytes without control characters.
pub fn check_item(item: &str) -> Result<Kind> {
    let (kind, name) = item.split_once(':').ok_or_else(|| anyhow!("an item is <kind>:<name>"))?;
    let kind = Kind::from_prefix(kind).ok_or_else(|| anyhow!("no item kind {kind}"))?;
    if name.is_empty() || name.len() > MAX_NAME {
        bail!("an item's name has 1 to {MAX_NAME} bytes");
    }
    if name.chars().any(char::is_control) {
        bail!("an item's name has no control characters");
    }
    Ok(kind)
}

/// Hex in JSON, raw bytes in postcard.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct H(#[serde(with = "hexb")] pub String);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// Every device's value, unless it has an override
    Shared,
    /// One device's own value (a path or binary that differs there)
    Device(#[serde(with = "hexb")] String),
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    /// Written through Claudio (its pages, its API)
    Claudio,
    /// Picked up from the default account's files: a change made in a terminal `claude`
    Terminal,
    /// Read back after applying another device's op, when the CLI stored it differently (normalised)
    Applied,
}

impl Origin {
    fn parse(s: &str) -> Option<Origin> {
        match s {
            "claudio" => Some(Origin::Claudio),
            "terminal" => Some(Origin::Terminal),
            "applied" => Some(Origin::Applied),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Origin::Claudio => "claudio",
            Origin::Terminal => "terminal",
            Origin::Applied => "applied",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Sealed {
    #[serde(with = "hexb")]
    pub nonce: String,
    #[serde(with = "hexb")]
    pub ct: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Body {
    Set {
        sealed: Sealed,
    },
    /// The item is gone (shared scope), or the device's override is cleared (device scope)
    Remove,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Op {
    pub v: u32,
    /// The device that wrote it, and signed it
    #[serde(with = "hexb")]
    pub device: String,
    /// The author's own counter: a later op of one author on one item and scope replaces an earlier one
    pub seq: u64,
    pub at_ms: u64,
    pub c: u32,
    pub item: String,
    pub scope: Scope,
    /// The op of this item and scope the writer had seen
    pub base: Option<H>,
    pub origin: Origin,
    pub body: Body,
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

    fn removed(&self) -> bool {
        matches!(self.body, Body::Remove)
    }

    /// Shape and signature, without looking at any other op.
    pub fn check(&self) -> Result<Kind> {
        if self.v != FORMAT_VERSION {
            bail!("op of version {}", self.v);
        }
        let kind = check_item(&self.item)?;
        pk_from_hex(&self.device)?;
        if let Scope::Device(d) = &self.scope {
            pk_from_hex(d)?;
        }
        if let Some(H(b)) = &self.base
            && b.len() != 64
        {
            bail!("a base is an op hash");
        }
        if let Body::Set { sealed } = &self.body {
            if sealed.nonce.len() != 48 {
                bail!("a nonce has 24 bytes");
            }
            if sealed.ct.len() > (MAX_VALUE + 16) * 2 {
                bail!("a value of over {MAX_VALUE} bytes");
            }
        }
        verify(&self.device, OP_DOMAIN, &self.unsigned(), &self.sig)?;
        Ok(kind)
    }

    /// Rough bytes on the wire, to cut frames
    fn weight(&self) -> usize {
        let ct = match &self.body {
            Body::Set { sealed } => sealed.ct.len() / 2,
            Body::Remove => 0,
        };
        ct + self.item.len() + 256
    }
}

fn aad(device: &str, item: &str, scope: &Scope) -> Vec<u8> {
    signed_msg(VALUE_DOMAIN, &(device, item, scope))
}

/// Seals a value to the person's devices, bound to its author, item and scope.
pub fn seal(key: &ProfileKey, device: &str, item: &str, scope: &Scope, value: &Value) -> Result<Sealed> {
    let plain = Zeroizing::new(serde_json::to_vec(value)?);
    let nonce: [u8; 24] = random_bytes();
    let ct = XChaCha20Poly1305::new_from_slice(&key[..])
        .map_err(|_| anyhow!("bad profile key"))?
        .encrypt(&XNonce::from(nonce), Payload { msg: &plain, aad: &aad(device, item, scope) })
        .map_err(|_| anyhow!("sealing failed"))?;
    Ok(Sealed { nonce: hex::encode(nonce), ct: hex::encode(ct) })
}

/// The value of a `Set` op; `None` for a removal.
pub fn open(key: &ProfileKey, op: &Op) -> Result<Option<Value>> {
    let Body::Set { sealed } = &op.body else { return Ok(None) };
    let nonce: [u8; 24] = hex::decode(&sealed.nonce)?.try_into().map_err(|_| anyhow!("bad nonce"))?;
    let ct = hex::decode(&sealed.ct)?;
    let plain = Zeroizing::new(
        XChaCha20Poly1305::new_from_slice(&key[..])
            .map_err(|_| anyhow!("bad profile key"))?
            .decrypt(&XNonce::from(nonce), Payload { msg: &ct, aad: &aad(&op.device, &op.item, &op.scope) })
            .map_err(|_| anyhow!("the value does not open with the profile key"))?,
    );
    Ok(Some(serde_json::from_slice(&plain)?))
}

/// What this device takes from the profile and sends to it, one switch per row of plan §7.6's table
/// that travels. Secrets (MCP sign-ins, the vault's secrets) are off until switched on one by one.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Switches {
    pub plugins: bool,
    pub mcp_servers: bool,
    pub user_files: bool,
    pub settings: bool,
    pub claudio_settings: bool,
    /// Item to on; an item not listed is off
    pub secrets: BTreeMap<String, bool>,
    /// A guard item (a setting that runs a command or loosens a permission) to the op whose value the
    /// person confirmed on this device: a file watcher cannot tell an agent's edit from the person's
    pub confirmed: BTreeMap<String, String>,
}

impl Default for Switches {
    fn default() -> Self {
        Switches {
            plugins: true,
            mcp_servers: true,
            user_files: true,
            settings: true,
            claudio_settings: true,
            secrets: BTreeMap::new(),
            confirmed: BTreeMap::new(),
        }
    }
}

/// What a new device takes from the profile, as the person chose in step 2 of approving it on
/// another device (decision 1.8 A): the five kinds' switches. Secrets are not among them: they are
/// switched on one by one on the device that will hold them.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InitialSwitches {
    pub plugins: bool,
    pub mcp_servers: bool,
    pub user_files: bool,
    pub settings: bool,
    pub claudio_settings: bool,
}

impl Switches {
    /// The new device's first switches: the kinds as chosen, the secrets and confirmations untouched.
    pub fn take(&mut self, t: &InitialSwitches) {
        self.plugins = t.plugins;
        self.mcp_servers = t.mcp_servers;
        self.user_files = t.user_files;
        self.settings = t.settings;
        self.claudio_settings = t.claudio_settings;
    }

    pub fn on(&self, item: &str) -> bool {
        match check_item(item) {
            Ok(Kind::Plugin | Kind::Marketplace) => self.plugins,
            Ok(Kind::Mcp) => self.mcp_servers,
            Ok(Kind::File) => self.user_files,
            Ok(Kind::Settings) => self.settings,
            Ok(Kind::Claudio) => self.claudio_settings,
            Ok(Kind::Signin | Kind::Secret) => self.secrets.get(item).copied().unwrap_or(false),
            Err(_) => false,
        }
    }
}

/// What the daemon keeps on disk: sealed ops, the switches and the clock; no key, no plaintext.
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileFile {
    pub v: u32,
    #[serde(default)]
    pub ops: Vec<Op>,
    #[serde(default)]
    pub switches: Switches,
    #[serde(default)]
    pub clock: (u64, u32),
    #[serde(default)]
    pub seq: u64,
}

#[derive(Debug, Default)]
pub struct MergeReport {
    /// Ops new here, in the order they were taken: what is forwarded to the other devices
    pub added: Vec<Op>,
    pub items: BTreeSet<String>,
    pub refused: Vec<String>,
}

/// One write the core asks for (`profile.write`).
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteReq {
    pub item: String,
    #[serde(default)]
    pub value: Option<Value>,
    #[serde(default)]
    pub remove: bool,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub origin: Option<String>,
}

enum Insert {
    Added,
    Superseded,
    Full,
}

type Slot = (String, Scope, String);

#[derive(Default)]
pub struct Profile {
    ops: HashMap<String, Op>,
    /// `(item, scope, author)` to the hash of that author's latest op there
    latest: HashMap<Slot, String>,
    by_item: BTreeMap<String, BTreeSet<String>>,
    clock: (u64, u32),
    seq: u64,
    pub switches: Switches,
}

impl Profile {
    /// From the file, each op checked again (it is ours, but a half-edited file must not be trusted).
    pub fn from_file(f: ProfileFile) -> Profile {
        let mut p = Profile { switches: f.switches, clock: f.clock, seq: f.seq, ..Default::default() };
        let report = p.merge(f.ops, None, |_| true);
        for r in report.refused {
            eprintln!("claudio-mesh: a stored profile op was dropped: {r}");
        }
        p
    }

    pub fn to_file(&self) -> ProfileFile {
        let mut ops: Vec<Op> = self.ops.values().cloned().collect();
        ops.sort_by(|a, b| (a.device.as_str(), a.seq).cmp(&(b.device.as_str(), b.seq)));
        ProfileFile { v: 1, ops, switches: self.switches.clone(), clock: self.clock, seq: self.seq }
    }

    pub fn len(&self) -> usize {
        self.ops.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ops.is_empty()
    }

    /// Takes the ops that are new, valid and of a device `known` admits. With the key, a value that
    /// does not open is refused: it was not sealed to this person.
    pub fn merge(
        &mut self,
        incoming: impl IntoIterator<Item = Op>,
        key: Option<&ProfileKey>,
        known: impl Fn(&str) -> bool,
    ) -> MergeReport {
        let mut report = MergeReport::default();
        for op in incoming {
            let hash = op.hash();
            if self.ops.contains_key(&hash) {
                continue;
            }
            let short = hash[..8].to_string();
            if let Err(e) = op.check() {
                report.refused.push(format!("{short}: {e:#}"));
                continue;
            }
            if !known(&op.device) {
                report.refused.push(format!("{short}: its author is not a device of this person"));
                continue;
            }
            if let Some(k) = key
                && let Err(e) = open(k, &op)
            {
                report.refused.push(format!("{short}: {e:#}"));
                continue;
            }
            match self.insert(op.clone(), hash) {
                Insert::Added => {
                    report.items.insert(op.item.clone());
                    report.added.push(op);
                }
                Insert::Superseded => {}
                Insert::Full => report.refused.push(format!("{short}: the profile holds {MAX_OPS} ops")),
            }
        }
        report
    }

    fn insert(&mut self, op: Op, hash: String) -> Insert {
        let slot = (op.item.clone(), op.scope.clone(), op.device.clone());
        if let Some(old_hash) = self.latest.get(&slot).cloned() {
            let old = &self.ops[&old_hash];
            // The author's later op replaces its earlier one; a seq signed twice keeps the higher hash
            if (old.seq, old_hash.as_str()) >= (op.seq, hash.as_str()) {
                return Insert::Superseded;
            }
            self.ops.remove(&old_hash);
            if let Some(set) = self.by_item.get_mut(&op.item) {
                set.remove(&old_hash);
            }
        } else if self.ops.len() >= MAX_OPS {
            return Insert::Full;
        }
        self.clock = self.clock.max((op.at_ms, op.c));
        self.by_item.entry(op.item.clone()).or_default().insert(hash.clone());
        self.latest.insert(slot, hash.clone());
        self.ops.insert(hash, op);
        Insert::Added
    }

    /// Whether `key` opens the values held (a key handed by another device is checked this way).
    pub fn opens_with(&self, key: &ProfileKey) -> bool {
        self.ops.values().filter(|o| !o.removed()).take(16).all(|o| open(key, o).is_ok())
    }

    /// Ops kept from before the key arrived that it does not open: dropped, they were never this person's.
    pub fn drop_unreadable(&mut self, key: &ProfileKey) -> usize {
        let bad: Vec<String> =
            self.ops.iter().filter(|(_, o)| open(key, o).is_err()).map(|(h, _)| h.clone()).collect();
        for h in &bad {
            if let Some(op) = self.ops.remove(h) {
                self.latest.remove(&(op.item.clone(), op.scope.clone(), op.device.clone()));
                if let Some(set) = self.by_item.get_mut(&op.item) {
                    set.remove(h);
                }
            }
        }
        bad.len()
    }

    /// Per author: the highest seq held and a hash of the set of its ops. Two devices whose summaries
    /// agree on an author hold the same ops of it.
    pub fn summary(&self) -> Vec<(String, u64, String)> {
        let mut by: BTreeMap<&str, (u64, Vec<&str>)> = BTreeMap::new();
        for (h, op) in &self.ops {
            let e = by.entry(op.device.as_str()).or_default();
            e.0 = e.0.max(op.seq);
            e.1.push(h.as_str());
        }
        by.into_iter()
            .map(|(dev, (max, mut hashes))| {
                hashes.sort_unstable();
                let digest = blake3::hash(&signed_msg(SUMMARY_DOMAIN, &hashes)).to_hex().to_string();
                (dev.to_string(), max, digest)
            })
            .collect()
    }

    /// The ops a peer with this summary lacks or may lack: every op of each author we disagree on.
    pub fn missing_for(&self, theirs: &[(String, u64, String)]) -> Vec<Op> {
        let theirs: HashMap<&str, (u64, &str)> =
            theirs.iter().map(|(d, m, h)| (d.as_str(), (*m, h.as_str()))).collect();
        let mine: HashMap<String, (u64, String)> =
            self.summary().into_iter().map(|(d, m, h)| (d, (m, h))).collect();
        let differs: BTreeSet<&str> = mine
            .iter()
            .filter(|(d, (m, h))| theirs.get(d.as_str()) != Some(&(*m, h.as_str())))
            .map(|(d, _)| d.as_str())
            .collect();
        let mut out: Vec<Op> =
            self.ops.values().filter(|o| differs.contains(o.device.as_str())).cloned().collect();
        out.sort_by(|a, b| (a.device.as_str(), a.seq).cmp(&(b.device.as_str(), b.seq)));
        out
    }

    /// Items with an op of one of these authors: what a revocation may change.
    pub fn items_by(&self, authors: &[String]) -> Vec<String> {
        let set: BTreeSet<String> =
            self.ops.values().filter(|o| authors.contains(&o.device)).map(|o| o.item.clone()).collect();
        set.into_iter().collect()
    }

    pub fn items(&self) -> Vec<String> {
        self.by_item.keys().cloned().collect()
    }

    fn counts(&self, op: &Op, view: &View) -> bool {
        view.devices.contains_key(&op.device) && !view.revoked.contains(&op.device)
    }

    fn ops_of<'a>(&'a self, item: &str, view: &'a View) -> impl Iterator<Item = (&'a String, &'a Op)> + 'a {
        self.by_item
            .get(item)
            .into_iter()
            .flatten()
            .filter_map(move |h| self.ops.get_key_value(h))
            .filter(move |(_, o)| self.counts(o, view))
    }

    fn winner<'a>(&'a self, item: &str, scope: &Scope, view: &'a View) -> Option<(&'a String, &'a Op)> {
        self.ops_of(item, view)
            .filter(|(_, o)| &o.scope == scope)
            .max_by(|a, b| a.1.order().cmp(&b.1.order()))
    }

    fn version(key: &ProfileKey, hash: &str, op: &Op) -> Value {
        json!({
            "op": hash,
            "device": op.device,
            "atMs": op.at_ms,
            "origin": op.origin.as_str(),
            "removed": op.removed(),
            "value": open(key, op).ok().flatten(),
            "base": op.base.as_ref().map(|b| b.0.clone()),
        })
    }

    /// The projection as this device sees it (`profile.read`).
    pub fn read(&self, key: &ProfileKey, view: &View, me: &str) -> Value {
        let mut items = Vec::new();
        for item in self.by_item.keys() {
            let Ok(kind) = check_item(item) else { continue };
            let shared = self.winner(item, &Scope::Shared, view);
            let mut devices: BTreeSet<&str> = BTreeSet::new();
            for (_, o) in self.ops_of(item, view) {
                if let Scope::Device(d) = &o.scope
                    && view.devices.contains_key(d)
                    && !view.revoked.contains(d)
                {
                    devices.insert(d.as_str());
                }
            }
            let mut overrides = Vec::new();
            let mut mine = None;
            for d in devices {
                let scope = Scope::Device(d.to_string());
                // A removal in a device's scope clears its override
                if let Some((h, o)) = self.winner(item, &scope, view).filter(|(_, o)| !o.removed()) {
                    if d == me {
                        mine = Some((h, o));
                    }
                    let mut v = Self::version(key, h, o);
                    v["forDevice"] = json!(d);
                    overrides.push(v);
                }
            }
            if shared.is_none() && overrides.is_empty() {
                continue;
            }
            let (value, source) = match (mine, shared) {
                (Some((_, o)), _) => (open(key, o).ok().flatten(), json!("override")),
                (None, Some((_, o))) if !o.removed() => (open(key, o).ok().flatten(), json!("shared")),
                _ => (None, Value::Null),
            };
            let conflict = shared.and_then(|(wh, w)| self.conflict(key, item, wh, w, view));
            items.push(json!({
                "item": item,
                "kind": kind.name(),
                "on": self.switches.on(item),
                "value": value,
                "source": source,
                "shared": shared.map(|(h, o)| Self::version(key, h, o)),
                "overrides": overrides,
                "conflict": conflict,
            }));
        }
        json!({"items": items, "switches": self.switches})
    }

    /// The latest shared write of another device made on the same base as the winner, with another
    /// value: two devices changed the item without seeing each other's change.
    fn conflict(&self, key: &ProfileKey, item: &str, wh: &str, w: &Op, view: &View) -> Option<Value> {
        let winner_value = open(key, w).ok().flatten();
        self.ops_of(item, view)
            .filter(|(h, o)| {
                o.scope == Scope::Shared
                    && h.as_str() != wh
                    && o.device != w.device
                    && o.base == w.base
                    && open(key, o).ok().flatten() != winner_value
            })
            .max_by(|a, b| a.1.order().cmp(&b.1.order()))
            .map(|(h, o)| Self::version(key, h, o))
    }

    fn tick(&mut self) -> (u64, u32) {
        let now = now_ms();
        self.clock =
            if now > self.clock.0 { (now, 0) } else { (self.clock.0, self.clock.1.saturating_add(1)) };
        self.clock
    }

    fn next_seq(&mut self, me: &str) -> u64 {
        let held = self.ops.values().filter(|o| o.device == me).map(|o| o.seq).max().unwrap_or(0);
        self.seq = self.seq.max(held) + 1;
        self.seq
    }

    /// Signs the writes that change something (`profile.write`). Returns the answer and the new ops.
    pub fn write(
        &mut self,
        key: &ProfileKey,
        device: &SecretKey,
        view: &View,
        writes: Vec<WriteReq>,
    ) -> Result<(Value, Vec<Op>)> {
        if writes.len() > MAX_WRITES {
            bail!("at most {MAX_WRITES} writes at once");
        }
        let me = pk_hex(&device.public());
        let mut written = Vec::new();
        let mut unchanged = Vec::new();
        let mut refused = Vec::new();
        let mut ops = Vec::new();
        for w in writes {
            let refuse = |reason: &str| json!({"item": w.item, "reason": reason});
            if check_item(&w.item).is_err() {
                refused.push(refuse("bad-item"));
                continue;
            }
            let scope = match w.scope.as_deref() {
                None | Some("shared") => Scope::Shared,
                Some("device") => Scope::Device(me.clone()),
                Some(_) => {
                    refused.push(refuse("bad-item"));
                    continue;
                }
            };
            let origin = match w.origin.as_deref().map(Origin::parse) {
                None => Origin::Claudio,
                Some(Some(o)) => o,
                Some(None) => {
                    refused.push(refuse("bad-item"));
                    continue;
                }
            };
            let base = match &w.base {
                Some(b) if b.len() != 64 || hex::decode(b).is_err() => {
                    refused.push(refuse("bad-item"));
                    continue;
                }
                Some(b) => Some(H(b.to_ascii_lowercase())),
                None => None,
            };
            let value = match (&w.value, w.remove) {
                (Some(_), true) | (None, false) => {
                    refused.push(refuse("bad-item"));
                    continue;
                }
                (v, _) => v.clone(),
            };
            if !self.switches.on(&w.item) {
                refused.push(refuse("switched-off"));
                continue;
            }
            if let Some(v) = &value
                && serde_json::to_vec(v)?.len() > MAX_VALUE
            {
                refused.push(refuse("too-large"));
                continue;
            }
            let current = self.winner(&w.item, &scope, view).map(|(h, o)| (h.clone(), o.clone()));
            let same = match (&current, &value) {
                (None, None) => true,
                (Some((_, o)), None) => o.removed(),
                (Some((_, o)), Some(v)) => open(key, o).ok().flatten().as_ref() == Some(v),
                (None, Some(_)) => false,
            };
            // The daemon's own no-echo guard: a value written back unchanged is no new op
            if same {
                unchanged.push(json!(w.item));
                continue;
            }
            let base = base.or_else(|| current.map(|(h, _)| H(h)));
            let body = match &value {
                Some(v) => Body::Set { sealed: seal(key, &me, &w.item, &scope, v)? },
                None => Body::Remove,
            };
            let (at_ms, c) = self.tick();
            let mut op = Op {
                v: FORMAT_VERSION,
                device: me.clone(),
                seq: self.next_seq(&me),
                at_ms,
                c,
                item: w.item.clone(),
                scope,
                base,
                origin,
                body,
                sig: String::new(),
            };
            op.sig = sign(device, OP_DOMAIN, &op.unsigned());
            let hash = op.hash();
            match self.insert(op.clone(), hash.clone()) {
                Insert::Added => {
                    written.push(json!({"item": w.item, "op": hash}));
                    ops.push(op);
                }
                Insert::Superseded => unchanged.push(json!(w.item)),
                Insert::Full => refused.push(refuse("too-large")),
            }
        }
        Ok((json!({"written": written, "unchanged": unchanged, "refused": refused}), ops))
    }
}

/// Ops cut into frames of about [`CHUNK_BYTES`].
pub fn chunks(ops: Vec<Op>) -> Vec<Vec<Op>> {
    let mut out = Vec::new();
    let mut cur = Vec::new();
    let mut size = 0;
    for op in ops {
        let w = op.weight();
        if !cur.is_empty() && size + w > CHUNK_BYTES {
            out.push(std::mem::take(&mut cur));
            size = 0;
        }
        size += w;
        cur.push(op);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::devlist::{Change, DeviceList};
    use crate::keys::DeviceCert;

    struct World {
        person: SecretKey,
        a: SecretKey,
        b: SecretKey,
        list: DeviceList,
        key: ProfileKey,
    }

    fn world() -> World {
        let person = SecretKey::generate();
        let a = SecretKey::generate();
        let b = SecretKey::generate();
        let mut list =
            DeviceList::genesis(&person, "Jose", DeviceCert::issue(&person, &a.public(), "A")).unwrap();
        list.append(
            &person,
            Change::Enrol { cert: DeviceCert::issue(&person, &b.public(), "B"), holds_person_key: false },
        )
        .unwrap();
        let key = derive_key(&person);
        World { person, a, b, list, key }
    }

    fn set(item: &str, value: Value) -> WriteReq {
        WriteReq {
            item: item.into(),
            value: Some(value),
            remove: false,
            scope: None,
            base: None,
            origin: None,
        }
    }

    fn items(p: &Profile, w: &World, me: &SecretKey) -> Vec<Value> {
        p.read(&w.key, &w.list.view(), &pk_hex(&me.public()))["items"].as_array().unwrap().clone()
    }

    fn item<'a>(all: &'a [Value], name: &str) -> &'a Value {
        all.iter().find(|i| i["item"] == json!(name)).unwrap_or_else(|| panic!("no {name} in {all:?}"))
    }

    #[test]
    fn the_profile_key_is_the_persons_and_values_open_only_with_it() {
        let w = world();
        assert_eq!(*derive_key(&w.person), *w.key);
        assert_ne!(*derive_key(&SecretKey::generate()), *w.key);
        let mut p = Profile::default();
        let (_, ops) =
            p.write(&w.key, &w.a, &w.list.view(), vec![set("settings:model", json!("opus"))]).unwrap();
        assert_eq!(open(&w.key, &ops[0]).unwrap(), Some(json!("opus")));
        assert!(open(&derive_key(&SecretKey::generate()), &ops[0]).is_err());
        // The value is bound to its item: moved to another item, it does not open
        let mut moved = ops[0].clone();
        moved.item = "settings:other".into();
        assert!(open(&w.key, &moved).is_err());
        // And no plaintext in what goes to disk
        let file = serde_json::to_string(&p.to_file()).unwrap();
        assert!(!file.contains("opus"));
        assert!(!file.contains(&key_hex(&w.key)));
    }

    #[test]
    fn a_tampered_or_foreign_op_is_refused() {
        let w = world();
        let view = w.list.view();
        let mut a = Profile::default();
        let (_, ops) =
            a.write(&w.key, &w.a, &view, vec![set("mcp:github", json!({"type": "http"}))]).unwrap();
        let mut tampered = ops[0].clone();
        tampered.item = "mcp:gitlab".into();
        let stranger = SecretKey::generate();
        let mut foreign = Profile::default();
        let (_, fops) = foreign.write(&w.key, &stranger, &view, vec![set("mcp:evil", json!({}))]).unwrap();
        let mut b = Profile::default();
        let known = |d: &str| view.devices.contains_key(d);
        let r = b.merge(vec![tampered, fops[0].clone()], Some(&w.key), known);
        assert!(r.added.is_empty());
        assert_eq!(r.refused.len(), 2, "{:?}", r.refused);
        // Sealed under another key: refused once the key is known
        let other = derive_key(&SecretKey::generate());
        let mut c = Profile::default();
        let (_, wrong) = c.write(&other, &w.b, &view, vec![set("settings:x", json!(1))]).unwrap();
        assert!(b.merge(wrong, Some(&w.key), known).added.is_empty());
        let r = b.merge(ops, Some(&w.key), known);
        assert_eq!(r.added.len(), 1);
    }

    #[test]
    fn the_last_writer_wins_per_item_and_both_devices_converge_whatever_the_order() {
        let w = world();
        let view = w.list.view();
        let known = |d: &str| view.devices.contains_key(d);
        let mut a = Profile::default();
        let mut b = Profile::default();
        let (_, a1) = a.write(&w.key, &w.a, &view, vec![set("settings:model", json!("opus"))]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let (_, b1) = b.write(&w.key, &w.b, &view, vec![set("settings:model", json!("sonnet"))]).unwrap();
        a.merge(b1.clone(), Some(&w.key), known);
        b.merge(a1.clone(), Some(&w.key), known);
        for p in [&a, &b] {
            let all = items(p, &w, &w.a);
            let m = item(&all, "settings:model");
            assert_eq!(m["value"], json!("sonnet"));
            assert_eq!(m["shared"]["device"], json!(pk_hex(&w.b.public())));
            // Neither saw the other's: the loser is shown, not dropped
            assert_eq!(m["conflict"]["value"], json!("opus"));
        }
        assert_eq!(a.summary(), b.summary());
        // A write that saw the winner settles the conflict
        let base = item(&items(&a, &w, &w.a), "settings:model")["shared"]["op"].as_str().unwrap().to_string();
        let mut req = set("settings:model", json!("opus"));
        req.base = Some(base);
        let (_, a2) = a.write(&w.key, &w.a, &view, vec![req]).unwrap();
        b.merge(a2, Some(&w.key), known);
        let m = item(&items(&b, &w, &w.b), "settings:model").clone();
        assert_eq!(m["value"], json!("opus"));
        assert!(m["conflict"].is_null(), "{m}");
        // Compaction keeps one op per author and item: A's first op is gone
        assert_eq!(a.len(), 2);
        assert_eq!(a.summary(), b.summary());
    }

    #[test]
    fn an_override_is_one_devices_value_and_a_removal_clears_it() {
        let w = world();
        let view = w.list.view();
        let known = |d: &str| view.devices.contains_key(d);
        let mut a = Profile::default();
        let (_, s) =
            a.write(&w.key, &w.a, &view, vec![set("mcp:fs", json!({"command": "/usr/bin/fs"}))]).unwrap();
        let mut over = set("mcp:fs", json!({"command": "/opt/homebrew/bin/fs"}));
        over.scope = Some("device".into());
        let mut b = Profile::default();
        b.merge(s, Some(&w.key), known);
        let (_, o) = b.write(&w.key, &w.b, &view, vec![over]).unwrap();
        a.merge(o, Some(&w.key), known);
        let on_a = item(&items(&a, &w, &w.a), "mcp:fs").clone();
        assert_eq!(on_a["value"]["command"], json!("/usr/bin/fs"));
        assert_eq!(on_a["source"], json!("shared"));
        assert_eq!(on_a["overrides"][0]["forDevice"], json!(pk_hex(&w.b.public())));
        let on_b = item(&items(&b, &w, &w.b), "mcp:fs").clone();
        assert_eq!(on_b["value"]["command"], json!("/opt/homebrew/bin/fs"));
        assert_eq!(on_b["source"], json!("override"));
        let clear = WriteReq {
            item: "mcp:fs".into(),
            value: None,
            remove: true,
            scope: Some("device".into()),
            base: None,
            origin: None,
        };
        b.write(&w.key, &w.b, &view, vec![clear]).unwrap();
        let on_b = item(&items(&b, &w, &w.b), "mcp:fs").clone();
        assert_eq!(on_b["source"], json!("shared"));
        assert_eq!(on_b["overrides"], json!([]));
    }

    #[test]
    fn switches_gate_writes_and_secrets_are_off_until_listed() {
        let w = world();
        let view = w.list.view();
        let mut p = Profile::default();
        assert!(p.switches.on("plugin:x@m") && p.switches.on("claudio:presets"));
        assert!(!p.switches.on("secret:github-token") && !p.switches.on("signin:linear|abc"));
        p.switches.plugins = false;
        let (r, ops) = p
            .write(
                &w.key,
                &w.a,
                &view,
                vec![set("plugin:x@m", json!({})), set("secret:github-token", json!("t"))],
            )
            .unwrap();
        assert!(ops.is_empty());
        assert_eq!(r["refused"].as_array().unwrap().len(), 2);
        assert_eq!(r["refused"][0]["reason"], json!("switched-off"));
        p.switches.secrets.insert("secret:github-token".into(), true);
        let (_, ops) = p.write(&w.key, &w.a, &view, vec![set("secret:github-token", json!("t"))]).unwrap();
        assert_eq!(ops.len(), 1);
        let (r, _) =
            p.write(&w.key, &w.a, &view, vec![set("nope:x", json!(1)), set("file:", json!(1))]).unwrap();
        assert_eq!(r["refused"][1]["reason"], json!("bad-item"));
    }

    #[test]
    fn a_value_written_back_unchanged_is_no_new_op() {
        let w = world();
        let view = w.list.view();
        let mut p = Profile::default();
        let (_, ops) = p.write(&w.key, &w.a, &view, vec![set("settings:model", json!("opus"))]).unwrap();
        assert_eq!(ops.len(), 1);
        let (r, ops) = p.write(&w.key, &w.a, &view, vec![set("settings:model", json!("opus"))]).unwrap();
        assert!(ops.is_empty());
        assert_eq!(r["unchanged"], json!(["settings:model"]));
        let rm = WriteReq {
            item: "settings:never".into(),
            value: None,
            remove: true,
            scope: None,
            base: None,
            origin: None,
        };
        let (r, _) = p.write(&w.key, &w.a, &view, vec![rm]).unwrap();
        assert_eq!(r["unchanged"], json!(["settings:never"]));
    }

    #[test]
    fn a_revoked_devices_ops_are_kept_and_left_out() {
        let mut w = world();
        let view = w.list.view();
        let known = |d: &str| view.devices.contains_key(d);
        let mut a = Profile::default();
        let (_, a1) = a.write(&w.key, &w.a, &view, vec![set("settings:model", json!("opus"))]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let mut b = Profile::default();
        b.merge(a1, Some(&w.key), known);
        let (_, b1) = b.write(&w.key, &w.b, &view, vec![set("settings:model", json!("evil"))]).unwrap();
        a.merge(b1, Some(&w.key), known);
        assert_eq!(item(&items(&a, &w, &w.a), "settings:model")["value"], json!("evil"));
        w.list
            .append(&w.person, Change::Revoke { device: pk_hex(&w.b.public()), reason: "lost".into() })
            .unwrap();
        assert_eq!(item(&items(&a, &w, &w.a), "settings:model")["value"], json!("opus"));
        assert_eq!(a.len(), 2);
        assert_eq!(a.items_by(&[pk_hex(&w.b.public())]), vec!["settings:model".to_string()]);
    }

    #[test]
    fn a_device_without_the_key_keeps_ops_and_checks_the_key_it_is_handed() {
        let w = world();
        let view = w.list.view();
        let known = |d: &str| view.devices.contains_key(d);
        let mut a = Profile::default();
        let (_, ops) = a.write(&w.key, &w.a, &view, vec![set("settings:model", json!("opus"))]).unwrap();
        let mut b = Profile::default();
        assert_eq!(b.merge(ops, None, known).added.len(), 1);
        assert!(!b.opens_with(&derive_key(&SecretKey::generate())));
        assert!(b.opens_with(&w.key));
        assert_eq!(b.drop_unreadable(&w.key), 0);
        let round =
            Profile::from_file(serde_json::from_str(&serde_json::to_string(&b.to_file()).unwrap()).unwrap());
        assert_eq!(round.summary(), b.summary());
    }

    #[test]
    fn a_catch_up_sends_every_op_of_an_author_the_peer_disagrees_on() {
        let w = world();
        let view = w.list.view();
        let mut a = Profile::default();
        let (_, _) = a
            .write(&w.key, &w.a, &view, vec![set("settings:a", json!(1)), set("settings:b", json!(2))])
            .unwrap();
        let b = Profile::default();
        assert_eq!(a.missing_for(&b.summary()).len(), 2);
        assert!(a.missing_for(&a.summary()).is_empty());
        let big = (0..5).map(|_| a.ops.values().next().unwrap().clone()).collect::<Vec<_>>();
        assert_eq!(chunks(big).len(), 1);
    }
}
