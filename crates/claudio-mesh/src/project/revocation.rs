//! Replicated device revocations (plan, "Replicated device revocations"): every member's daemon
//! learns that a person revoked one of their devices, checks it against that person's key alone, and
//! enforces it in the project.
//!
//! - **The proof is the person's own list.** A record carries the person's whole device list
//!   ([`crate::devlist`]), chained and signed by the person key, whose public half is the person id.
//!   A member checks every entry with the person id alone; nothing new is signed by the person key.
//! - **The cut is per project, by heads.** The device that publishes a record adds, for each device
//!   the list revokes, a head, and signs the record with its own device key. Its certificate is in
//!   the list, so a member knows it is the person's. An op of a revoked device past that head is kept
//!   and excluded, whatever its clock says; one at or below it still counts. Unlike a removed
//!   member's, a revoked device gets no window for writes in flight: a device is revoked because it
//!   was lost, and a window that trusts its clock would be the thief's quota (the owner's ruling on
//!   H1 of the 2026-12-27 review).
//! - **Only a witness sets a head** ([`super::Project::my_revocation`]). A publisher repeats the head
//!   the project already cuts at, if any; otherwise it gives its own count of the device's log only
//!   when an entry enrolling it precedes the revocation in the list, it joined the project before
//!   the revocation and it has caught up with the project since it joined or started; otherwise it
//!   gives none. So a republish (the list grew) never reopens what was shut, and a device with empty
//!   or partial logs (just joined, or behind) never erases the lost device's history (the owner's
//!   ruling on mesh-1 and mesh-2 of the final review). A device no record gives a head is revoked
//!   (refused live) with nothing cut until a witness publishes.
//! - **The earliest view cuts.** Across publishers a device's head is the smallest any record gives
//!   it, so a later, wider view (a device of the person that took more of the lost one's writes
//!   before it heard of the revocation) never reopens what an earlier one shut (ruling on M2). The
//!   price: honest writes of the lost device that the first witness never saw are left out.
//! - **A revoked device publishes nothing.** Lists are append-only, so a revoked device can always
//!   show an older prefix in which it is not revoked yet. A publisher is judged against the longest
//!   list held for its person (every record's entries merged), and a record whose publisher that
//!   list revokes is refused, or dropped once a later record shows it (M1).
//! - **Determinism.** What counts depends only on the set of records held, never on the order they
//!   came in: per person and publisher the larger record is kept, a record of a publisher the merged
//!   list revokes is dropped whenever it came, and a device's head is the smallest of the rest.
//! - **Beside the log, not in it.** Records travel in their own git namespace and in a live frame
//!   that only a peer announcing [`REVOCATIONS_VERSION`] is sent, so a daemon of 0.26.1 never meets
//!   a value it cannot decode. They are stored per project, in `revocations.json`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use anyhow::{Result, bail};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};

use super::hlc::Hlc;
use super::op::H;
use crate::devlist::{self, DeviceList};
use crate::keys::{DeviceCert, FORMAT_VERSION, hexb, pk_hex, sign, verify};

/// The version of the revocation frames and refs a daemon speaks, announced in the project hello
pub const REVOCATIONS_VERSION: u8 = 1;
const RECORD_DOMAIN: &str = "claudio-mesh/project-revocation";
/// Records kept per person: one per publishing device. A person has a handful of devices
pub const MAX_PUBLISHERS: usize = 64;
/// What starts a sealed blob of records in the revocations' namespace, once opened
pub const BLOB_MAGIC: &[u8] = b"claudio-mesh/revocations\n";
/// The file a project's records are kept in, beside its meta
pub const FILE: &str = "revocations.json";

/// One device's publication of its person's revocations into one project.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub v: u32,
    pub project: H,
    /// The person whose list this is: the key that signed every entry
    pub person: H,
    /// The person's whole device list, parents first
    pub entries: Vec<devlist::Entry>,
    /// The publisher's clock in the project when it published: the window's bound
    pub at: Hlc,
    /// Per revoked device the publisher witnessed, the last seq of it that cuts
    /// ([`super::Project::my_revocation`] says which); a device it did not witness has none
    pub heads: Vec<(H, u64)>,
    /// The publishing device, one of the list's devices and not revoked by it
    pub publisher: DeviceCert,
    #[serde(with = "hexb")]
    pub sig: String,
}

