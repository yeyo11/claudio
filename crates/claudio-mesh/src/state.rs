//! What the daemon keeps on disk: public data only.
//!
//! The device's certificate, the person's device list and an address book of hints. No secret key
//! is ever written here in the clear: the device and profile keys live in the core's vault, handed
//! over at start (`identity.load`), and the person key is sealed in `person-key.json` under a wrap
//! key that only the vault keeps ([`crate::personkey`]).

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::devlist::Entry;
use crate::keys::DeviceCert;
use crate::wire::DeviceKind;
use crate::writer::{Writer, Written};

pub const STATE_FILE: &str = "state.json";

/// Where a device was last reachable. Hints only: a wrong address just fails to dial, since the
/// key the handshake proves is what identifies a device.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnownAddrs {
    #[serde(default)]
    pub addrs: Vec<SocketAddr>,
    #[serde(default)]
    pub relay: Option<String>,
    #[serde(default)]
    pub last_seen_ms: Option<u64>,
}

impl KnownAddrs {
    /// Takes newer hints from `other` and keeps a bounded list.
    pub fn absorb(&mut self, other: &KnownAddrs) {
        let mut addrs = other.addrs.clone();
        for a in &self.addrs {
            if !addrs.contains(a) {
                addrs.push(*a);
            }
        }
        addrs.truncate(8);
        self.addrs = addrs;
        if other.relay.is_some() {
            self.relay = other.relay.clone();
        }
        self.last_seen_ms = self.last_seen_ms.max(other.last_seen_ms);
    }
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StateFile {
    pub v: u32,
    /// The public id of the device key this state belongs to
    pub device: Option<String>,
    pub cert: Option<DeviceCert>,
    pub person: Option<String>,
    #[serde(default)]
    pub entries: Vec<Entry>,
    #[serde(default)]
    pub known: BTreeMap<String, KnownAddrs>,
    /// The kind each of my other devices last said it is, so an offline one keeps its mark
    #[serde(default)]
    pub kinds: BTreeMap<String, DeviceKind>,
    /// The UDP port bound last time, tried again so the addresses others hold stay good
    pub port: Option<u16>,
}

pub struct Store {
    dir: PathBuf,
    writer: Writer,
}

impl Store {
    /// Writes in the caller, at once.
    pub fn open(dir: &Path) -> Result<Self> {
        Self::open_with(dir, Writer::inline())
    }

    /// Writes through `writer`: the daemon's thread, so no file is written under a lock.
    pub fn open_with(dir: &Path, writer: Writer) -> Result<Self> {
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .with_context(|| format!("creating {}", dir.display()))?;
        Ok(Store { dir: dir.to_path_buf(), writer })
    }

    pub fn load(&self) -> Result<StateFile> {
        match std::fs::read(self.dir.join(STATE_FILE)) {
            Ok(b) => serde_json::from_slice(&b).context("reading the state file"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Ok(StateFile { v: 1, ..Default::default() })
            }
            Err(e) => Err(e).context("reading the state file"),
        }
    }

    /// Write then rename, so a crash leaves the old file or the new one, never half of one.
    pub fn save(&self, state: StateFile) -> Result<()> {
        self.save_json(STATE_FILE, state)
    }

    /// Another document of the data directory, or `None` when there is none.
    pub fn load_opt<T: for<'de> Deserialize<'de>>(&self, name: &str) -> Result<Option<T>> {
        match std::fs::read(self.dir.join(name)) {
            Ok(b) => serde_json::from_slice(&b).map(Some).with_context(|| format!("reading {name}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e).with_context(|| format!("reading {name}")),
        }
    }

    /// Another document of the data directory (the profile), or its default when there is none.
    pub fn load_json<T: for<'de> Deserialize<'de> + Default>(&self, name: &str) -> Result<T> {
        match std::fs::read(self.dir.join(name)) {
            Ok(b) => serde_json::from_slice(&b).with_context(|| format!("reading {name}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
            Err(e) => Err(e).with_context(|| format!("reading {name}")),
        }
    }

    /// Mode 0600, written then renamed, like the state file. Through the writer thread a failure is
    /// logged there; [`Self::save_json_written`] is for a caller that must hear it.
    pub fn save_json<T: Serialize + Send + 'static>(&self, name: &str, value: T) -> Result<()> {
        self.writer.save_json(self.dir.join(name), value, true).0
    }

    /// [`Self::save_json`], and the outcome of the write to wait for once no lock is held.
    pub fn save_json_written<T: Serialize + Send + 'static>(&self, name: &str, value: T) -> Result<Written> {
        let (r, written) = self.writer.save_json(self.dir.join(name), value, true);
        r.map(|()| written)
    }

    pub fn writer(&self) -> &Writer {
        &self.writer
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absorbs_newer_hints_first_and_bounds_them() {
        let mut k = KnownAddrs { addrs: vec!["10.0.0.1:1".parse().unwrap()], ..Default::default() };
        k.absorb(&KnownAddrs {
            addrs: vec!["10.0.0.2:2".parse().unwrap(), "10.0.0.1:1".parse().unwrap()],
            relay: Some("https://relay.example".into()),
            last_seen_ms: Some(5),
        });
        assert_eq!(k.addrs[0], "10.0.0.2:2".parse().unwrap());
        assert_eq!(k.addrs.len(), 2);
        assert_eq!(k.relay.as_deref(), Some("https://relay.example"));
        for i in 0..20 {
            k.absorb(&KnownAddrs {
                addrs: vec![format!("10.0.1.{i}:1").parse().unwrap()],
                ..Default::default()
            });
        }
        assert_eq!(k.addrs.len(), 8);
        assert_eq!(k.last_seen_ms, Some(5));
    }

    #[test]
    fn saves_atomically_with_private_permissions() {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-state-{}", std::process::id()));
        let store = Store::open(&dir).unwrap();
        let s = store.load().unwrap();
        assert!(s.device.is_none());
        store.save(StateFile { v: 1, port: Some(4), ..Default::default() }).unwrap();
        assert_eq!(store.load().unwrap().port, Some(4));
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.join(STATE_FILE)).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
