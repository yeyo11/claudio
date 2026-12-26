//! A shared project on disk, under the daemon's data directory:
//!
//! ```text
//! projects/                  0700
//!   <project id>/            0700
//!     meta.json              0600  name, remote, peers, clock: this device's, not replicated
//!     members.log            0600  membership entries, appended
//!     revocations.json       0600  members' device revocations held (`super::revocation`)
//!     ops/                   0700
//!       <device id>.log      0600  that device's ops, appended in seq order
//! ```
//!
//! A log file is frames of `[length: u32 LE][postcard]`. Appending is one write per batch, so a
//! crash leaves at most a torn last frame, which the next load cuts off. Loading replays the files
//! through the same checks as ops from a peer (one hash chain and one signature per device's file),
//! so a file edited by hand cannot put an op in that its author did not sign. No secret is written.
//!
//! In the daemon every write goes through its writer thread ([`crate::writer`]), in order, so none
//! happens under the `projects` lock; [`Disk::open`] alone writes in the caller (tests, tools).

use std::io::Read;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::hlc::Hlc;
use super::members::{Entry, TicketPeer};
use super::op::Op;
use super::revocation::Record;
use crate::writer::{Writer, write_atomic};

pub const PROJECTS_DIR: &str = "projects";
const META: &str = "meta.json";
const MEMBERS: &str = "members.log";
const OPS: &str = "ops";
/// One frame; an op is far smaller (a value is at most 256 KiB)
const MAX_FRAME: usize = 4 << 20;

/// What this device keeps about a project beyond its logs.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub v: u32,
    /// The project's git remote as this device reaches it
    pub remote: Option<String>,
    /// Devices to reach for the log, from the invite
    #[serde(default)]
    pub peers: Vec<TicketPeer>,
    #[serde(default)]
    pub clock: Hlc,
    pub joined_ms: u64,
}

fn mkdir(p: &Path) -> Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(p)
        .with_context(|| format!("creating {}", p.display()))
}

fn is_hex_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

#[derive(Clone, Debug)]
pub struct Disk {
    dir: PathBuf,
    writer: Writer,
}

impl Disk {
    /// The project's directory, made 0700 with its parents; writes happen in the caller.
    pub fn open(data_dir: &Path, project: &str) -> Result<Disk> {
        let disk = Self::at(data_dir, project, Writer::inline())?;
        mkdir(&disk.dir.join(OPS))?;
        Ok(disk)
    }

    /// The project's directory, touching nothing yet: the writer makes it (0700) with the first
    /// log it appends, so a project created or joined under the `projects` lock waits on no disk.
    pub fn at(data_dir: &Path, project: &str, writer: Writer) -> Result<Disk> {
        if !is_hex_id(project) {
            bail!("a project id is 64 lower-case hex digits");
        }
        Ok(Disk { dir: data_dir.join(PROJECTS_DIR).join(project), writer })
    }

    pub fn writer(&self) -> &Writer {
        &self.writer
    }

    /// The ids of the projects kept under a data directory.
    pub fn list(data_dir: &Path) -> Vec<String> {
        let Ok(rd) = std::fs::read_dir(data_dir.join(PROJECTS_DIR)) else { return Vec::new() };
        let mut out: Vec<String> =
            rd.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| is_hex_id(n)).collect();
        out.sort();
        out
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn load_meta(&self) -> Result<Meta> {
        match std::fs::read(self.dir.join(META)) {
            Ok(b) => serde_json::from_slice(&b).context("reading a project's meta.json"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Meta { v: 1, ..Default::default() }),
            Err(e) => Err(e).context("reading a project's meta.json"),
        }
    }

    pub fn save_meta(&self, meta: &Meta) -> Result<()> {
        self.writer.save_json(self.dir.join(META), meta.clone(), true).0
    }

    /// The revocation records kept; each is checked again when taken back.
    pub fn load_revocations(&self) -> Result<Vec<Record>> {
        match std::fs::read(self.dir.join(super::revocation::FILE)) {
            Ok(b) => serde_json::from_slice(&b).context("reading a project's revocations.json"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e).context("reading a project's revocations.json"),
        }
    }

    pub fn save_revocations(&self, records: &[Record]) -> Result<()> {
        self.writer.save_json(self.dir.join(super::revocation::FILE), records.to_vec(), true).0
    }

    fn frames<T: Serialize>(items: &[T]) -> Result<Vec<u8>> {
        let mut buf = Vec::new();
        for it in items {
            let body = postcard::to_allocvec(it)?;
            buf.extend_from_slice(&(body.len() as u32).to_le_bytes());
            buf.extend_from_slice(&body);
        }
        Ok(buf)
    }

    fn append<T: Serialize>(&self, path: PathBuf, items: &[T]) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        self.writer.append(path, Self::frames(items)?)
    }

    /// Every whole frame of a file; a torn or unreadable tail is cut off the file.
    fn read_all<T: DeserializeOwned>(path: &Path) -> Result<Vec<T>> {
        let mut bytes = Vec::new();
        match std::fs::File::open(path) {
            Ok(mut f) => {
                f.read_to_end(&mut bytes)?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        }
        let mut out = Vec::new();
        let mut at = 0;
        while at + 4 <= bytes.len() {
            let len = u32::from_le_bytes(bytes[at..at + 4].try_into().expect("4 bytes")) as usize;
            if len > MAX_FRAME || at + 4 + len > bytes.len() {
                break;
            }
            match postcard::from_bytes::<T>(&bytes[at + 4..at + 4 + len]) {
                Ok(v) => out.push(v),
                Err(_) => break,
            }
            at += 4 + len;
        }
        if at < bytes.len() {
            eprintln!("claudio-mesh: cut {} torn bytes off {}", bytes.len() - at, path.display());
            std::fs::OpenOptions::new().write(true).open(path)?.set_len(at as u64)?;
        }
        Ok(out)
    }

    pub fn append_entries(&self, entries: &[Entry]) -> Result<()> {
        self.append(self.dir.join(MEMBERS), entries)
    }

    pub fn load_entries(&self) -> Result<Vec<Entry>> {
        Self::read_all(&self.dir.join(MEMBERS))
    }

    pub fn append_ops(&self, device: &str, ops: &[Op]) -> Result<()> {
        if !is_hex_id(device) {
            bail!("a device id is 64 lower-case hex digits");
        }
        self.append(self.dir.join(OPS).join(format!("{device}.log")), ops)
    }

    /// Every device's file, one vector each.
    pub fn load_ops(&self) -> Result<Vec<Vec<Op>>> {
        let mut out = Vec::new();
        // No `ops/` yet: a project whose first log was written but not its first op
        let rd = match std::fs::read_dir(self.dir.join(OPS)) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
            Err(e) => return Err(e.into()),
        };
        let mut names: Vec<PathBuf> = rd
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "log"))
            .collect();
        names.sort();
        for p in names {
            out.push(Self::read_all(&p)?);
        }
        Ok(out)
    }

    /// Replaces one device's file with exactly these ops (a file whose tail did not check out).
    pub fn rewrite_ops(&self, device: &str, ops: &[Op]) -> Result<()> {
        let path = self.dir.join(OPS).join(format!("{device}.log"));
        let bytes = Self::frames(ops)?;
        self.writer
            .run(path.clone(), move || {
                if bytes.is_empty() {
                    match std::fs::remove_file(&path) {
                        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                        _ => return Ok(()),
                    }
                }
                write_atomic(&path, &bytes)
            })
            .0
    }
}