impl Record {
    fn unsigned(&self) -> Record {
        Record { sig: String::new(), ..self.clone() }
    }

    /// A record of `list`'s revocations for `project`, signed by this device, with the head `head`
    /// gives each revoked device (none for a device it answers `None` for).
    pub fn publish(
        device: &SecretKey,
        cert: &DeviceCert,
        project: &str,
        list: &DeviceList,
        at: Hlc,
        head: impl Fn(&str) -> Option<u64>,
    ) -> Record {
        let view = list.view();
        let heads = view.revoked.iter().filter_map(|d| Some((H::new(d.clone()), head(d)?))).collect();
        let mut r = Record {
            v: FORMAT_VERSION,
            project: H::new(project),
            person: H::new(list.person()),
            entries: list.entries(),
            at,
            heads,
            publisher: cert.clone(),
            sig: String::new(),
        };
        debug_assert_eq!(pk_hex(&device.public()), cert.device);
        r.sig = sign(device, RECORD_DOMAIN, &r.unsigned());
        r
    }

    /// An id for the record, over everything it carries.
    pub fn id(&self) -> String {
        blake3::hash(&postcard::to_allocvec(self).unwrap_or_default()).to_hex().to_string()
    }

    /// Every check that needs nothing but the record: the list against the person id, the publisher
    /// against the list, the signature against the publisher, and the heads against the list.
    /// Answers the devices the list revokes.
    pub fn check(&self, project: &str) -> Result<BTreeSet<String>> {
        if self.v != FORMAT_VERSION {
            bail!("a revocation of version {}", self.v);
        }
        if self.project.0 != project {
            bail!("a revocation of another project");
        }
        if self.entries.len() > devlist::MAX_ENTRIES {
            bail!("a device list past {} entries", devlist::MAX_ENTRIES);
        }
        let list = DeviceList::from_entries(&self.person.0, self.entries.clone())?;
        let view = list.view();
        self.publisher.verify()?;
        if self.publisher.person != self.person.0 {
            bail!("the publisher is another person's device");
        }
        match view.devices.get(&self.publisher.device) {
            Some(d) if d.revoked.is_none() => {}
            Some(_) => bail!("the publisher is revoked"),
            None => bail!("the publisher is not in the list"),
        }
        verify(&self.publisher.device, RECORD_DOMAIN, &self.unsigned(), &self.sig)?;
        if view.revoked.is_empty() {
            bail!("the list revokes no device");
        }
        let mut seen = HashSet::new();
        for (d, _) in &self.heads {
            if !view.revoked.contains(&d.0) {
                bail!("a head of a device the list does not revoke");
            }
            if !seen.insert(&d.0) {
                bail!("a device's head twice");
            }
        }
        Ok(view.revoked)
    }

    /// The order between two records of one publisher: a longer list, then a later clock, then the
    /// signature. A total order, so every daemon keeps the same one.
    fn rank(&self) -> (usize, Hlc, &str) {
        (self.entries.len(), self.at, &self.sig)
    }
}

/// What taking records did.
#[derive(Debug, Default)]
pub struct Taken {
    /// Records new here (kept), what live sync passes on
    pub added: Vec<Record>,
    pub refused: Vec<String>,
    /// Of those, the ones that did not check out (the others name someone the project does not)
    pub forged: usize,
    /// The cut of some device changed: the projection is worked out again
    pub changed: bool,
}

/// Where a revoked device's writes stop counting: the smallest head any record gives it. No window
/// past it, whatever the op's clock. A device no record gives a head (no device that witnessed its
/// log has published yet) is revoked, so refused live, but nothing of it is cut until one does: a
/// device that never saw its log must not erase its history (the owner's ruling on mesh-2 of the
/// final review).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cut {
    /// The earliest clock of a record that revokes the device, for display; it decides nothing
    pub at: Hlc,
    pub head: Option<u64>,
}

impl Cut {
    /// Whether the device's op at `seq` still counts.
    pub fn counts(&self, seq: u64) -> bool {
        self.head.is_none_or(|h| seq <= h)
    }
}

/// One project's records, and the cut each revoked device gets.
#[derive(Clone, Debug, Default)]
pub struct Revocations {
    /// Person → publisher → the record kept
    records: BTreeMap<String, BTreeMap<String, Record>>,
    /// Person → the longest list held: every kept record's entries merged, each entry checked once
    lists: BTreeMap<String, DeviceList>,
    /// Device → its person and its cut
    cuts: HashMap<String, (String, Cut)>,
}

