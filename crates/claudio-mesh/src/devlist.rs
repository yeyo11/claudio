//! The person's device list: an append-only set of entries signed by the person key.
//!
//! Each entry names the heads it saw (`prev`), so the entries form a hash-linked chain, and a
//! device holding the person key appends on top of every head it knows. Two devices holding the
//! person key may append at the same time; the chain then has two heads until the next entry joins
//! them. The state is a function of the *set* of entries, never of their order, so every device
//! that holds the same entries computes the same list:
//!
//! - a device is enrolled by an `enrol` entry carrying its certificate;
//! - a rename is last-writer-wins on `(at_ms, entry hash)`;
//! - a revocation is final: no later entry brings the device back, and a device revoked before its
//!   enrolment arrived stays revoked.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

use anyhow::{Result, anyhow, bail};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};

use crate::keys::{
    DeviceCert, FORMAT_VERSION, check_name, hexb, hexb_vec, now_ms, pk_from_hex, pk_hex, sign, signed_msg,
    verify,
};

const ENTRY_DOMAIN: &str = "claudio-mesh/device-list-entry";
const ENTRY_ID_DOMAIN: &str = "claudio-mesh/device-list-entry-id";
/// A person has a handful of devices; this bounds what a buggy or hostile signer can make us hold.
pub const MAX_ENTRIES: usize = 4096;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Change {
    /// The person's display name; the first entry of every list.
    Person { name: String },
    Enrol {
        cert: DeviceCert,
        /// Whether the device was handed the person key (it may enrol others and sign recoveries)
        holds_person_key: bool,
    },
    Rename {
        #[serde(with = "hexb")]
        device: String,
        name: String,
    },
    Revoke {
        #[serde(with = "hexb")]
        device: String,
        reason: String,
    },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub v: u32,
    #[serde(with = "hexb")]
    pub person: String,
    #[serde(with = "hexb_vec")]
    pub prev: Vec<String>,
    pub at_ms: u64,
    pub change: Change,
    #[serde(with = "hexb")]
    pub sig: String,
}

impl Entry {
    fn unsigned(&self) -> Entry {
        Entry { sig: String::new(), ..self.clone() }
    }

    pub fn hash(&self) -> String {
        blake3::hash(&signed_msg(ENTRY_ID_DOMAIN, self)).to_hex().to_string()
    }