/// The longest list held for a person: every record's entries merged. Each record was checked whole
/// when taken, so the merge only joins them.
fn merged<'a>(person: &str, records: impl IntoIterator<Item = &'a Record>) -> DeviceList {
    let mut list = DeviceList::new(person);
    for r in records {
        list.merge(r.entries.iter().cloned());
    }
    list
}

impl Revocations {
    /// Takes records, each checked; `named` says whether a person belongs in the project (whom no
    /// entry names is not kept).
    pub fn take(&mut self, project: &str, records: Vec<Record>, named: impl Fn(&str) -> bool) -> Taken {
        let mut out = Taken::default();
        for r in records {
            let short = r.publisher.device.get(..8).unwrap_or("?").to_string();
            // What is held already, or ranks below it, costs no check: a peer that sends the same
            // records again makes this device verify no list
            if self
                .records
                .get(&r.person.0)
                .and_then(|m| m.get(&r.publisher.device))
                .is_some_and(|cur| cur.rank() >= r.rank())
            {
                continue;
            }
            if !named(&r.person.0) {
                out.refused.push(format!("{short}: a revocation of someone the project does not name"));
                continue;
            }
            if let Err(e) = r.check(project) {
                out.forged += 1;
                out.refused.push(format!("{short}: {e:#}"));
                continue;
            }
            // The record checks against the list it carries; the person's longest list may revoke
            // its publisher already (an older prefix shown by the revoked device itself)
            let mut list =
                self.lists.get(&r.person.0).cloned().unwrap_or_else(|| DeviceList::new(&r.person.0));
            list.merge(r.entries.iter().cloned());
            if list.is_revoked(&r.publisher.device) {
                out.forged += 1;
                out.refused
                    .push(format!("{short}: the publisher is revoked by a longer list of its person's"));
                continue;
            }
            let by_person = self.records.entry(r.person.0.clone()).or_default();
            match by_person.get(&r.publisher.device) {
                Some(cur) if cur.rank() >= r.rank() => continue,
                None if by_person.len() >= MAX_PUBLISHERS => {
                    out.refused.push(format!("{short}: past {MAX_PUBLISHERS} publishers of one person"));
                    continue;
                }
                _ => {}
            }
            by_person.insert(r.publisher.device.clone(), r.clone());
            self.lists.insert(r.person.0.clone(), list);
            out.added.push(r);
        }
        if !out.added.is_empty() {
            let before = self.cuts_key();
            self.drop_revoked_publishers();
            out.added.retain(|r| self.record_by(&r.person.0, &r.publisher.device) == Some(r));
            self.recompute();
            out.changed = before != self.cuts_key();
        }
        out
    }

    /// Drops every record whose publisher the person's merged list revokes: taken before the
    /// record that revokes it arrived, it would otherwise go on deciding cuts.
    fn drop_revoked_publishers(&mut self) {
        for (person, by_publisher) in self.records.iter_mut() {
            let Some(list) = self.lists.get(person) else { continue };
            let n = by_publisher.len();
            by_publisher.retain(|publisher, _| !list.is_revoked(publisher));
            // The list is again what the records kept carry, as a restart reads it from them
            if by_publisher.len() != n {
                self.lists.insert(person.clone(), merged(person, by_publisher.values()));
            }
        }
        self.records.retain(|_, m| !m.is_empty());
        let records = &self.records;
        self.lists.retain(|p, _| records.contains_key(p));
    }

    fn cuts_key(&self) -> BTreeMap<String, (String, Hlc, Option<u64>)> {
        self.cuts.iter().map(|(d, (p, c))| (d.clone(), (p.clone(), c.at, c.head))).collect()
    }

    fn recompute(&mut self) {
        let mut cuts: HashMap<String, (String, Cut)> = HashMap::new();
        for (person, by_publisher) in &self.records {
            let Some(list) = self.lists.get(person) else { continue };
            let first = by_publisher.values().map(|r| r.at).min().unwrap_or_default();
            for d in list.view().revoked {
                // A record gives a head only for a device its publisher witnessed; the smallest
                // wins. One no record gives a head is revoked with nothing cut yet
                let mut cut = Cut { at: first, head: None };
                for r in by_publisher.values() {
                    let Some((_, head)) = r.heads.iter().find(|(h, _)| h.0 == d) else { continue };
                    cut.head = Some(cut.head.map_or(*head, |h| h.min(*head)));
                }
                cuts.insert(d, (person.clone(), cut));
            }
        }
        self.cuts = cuts;
    }

    /// The cut of `device` when `person` revoked it.
    pub fn cut(&self, person: &str, device: &str) -> Option<&Cut> {
        self.cuts.get(device).filter(|(p, _)| p == person).map(|(_, c)| c)
    }

    /// Whether `person` revoked `device`, by a record held here.
    pub fn revoked(&self, person: &str, device: &str) -> bool {
        self.cut(person, device).is_some()
    }

    /// The devices `person` revoked.
    pub fn revoked_of(&self, person: &str) -> BTreeSet<String> {
        self.cuts.iter().filter(|(_, (p, _))| p == person).map(|(d, _)| d.clone()).collect()
    }

    /// Every record held.
    pub fn records(&self) -> Vec<Record> {
        self.records.values().flat_map(|m| m.values().cloned()).collect()
    }

    /// The records of one person's revocations.
    pub fn records_of(&self, person: &str) -> Vec<Record> {
        self.records.get(person).map(|m| m.values().cloned().collect()).unwrap_or_default()
    }

    /// The record one device published, if held.
    pub fn record_by(&self, person: &str, publisher: &str) -> Option<&Record> {
        self.records.get(person)?.get(publisher)
    }

    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }
}

/// A blob of records for the revocations' namespace, before it is sealed.
pub fn encode_blob(records: &[Record]) -> Vec<u8> {
    let mut out = BLOB_MAGIC.to_vec();
    out.extend(postcard::to_allocvec(records).expect("postcard encodes records"));
    out
}