    /// Signature and shape, without looking at any other entry.
    pub fn check(&self, person: &str) -> Result<()> {
        if self.v != FORMAT_VERSION {
            bail!("entry of version {}", self.v);
        }
        if self.person != person {
            bail!("entry of another person");
        }
        verify(&self.person, ENTRY_DOMAIN, &self.unsigned(), &self.sig)?;
        match &self.change {
            Change::Person { name } => {
                check_name(name)?;
            }
            Change::Enrol { cert, .. } => {
                cert.verify()?;
                if cert.person != self.person {
                    bail!("certificate of another person");
                }
            }
            Change::Rename { device, name } => {
                pk_from_hex(device)?;
                check_name(name)?;
            }
            Change::Revoke { device, reason } => {
                pk_from_hex(device)?;
                if reason.len() > 512 {
                    bail!("revocation reason too long");
                }
            }
        }
        Ok(())
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Revocation {
    pub at_ms: u64,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub device: String,
    pub name: String,
    pub enrolled_ms: u64,
    pub holds_person_key: bool,
    #[serde(skip)]
    pub cert: DeviceCert,
    pub revoked: Option<Revocation>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub person_name: Option<String>,
    pub devices: BTreeMap<String, DeviceInfo>,
    /// Revoked ids, including ones whose enrolment this device never saw.
    pub revoked: BTreeSet<String>,
}

#[derive(Debug, Default)]
pub struct MergeReport {
    pub added: Vec<String>,
    pub refused: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct DeviceList {
    person: String,
    entries: BTreeMap<String, Entry>,
}

impl DeviceList {
    pub fn new(person: &str) -> Self {
        DeviceList { person: person.to_string(), entries: BTreeMap::new() }
    }

    /// The list a person's first device starts: the person's name, then that device.
    pub fn genesis(person: &SecretKey, person_name: &str, first: DeviceCert) -> Result<Self> {
        let mut list = DeviceList::new(&pk_hex(&person.public()));
        list.append(person, Change::Person { name: check_name(person_name)? })?;
        list.append(person, Change::Enrol { cert: first, holds_person_key: true })?;
        Ok(list)
    }

    pub fn person(&self) -> &str {
        &self.person
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn contains(&self, hash: &str) -> bool {
        self.entries.contains_key(hash)
    }

    pub fn heads(&self) -> Vec<String> {
        let referenced: BTreeSet<&String> = self.entries.values().flat_map(|e| &e.prev).collect();
        self.entries.keys().filter(|h| !referenced.contains(h)).cloned().collect()
    }

    /// Every entry, parents before children, so a receiver can apply them in one pass.
    pub fn entries(&self) -> Vec<Entry> {
        let mut depth: BTreeMap<&str, usize> = BTreeMap::new();
        fn depth_of<'a>(
            h: &'a str,
            all: &'a BTreeMap<String, Entry>,
            memo: &mut BTreeMap<&'a str, usize>,
        ) -> usize {
            if let Some(d) = memo.get(h) {
                return *d;
            }
            let d = all
                .get(h)
                .map(|e| e.prev.iter().map(|p| depth_of(p, all, memo) + 1).max().unwrap_or(0))
                .unwrap_or(0);
            memo.insert(h, d);
            d
        }
        let mut out: Vec<(usize, &String, &Entry)> =
            self.entries.iter().map(|(h, e)| (depth_of(h, &self.entries, &mut depth), h, e)).collect();
        out.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(b.1)));
        out.into_iter().map(|(_, _, e)| e.clone()).collect()
    }

    pub fn append(&mut self, person: &SecretKey, change: Change) -> Result<Entry> {
        if pk_hex(&person.public()) != self.person {
            bail!("the person key does not own this device list");
        }
        let mut entry = Entry {
            v: FORMAT_VERSION,
            person: self.person.clone(),
            prev: self.heads(),
            at_ms: now_ms(),
            change,
            sig: String::new(),
        };
        entry.sig = sign(person, ENTRY_DOMAIN, &entry.unsigned());
        entry.check(&self.person)?;
        if self.entries.len() >= MAX_ENTRIES {
            bail!("the device list is full");
        }
        self.entries.insert(entry.hash(), entry.clone());
        Ok(entry)
    }

    /// Adds every valid entry whose parents are known, in any order the entries come in.
    ///
    /// At most [`MAX_ENTRIES`] incoming entries are looked at: a list never holds more, and each one
    /// costs a signature check. The rest are applied parents first in one pass (each entry counts
    /// its missing parents and is released when the last one arrives), so a chain sent in reverse
    /// costs the same as one sent in order.
    pub fn merge(&mut self, incoming: impl IntoIterator<Item = Entry>) -> MergeReport {
        let mut report = MergeReport::default();
        let mut waiting: HashMap<String, Entry> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        let mut skipped = 0usize;
        for (i, e) in incoming.into_iter().enumerate() {
            if i >= MAX_ENTRIES {
                skipped += 1;
                continue;
            }
            let h = e.hash();
            if self.entries.contains_key(&h) || waiting.contains_key(&h) {
                continue;
            }
            match e.check(&self.person) {
                Ok(()) => {
                    order.push(h.clone());
                    waiting.insert(h, e);
                }
                Err(err) => report.refused.push(format!("{}: {err:#}", &h[..12])),
            }
        }
        if skipped > 0 {
            report.refused.push(format!("{skipped} entries past the {MAX_ENTRIES} a list holds"));
        }
        let mut missing: HashMap<&str, usize> = HashMap::new();
        let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
        let mut ready: VecDeque<&str> = VecDeque::new();
        for h in &order {
            let e = &waiting[h];
            let parents: BTreeSet<&str> =
                e.prev.iter().map(String::as_str).filter(|p| !self.entries.contains_key(*p)).collect();
            for p in &parents {
                children.entry(p).or_default().push(h);
            }
            if parents.is_empty() {
                ready.push_back(h);
            }
            missing.insert(h, parents.len());
        }
        let mut done: HashSet<&str> = HashSet::new();
        while let Some(h) = ready.pop_front() {
            done.insert(h);
            if self.entries.len() >= MAX_ENTRIES {
                report.refused.push(format!("{}: the device list is full", &h[..12]));
                continue;
            }
            let Some(e) = waiting.get(h) else { continue };
            self.entries.insert(h.to_string(), e.clone());
            report.added.push(h.to_string());
            for c in children.remove(h).unwrap_or_default() {
                let left = missing.get_mut(c).expect("every child counts its parents");
                *left -= 1;
                if *left == 0 {
                    ready.push_back(c);
                }
            }
        }
        for h in &order {
            if !done.contains(h.as_str()) {
                report.refused.push(format!("{}: a parent entry is missing", &h[..12]));
            }
        }
        report
    }

    pub fn view(&self) -> View {
        let mut view = View::default();
        let mut person_name: Option<(u64, String, String)> = None;
        let mut names: BTreeMap<String, (u64, String, String)> = BTreeMap::new();
        let mut enrols: BTreeMap<String, (u64, String, DeviceCert, bool)> = BTreeMap::new();
        let mut revocations: BTreeMap<String, (u64, String, Revocation)> = BTreeMap::new();
        for (h, e) in &self.entries {
            let key = (e.at_ms, h.clone());
            match &e.change {
                Change::Person { name } => {
                    if person_name.as_ref().is_none_or(|p| (p.0, p.1.clone()) < key) {
                        person_name = Some((e.at_ms, h.clone(), name.clone()));
                    }
                }
                Change::Enrol { cert, holds_person_key } => {
                    let cur = enrols.get(&cert.device);
                    if cur.is_none_or(|c| (c.0, c.1.clone()) < key) {
                        enrols.insert(
                            cert.device.clone(),
                            (e.at_ms, h.clone(), cert.clone(), *holds_person_key),
                        );
                    }
                }
                Change::Rename { device, name } => {
                    let cur = names.get(device);
                    if cur.is_none_or(|c| (c.0, c.1.clone()) < key) {
                        names.insert(device.clone(), (e.at_ms, h.clone(), name.clone()));
                    }
                }
                Change::Revoke { device, reason } => {
                    // The earliest revocation is the one shown; any one of them is final
                    let cur = revocations.get(device);
                    if cur.is_none_or(|c| (c.0, c.1.clone()) > key) {
                        let r = Revocation { at_ms: e.at_ms, reason: reason.clone() };
                        revocations.insert(device.clone(), (e.at_ms, h.clone(), r));
                    }
                }
            }
        }
        view.person_name = person_name.map(|p| p.2);
        for (device, (_, _, cert, holds)) in enrols {
            let name = names.get(&device).map(|n| n.2.clone()).unwrap_or(cert.device_name.clone());
            view.devices.insert(
                device.clone(),
                DeviceInfo {
                    device: device.clone(),
                    name,
                    enrolled_ms: cert.issued_ms,
                    holds_person_key: holds,
                    revoked: revocations.get(&device).map(|r| r.2.clone()),
                    cert,
                },
            );
        }
        view.revoked = revocations.into_keys().collect();
        view
    }

    /// When `device` was revoked after `witness` was enrolled: the time of the earliest entry that
    /// revokes `device` and has an entry enrolling `witness` among its ancestors. `None` when every
    /// revocation of it came before that enrolment or beside it on another branch: the revoking
    /// device had not seen `witness` yet. The order is the list's own, never a clock.
    pub fn revoked_since_enrolled(&self, witness: &str, device: &str) -> Option<u64> {
        let enrols: HashSet<&str> = self
            .entries
            .iter()
            .filter(|(_, e)| matches!(&e.change, Change::Enrol { cert, .. } if cert.device == witness))
            .map(|(h, _)| h.as_str())
            .collect();
        if enrols.is_empty() {
            return None;
        }
        self.entries
            .iter()
            .filter(|(_, e)| matches!(&e.change, Change::Revoke { device: d, .. } if d == device))
            .filter(|(h, _)| {
                let mut seen: HashSet<&str> = HashSet::new();
                let mut todo: Vec<&str> = vec![h.as_str()];
                while let Some(x) = todo.pop() {
                    if !seen.insert(x) {
                        continue;
                    }
                    if x != h.as_str() && enrols.contains(x) {
                        return true;
                    }
                    if let Some(e) = self.entries.get(x) {
                        todo.extend(e.prev.iter().map(String::as_str));
                    }
                }
                false
            })
            .map(|(_, e)| e.at_ms)
            .min()
    }

    pub fn is_revoked(&self, device: &str) -> bool {
        self.entries.values().any(|e| matches!(&e.change, Change::Revoke { device: d, .. } if d == device))
    }

    /// The person's own entries as JSON values, for the state file and the recovery file.
    pub fn from_entries(person: &str, entries: Vec<Entry>) -> Result<Self> {
        let mut list = DeviceList::new(person);
        let report = list.merge(entries);
        if let Some(r) = report.refused.first() {
            return Err(anyhow!("device list entry refused: {r}"));
        }
        Ok(list)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(person: &SecretKey, name: &str) -> (SecretKey, DeviceCert) {
        let sk = SecretKey::generate();
        let cert = DeviceCert::issue(person, &sk.public(), name);
        (sk, cert)
    }

    #[test]
    fn genesis_enrols_the_first_device_with_the_person_key() {
        let jose = SecretKey::generate();
        let (_, yeyo) = device(&jose, "PC-Yeyo");
        let list = DeviceList::genesis(&jose, "Jose", yeyo.clone()).unwrap();
        let view = list.view();
        assert_eq!(view.person_name.as_deref(), Some("Jose"));
        let d = &view.devices[&yeyo.device];
        assert_eq!(d.name, "PC-Yeyo");
        assert!(d.holds_person_key);
        assert!(d.revoked.is_none());
        assert_eq!(list.heads().len(), 1);
    }

    #[test]
    fn rename_and_revoke_and_revocation_is_final() {
        let jose = SecretKey::generate();
        let (_, yeyo) = device(&jose, "PC-Yeyo");
        let (_, rati) = device(&jose, "PC-Rati");
        let mut list = DeviceList::genesis(&jose, "Jose", yeyo).unwrap();
        list.append(&jose, Change::Enrol { cert: rati.clone(), holds_person_key: false }).unwrap();
        list.append(&jose, Change::Rename { device: rati.device.clone(), name: "Rati".into() }).unwrap();
        assert_eq!(list.view().devices[&rati.device].name, "Rati");
        list.append(&jose, Change::Revoke { device: rati.device.clone(), reason: "lost".into() }).unwrap();
        // Enrolling the same key again does not bring it back
        list.append(&jose, Change::Enrol { cert: rati.clone(), holds_person_key: false }).unwrap();
        let view = list.view();
        assert_eq!(view.devices[&rati.device].revoked.as_ref().unwrap().reason, "lost");
        assert!(list.is_revoked(&rati.device));
    }

    #[test]
    fn concurrent_appends_converge_in_any_order() {
        let jose = SecretKey::generate();
        let (_, a) = device(&jose, "A");
        let (_, b) = device(&jose, "B");
        let (_, c) = device(&jose, "C");
        let base = DeviceList::genesis(&jose, "Jose", a.clone()).unwrap();
        // Two holders of the person key append without seeing each other
        let mut left = base.clone();
        let mut right = base.clone();
        left.append(&jose, Change::Enrol { cert: b.clone(), holds_person_key: false }).unwrap();
        right.append(&jose, Change::Revoke { device: c.device.clone(), reason: "x".into() }).unwrap();
        right.append(&jose, Change::Rename { device: a.device.clone(), name: "A2".into() }).unwrap();
        let mut l2 = left.clone();
        let mut r2 = right.clone();
        let mut rev = right.entries();
        rev.reverse();
        assert_eq!(l2.merge(rev).added.len(), 2);
        assert_eq!(r2.merge(left.entries()).added.len(), 1);
        assert_eq!(l2.view(), r2.view());
        assert_eq!(l2.heads().len(), 2);
        // The next append joins both heads
        let e = l2.append(&jose, Change::Rename { device: b.device.clone(), name: "B2".into() });
        assert_eq!(e.unwrap().prev.len(), 2);
        assert_eq!(l2.heads().len(), 1);
        // C was revoked before its enrolment arrived: it stays revoked
        l2.append(&jose, Change::Enrol { cert: c.clone(), holds_person_key: false }).unwrap();
        assert!(l2.view().devices[&c.device].revoked.is_some());
    }

    #[test]
    fn entries_of_another_person_or_tampered_are_refused() {
        let jose = SecretKey::generate();
        let mallory = SecretKey::generate();
        let (_, a) = device(&jose, "A");
        let mut list = DeviceList::genesis(&jose, "Jose", a.clone()).unwrap();
        let (_, m) = device(&mallory, "M");
        let mut theirs = DeviceList::genesis(&mallory, "Mallory", m).unwrap();
        let report = list.merge(theirs.entries());
        assert_eq!(report.added.len(), 0);
        assert_eq!(report.refused.len(), 2);
        // A certificate of Mallory's inside an entry signed by Jose's key is refused too
        let (_, m2) = device(&mallory, "M2");
        assert!(list.append(&jose, Change::Enrol { cert: m2, holds_person_key: false }).is_err());
        // Mallory cannot sign into Jose's list
        assert!(
            theirs
                .append(&mallory, Change::Revoke { device: a.device.clone(), reason: String::new() })
                .is_ok()
        );
        let mut forged = list.entries().pop().unwrap();
        forged.change = Change::Revoke { device: a.device.clone(), reason: "forged".into() };
        let report = list.merge(vec![forged]);
        assert!(report.added.is_empty());
        assert!(report.refused[0].contains("signature"));
        assert!(!list.is_revoked(&a.device));
    }

    #[test]
    fn an_entry_whose_parent_is_missing_waits_outside() {
        let jose = SecretKey::generate();
        let (_, a) = device(&jose, "A");
        let (_, b) = device(&jose, "B");
        let mut full = DeviceList::genesis(&jose, "Jose", a).unwrap();
        full.append(&jose, Change::Enrol { cert: b, holds_person_key: false }).unwrap();
        let all = full.entries();
        let mut partial = DeviceList::new(full.person());
        let report = partial.merge(vec![all[2].clone()]);
        assert!(report.added.is_empty());
        assert!(report.refused[0].contains("parent"));
        assert_eq!(partial.merge(all).added.len(), 3);
        assert_eq!(partial.view(), full.view());
    }

    /// Security review, finding 6: a chain sent newest first is applied in one merge, and a frame
    /// with more entries than a list holds is cut before any signature is checked.
    #[test]
    fn a_reversed_chain_merges_whole_and_an_oversized_frame_is_cut() {
        let jose = SecretKey::generate();
        let (_, a) = device(&jose, "A");
        let mut full = DeviceList::genesis(&jose, "Jose", a.clone()).unwrap();
        for i in 0..300 {
            full.append(&jose, Change::Rename { device: a.device.clone(), name: format!("A{i}") }).unwrap();
        }
        let mut reversed = full.entries();
        reversed.reverse();
        let mut other = DeviceList::new(full.person());
        let report = other.merge(reversed);
        assert!(report.refused.is_empty(), "{:?}", report.refused);
        assert_eq!(report.added.len(), 302);
        assert_eq!(other.view(), full.view());

        let one = full.entries().pop().unwrap();
        let mut flood = Vec::new();
        for i in 0..MAX_ENTRIES as u64 + 500 {
            flood.push(Entry { at_ms: i, ..one.clone() });
        }
        let report = DeviceList::new(full.person()).merge(flood);
        assert!(report.added.is_empty());
        assert!(
            report.refused.iter().any(|r| r.starts_with("500 entries past")),
            "{:?}",
            report.refused.last()
        );
    }

    #[test]
    fn entries_round_trip_through_json_and_postcard() {
        let jose = SecretKey::generate();
        let (_, a) = device(&jose, "A");
        let list = DeviceList::genesis(&jose, "Jose", a).unwrap();
        let entries = list.entries();
        let json = serde_json::to_string(&entries).unwrap();
        let back: Vec<Entry> = serde_json::from_str(&json).unwrap();
        assert_eq!(DeviceList::from_entries(list.person(), back).unwrap().view(), list.view());
        let bin = postcard::to_allocvec(&entries).unwrap();
        let back: Vec<Entry> = postcard::from_bytes(&bin).unwrap();
        assert_eq!(back, entries);
    }

    #[test]
    fn a_revocation_follows_an_enrolment_only_when_it_saw_it() {
        let jose = SecretKey::generate();
        let (_, a) = device(&jose, "A");
        let (_, b) = device(&jose, "B");
        let (_, phone) = device(&jose, "Phone");
        let mut list = DeviceList::genesis(&jose, "Jose", a.clone()).unwrap();
        list.append(&jose, Change::Enrol { cert: b.clone(), holds_person_key: false }).unwrap();
        list.append(&jose, Change::Enrol { cert: phone.clone(), holds_person_key: false }).unwrap();
        let mut branch = list.clone();
        let r = list
            .append(&jose, Change::Revoke { device: phone.device.clone(), reason: "lost".into() })
            .unwrap();
        assert_eq!(list.revoked_since_enrolled(&a.device, &phone.device), Some(r.at_ms));
        assert_eq!(list.revoked_since_enrolled(&b.device, &phone.device), Some(r.at_ms));
        assert_eq!(list.revoked_since_enrolled(&a.device, &b.device), None, "B is not revoked");
        // Enrolled after the revocation
        let (_, c) = device(&jose, "C");
        list.append(&jose, Change::Enrol { cert: c.clone(), holds_person_key: false }).unwrap();
        assert_eq!(list.revoked_since_enrolled(&c.device, &phone.device), None);
        // Enrolled on another branch, beside the revocation: the revoking device had not seen it
        let (_, d) = device(&jose, "D");
        branch.append(&jose, Change::Enrol { cert: d.clone(), holds_person_key: false }).unwrap();
        list.merge(branch.entries());
        assert_eq!(list.revoked_since_enrolled(&d.device, &phone.device), None);
        assert_eq!(
            list.revoked_since_enrolled("ab", &phone.device),
            None,
            "a device the list never enrolled"
        );
    }
}