pub fn decode_blob(plain: &[u8]) -> Result<Vec<Record>> {
    let Some(body) = plain.strip_prefix(BLOB_MAGIC) else { bail!("not a blob of revocations") };
    Ok(postcard::from_bytes(body)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::devlist::Change;
    use crate::keys::DeviceCert;

    struct Person {
        sk: SecretKey,
        list: DeviceList,
        devices: Vec<(SecretKey, DeviceCert)>,
    }

    fn person(n: usize) -> Person {
        let sk = SecretKey::generate();
        let devices: Vec<(SecretKey, DeviceCert)> = (0..n)
            .map(|i| {
                let d = SecretKey::generate();
                let cert = DeviceCert::issue(&sk, &d.public(), &format!("D{i}"));
                (d, cert)
            })
            .collect();
        let mut list = DeviceList::genesis(&sk, "Jose", devices[0].1.clone()).unwrap();
        for (_, c) in &devices[1..] {
            list.append(&sk, Change::Enrol { cert: c.clone(), holds_person_key: false }).unwrap();
        }
        Person { sk, list, devices }
    }

    const PROJECT: &str = "abababababababababababababababababababababababababababababababab";

    fn revoke(p: &mut Person, i: usize) {
        let device = p.devices[i].1.device.clone();
        p.list.append(&p.sk, Change::Revoke { device, reason: "lost".into() }).unwrap();
    }

    fn publish(p: &Person, by: usize, at: u64, head: u64) -> Record {
        let (sk, cert) = &p.devices[by];
        Record::publish(sk, cert, PROJECT, &p.list, Hlc::new(at, 0), |_| Some(head))
    }

    #[test]
    fn a_record_checks_with_the_person_id_alone_and_cuts_at_its_head() {
        let mut jose = person(3);
        revoke(&mut jose, 1);
        let b = jose.devices[1].1.device.clone();
        let r = publish(&jose, 0, 1_000, 5);
        assert_eq!(r.check(PROJECT).unwrap(), BTreeSet::from([b.clone()]));
        let mut revs = Revocations::default();
        let t = revs.take(PROJECT, vec![r.clone()], |_| true);
        assert!(t.changed && t.refused.is_empty(), "{:?}", t.refused);
        let person = jose.list.person().to_string();
        let cut = revs.cut(&person, &b).unwrap();
        assert!(cut.counts(5), "at the head: counts");
        // No window (H1): one past the head is out, and the op's clock is not even asked
        assert!(!cut.counts(6), "past it: excluded, whatever its clock");
        // Another person's ops on that device id are not touched
        assert!(revs.cut(&"cd".repeat(32), &b).is_none());
        // The same record again changes nothing
        let t = revs.take(PROJECT, vec![r], |_| true);
        assert!(t.added.is_empty() && !t.changed);
    }

    #[test]
    fn forged_records_are_refused() {
        let mut jose = person(3);
        revoke(&mut jose, 1);
        let good = publish(&jose, 0, 1_000, 5);
        let mut revs = Revocations::default();
        let mut forged = Vec::new();

        // A list entry signed by another key, under Jose's person id
        let mallory = SecretKey::generate();
        let mut m = good.clone();
        let last = m.entries.last_mut().unwrap();
        last.sig = sign(&mallory, "claudio-mesh/device-list-entry", &last.clone());
        forged.push(("an entry not signed by the person", m));

        // A whole list of Mallory's that names Jose's person id
        let mut mal = person(2);
        revoke(&mut mal, 1);
        let mut m = publish(&mal, 0, 1_000, 5);
        m.person = good.person.clone();
        forged.push(("another person's list", m));

        // The publisher's signature does not check out
        let mut m = good.clone();
        m.heads[0].1 = 9_999;
        forged.push(("heads changed after signing", m));

        // A publisher that is not in the list, though it signed right
        let stranger = SecretKey::generate();
        let cert = DeviceCert::issue(&jose.sk, &stranger.public(), "X");
        forged.push((
            "a publisher outside the list",
            Record::publish(&stranger, &cert, PROJECT, &jose.list, Hlc::new(1_000, 0), |_| Some(0)),
        ));

        // The revoked device publishing its own record
        forged.push(("a revoked publisher", publish(&jose, 1, 1_000, 99)));

        // Another project's record
        let (sk, cert) = &jose.devices[0];
        let other = "cd".repeat(32);
        forged.push((
            "another project",
            Record::publish(sk, cert, &other, &jose.list, Hlc::new(1_000, 0), |_| Some(0)),
        ));

        for (what, r) in forged {
            let t = revs.take(PROJECT, vec![r], |_| true);
            assert!(t.added.is_empty() && t.refused.len() == 1, "{what}: {:?}", t.refused);
        }
        assert!(revs.is_empty());
        // Whom the project does not name is not kept
        let t = revs.take(PROJECT, vec![good], |_| false);
        assert!(t.added.is_empty() && t.refused.len() == 1);
    }

    /// M1 of the 2026-12-27 review: device 1 is revoked after device 2. It shows the list as it
    /// stood in between (device 2 revoked, itself not yet) and publishes a record that would let
    /// every op device 2 ever wrote count. Refused once the longer list is held, dropped when the
    /// longer list comes after it; device 2's cut is the honest one either way.
    #[test]
    fn a_revoked_device_cannot_publish_with_an_older_list() {
        let mut jose = person(3);
        let person = jose.list.person().to_string();
        let two = jose.devices[2].1.device.clone();
        revoke(&mut jose, 2);
        let older = jose.list.clone();
        revoke(&mut jose, 1);
        let honest = publish(&jose, 0, 2_000, 5);
        let (sk, cert) = &jose.devices[1];
        let stale = Record::publish(sk, cert, PROJECT, &older, Hlc::new(u64::MAX / 2, 0), |_| Some(u64::MAX));
        assert!(stale.check(PROJECT).is_ok(), "on its own the stale record checks out");

        let mut revs = Revocations::default();
        revs.take(PROJECT, vec![honest.clone()], |_| true);
        let t = revs.take(PROJECT, vec![stale.clone()], |_| true);
        assert!(t.added.is_empty() && t.forged == 1, "{:?}", t.refused);
        assert_eq!(revs.cut(&person, &two).unwrap().head, Some(5));

        let mut revs = Revocations::default();
        let t = revs.take(PROJECT, vec![stale], |_| true);
        assert_eq!(t.added.len(), 1, "alone, it is all this daemon knows");
        let t = revs.take(PROJECT, vec![honest], |_| true);
        assert!(t.changed);
        assert_eq!(revs.records_of(&person).len(), 1, "the stale record is dropped");
        assert_eq!(revs.cut(&person, &two).unwrap().head, Some(5));
        assert!(!revs.cut(&person, &two).unwrap().counts(6));
    }

    /// M2 of the 2026-12-27 review: the phone revokes the laptop having held 3 of its ops; the home
    /// server, which had not heard yet and took 40 more from the thief, publishes later with head 43.
    /// The phone's head stands, in either order.
    #[test]
    fn a_later_wider_view_never_reopens_what_an_earlier_one_shut() {
        let mut jose = person(3);
        let person = jose.list.person().to_string();
        let laptop = jose.devices[2].1.device.clone();
        revoke(&mut jose, 2);
        let phone = publish(&jose, 0, 1_000, 3);
        let server = publish(&jose, 1, 9_000, 43);
        for order in [[phone.clone(), server.clone()], [server.clone(), phone.clone()]] {
            let mut revs = Revocations::default();
            for r in order {
                revs.take(PROJECT, vec![r], |_| true);
            }
            let cut = revs.cut(&person, &laptop).unwrap();
            assert_eq!((cut.head, cut.at), (Some(3), Hlc::new(1_000, 0)));
            assert!(!cut.counts(4));
        }
    }

    /// mesh-2 of the final review: a record that gives the device no head (its publisher never
    /// witnessed the device's log: it joined, or was enrolled, after the revocation) revokes it but
    /// cuts nothing; a witness's head cuts, and the headless record neither lowers nor raises it.
    #[test]
    fn a_record_without_a_head_revokes_and_cuts_nothing() {
        let mut jose = person(3);
        let person = jose.list.person().to_string();
        let phone = jose.devices[2].1.device.clone();
        revoke(&mut jose, 2);
        let (sk, cert) = &jose.devices[1];
        let blind = Record::publish(sk, cert, PROJECT, &jose.list, Hlc::new(5_000, 0), |_| None);
        assert!(blind.heads.is_empty());
        let witness = publish(&jose, 0, 1_000, 30);
        for order in [[blind.clone(), witness.clone()], [witness.clone(), blind.clone()]] {
            let mut revs = Revocations::default();
            let t = revs.take(PROJECT, vec![order[0].clone()], |_| true);
            assert!(t.refused.is_empty(), "{:?}", t.refused);
            let alone = *revs.cut(&person, &phone).unwrap();
            if order[0] == blind {
                assert!(revs.revoked(&person, &phone));
                assert_eq!(alone.head, None);
                assert!(alone.counts(1) && alone.counts(1_000_000), "nothing of it is cut");
            }
            revs.take(PROJECT, vec![order[1].clone()], |_| true);
            let cut = revs.cut(&person, &phone).unwrap();
            assert_eq!(cut.head, Some(30));
            assert!(cut.counts(30) && !cut.counts(31));
        }
    }

    #[test]
    fn records_combine_alike_in_any_order() {
        let mut jose = person(4);
        revoke(&mut jose, 2);
        let early = publish(&jose, 0, 1_000, 3);
        revoke(&mut jose, 3);
        let later = publish(&jose, 0, 2_000, 4);
        let other = publish(&jose, 1, 1_500, 7);
        let all = [early.clone(), later.clone(), other.clone()];
        let orders = [[0, 1, 2], [2, 1, 0], [1, 0, 2], [2, 0, 1]];
        let person = jose.list.person().to_string();
        let mut seen = None;
        for o in orders {
            let mut revs = Revocations::default();
            for i in o {
                revs.take(PROJECT, vec![all[i].clone()], |_| true);
            }
            let key = revs.cuts_key();
            // One record per publisher: the later list replaced the earlier
            assert_eq!(revs.records_of(&person).len(), 2);
            assert_eq!(revs.revoked_of(&person).len(), 2);
            let c = jose.devices[2].1.device.clone();
            assert_eq!(revs.cut(&person, &c).unwrap().head, Some(4), "the smallest head of any record");
            if let Some(s) = &seen {
                assert_eq!(s, &key);
            }
            seen = Some(key);
        }
    }

    #[test]
    fn a_blob_round_trips() {
        let mut jose = person(2);
        revoke(&mut jose, 1);
        let r = publish(&jose, 0, 1, 0);
        assert_eq!(decode_blob(&encode_blob(std::slice::from_ref(&r))).unwrap(), vec![r.clone()]);
        assert!(decode_blob(b"nope").is_err());
        let json = serde_json::to_string(&vec![r.clone()]).unwrap();
        assert_eq!(serde_json::from_str::<Vec<Record>>(&json).unwrap(), vec![r]);
    }
}
