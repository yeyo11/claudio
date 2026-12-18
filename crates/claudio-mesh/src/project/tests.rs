//! The op log's properties: any delivery order of the same ops and entries converges to the same
//! projection and heads; authentic ops that do not count are kept and left out; the checks hold on
//! disk as on the wire.

use std::collections::BTreeMap;
use std::io::Write as _;

use iroh::SecretKey;
use serde_json::json;

use super::hlc::Hlc;
use super::members::{Chain, Entry, MemberBody, Role};
use super::op::{Body, H, Op};
use super::projection::Verdict;
use super::store::{Disk, Meta};
use super::*;
use crate::keys::{DeviceCert, pk_hex};

/// splitmix64: a seeded generator, so a failing seed can be run again.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }

    fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = self.below(i + 1);
            v.swap(i, j);
        }
    }
}

fn me(person: &SecretKey, name: &str, holds_person_key: bool) -> Me {
    let device_sk = SecretKey::generate();
    let cert = DeviceCert::issue(person, &device_sk.public(), name);
    Me {
        device: pk_hex(&device_sk.public()),
        device_sk,
        cert,
        person: pk_hex(&person.public()),
        person_name: Some(name.into()),
        person_sk: holds_person_key.then(|| person.clone()),
        peers: Vec::new(),
    }
}

fn add(owner: &SecretKey, prev: &str, person: &SecretKey, name: &str, role: Role, at: u64) -> Entry {
    Entry::signed(
        owner,
        Some(prev.into()),
        Hlc::new(at, 0),
        MemberBody::Add { person: H::new(pk_hex(&person.public())), name: name.into(), role },
    )
}

/// An op signed as `me` would sign it, past the checks `append_local` makes: what a buggy or
/// hostile device could send.
fn raw(p: &mut Project, me: &Me, chat: Option<&str>, body: Body, now: u64) -> Op {
    if !p.logs.contains_key(&me.device) {
        let (op, _) = p.sign_op(me, None, Body::Device { cert: me.cert.clone() }, now);
        assert!(p.ingest(vec![op]).refused.is_empty());
    }
    let (op, _) = p.sign_op(me, chat.map(str::to_string), body, now);
    let r = p.ingest(vec![op.clone()]);
    assert!(r.refused.is_empty(), "{:?}", r.refused);
    op
}

fn sync(from: &Project, to: &mut Project) {
    to.merge_entries(from.entries());
    let theirs: BTreeMap<String, u64> = to.heads().into_iter().map(|(d, (s, _))| (d, s)).collect();
    let r = to.ingest(from.missing_for(&theirs));
    assert!(r.refused.is_empty(), "{:?}", r.refused);
}

fn heads(p: &Project) -> BTreeMap<String, (u64, String)> {
    p.heads()
}

struct World {
    genesis: Entry,
    devices: Vec<Me>,
    replicas: Vec<Project>,
    /// Carl's person key, which certifies as many devices of his as he likes
    carl: SecretKey,
}

/// The owner (two devices with the person key), Ana (member, two devices), Bea (viewer) and Carl
/// (member, removed halfway), each device with its own replica.
fn world(rng: &mut Rng) -> World {
    let owner = SecretKey::generate();
    let (ana, bea, carl) = (SecretKey::generate(), SecretKey::generate(), SecretKey::generate());
    let genesis = Entry::genesis(&owner, "Board", "Jose", Hlc::new(1_000, 0));
    let e1 = add(&owner, &genesis.id(), &ana, "Ana", Role::Member, 1_001);
    let e2 = add(&owner, &e1.id(), &bea, "Bea", Role::Viewer, 1_002);
    let e3 = add(&owner, &e2.id(), &carl, "Carl", Role::Member, 1_003);
    let devices = vec![
        me(&owner, "Jose", true),
        me(&owner, "Jose", true),
        me(&ana, "Ana", false),
        me(&ana, "Ana", false),
        me(&bea, "Bea", false),
        me(&carl, "Carl", false),
    ];
    let mut replicas = Vec::new();
    for _ in &devices {
        let mut p = Project::new(Chain::from_genesis(genesis.clone()).unwrap(), Meta::default(), None);
        let mut entries = vec![e3.clone(), e2.clone(), e1.clone()];
        rng.shuffle(&mut entries);
        assert!(p.merge_entries(entries).refused.is_empty());
        replicas.push(p);
    }
    World { genesis, devices, replicas, carl }
}

const OWNER_A: usize = 0;
const OWNER_B: usize = 1;
const BEA: usize = 4;
const CARL: usize = 5;

/// One random step of one device on its own replica.
fn step(w: &mut World, rng: &mut Rng, d: usize, now: u64) {
    let me = &w.devices[d];
    let p = &mut w.replicas[d];
    let items: Vec<String> = p.projection().column(None).into_iter().map(|(_, id)| id).collect();
    let chat = rng.chance(30).then(|| format!("chat-{}", rng.below(3)));
    let pick = |rng: &mut Rng| items.get(rng.below(items.len().max(1))).cloned();
    let req = match rng.below(9) {
        0 | 1 => AppendReq::ItemCreate {
            fields: serde_json::from_value(
                json!({"title": format!("item {}", rng.below(1000)), "status": "todo"}),
            )
            .unwrap(),
        },
        2 | 3 => match pick(rng) {
            Some(item) => AppendReq::ItemSet {
                item,
                field: ["title", "description", "priority"][rng.below(3)].into(),
                value: json!(format!("v{}", rng.below(5))),
            },
            None => AppendReq::Post { text: "first".into() },
        },
        4 => match pick(rng) {
            Some(item) => AppendReq::ItemMove {
                item,
                after: pick(rng),
                status: Some(["todo", "in_progress", "in_review"][rng.below(3)].into()),
            },
            None => AppendReq::Post { text: "nothing to move".into() },
        },
        5 => match pick(rng) {
            Some(item) => AppendReq::ItemComment { item, text: format!("comment {}", rng.below(100)) },
            None => AppendReq::Post { text: "no items".into() },
        },
        6 => match pick(rng) {
            Some(item) if rng.chance(50) => {
                AppendReq::Claim { item, branch: Some("task/x".into()), ttl_ms: None }
            }
            Some(item) => AppendReq::Release { item },
            None => AppendReq::Post { text: "no items".into() },
        },
        7 => AppendReq::Message { to: w.devices[2].person.clone(), to_chat: chat.clone(), text: "hi".into() },
        _ => AppendReq::Post { text: format!("post {}", rng.below(100)) },
    };
    // A move after the item itself is refused by the daemon; so is a move whose `after` is in another column
    // Refusals expected: a viewer writes nothing, a removed member who heard of it neither
    let r = p.append_local(me, vec![req.clone()], chat.clone(), now);
    match r {
        Ok(_) => {}
        Err(e) if e.reason == Some("forbidden") => assert_eq!(d, BEA, "{req:?}"),
        Err(e) if e.reason == Some("not-a-member") => assert_eq!(d, CARL, "{req:?}"),
        Err(e) => assert_eq!(e.reason, Some("no-such-item"), "{d} {req:?}: {e:?}"),
    }
}

/// Every op and entry held anywhere, as one list of deliveries.
enum Delivery {
    Op(Op),
    Entry(Entry),
}

fn everything(w: &World) -> Vec<Delivery> {
    let mut ops: BTreeMap<String, Op> = BTreeMap::new();
    let mut entries: BTreeMap<String, Entry> = BTreeMap::new();
    for r in &w.replicas {
        for op in r.missing_for(&BTreeMap::new()) {
            ops.insert(op.id(), op);
        }
        for e in r.entries() {
            entries.insert(e.id(), e);
        }
    }
    entries.remove(&w.genesis.id());
    ops.into_values().map(Delivery::Op).chain(entries.into_values().map(Delivery::Entry)).collect()
}

fn deliver(genesis: &Entry, all: &[Delivery], rng: &mut Rng) -> Project {
    let mut order: Vec<usize> = (0..all.len()).collect();
    rng.shuffle(&mut order);
    // Some deliveries twice, as a peer and a ref would both bring them
    for _ in 0..all.len() / 10 {
        order.push(rng.below(all.len()));
    }
    let mut p = Project::new(Chain::from_genesis(genesis.clone()).unwrap(), Meta::default(), None);
    let mut i = 0;
    while i < order.len() {
        let n = 1 + rng.below(24);
        let batch = &order[i..(i + n).min(order.len())];
        i += n;
        let mut ops = Vec::new();
        let mut entries = Vec::new();
        for &k in batch {
            match &all[k] {
                Delivery::Op(o) => ops.push(o.clone()),
                Delivery::Entry(e) => entries.push(e.clone()),
            }
        }
        // Ops before the entries they may need, as often as after
        if rng.chance(50) {
            assert!(p.ingest(ops).refused.is_empty());
            assert!(p.merge_entries(entries).refused.is_empty());
        } else {
            assert!(p.merge_entries(entries).refused.is_empty());
            assert!(p.ingest(ops).refused.is_empty());
        }
    }
    assert_eq!(p.pending.len(), 0, "every op found its place");
    p
}

fn reasons(p: &Project) -> BTreeMap<&'static str, usize> {
    let mut out = BTreeMap::new();
    for l in p.logs.values() {
        for op in &l.ops {
            if let Verdict::Excluded(r) | Verdict::Waiting(r) = p.verdict_of(op) {
                *out.entry(r).or_default() += 1;
            }
        }
    }
    out
}

#[test]
fn any_delivery_order_converges_to_the_same_projection_and_heads() {
    // More seeds for a longer search: CLAUDIO_MESH_SEEDS=500 cargo test any_delivery_order
    let seeds: u64 = std::env::var("CLAUDIO_MESH_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(12);
    for seed in 0..seeds {
        let mut rng = Rng(seed);
        let mut w = world(&mut rng);
        let mut clocks: Vec<u64> = (0..w.devices.len()).map(|i| 10_000 + i as u64 * 300).collect();
        for round in 0..120 {
            let d = rng.below(w.devices.len());
            clocks[d] += rng.below(2_500) as u64;
            step(&mut w, &mut rng, d, clocks[d]);
            // A pair of devices meets now and then
            if rng.chance(20) {
                let (a, b) = (rng.below(w.devices.len()), rng.below(w.devices.len()));
                if a != b {
                    let from = w.replicas[a].clone();
                    sync(&from, &mut w.replicas[b]);
                }
            }
            if round == 60 {
                // The owner removes Carl, who keeps writing on his own replica until he hears of it
                let carl = w.devices[CARL].person.clone();
                let me = &w.devices[OWNER_A];
                w.replicas[OWNER_A]
                    .append_local(me, vec![AppendReq::MemberRemove { person: carl }], None, clocks[OWNER_A])
                    .unwrap();
            }
            if round == 61 && seed % 2 == 0 {
                // The owner's second device, not having heard, changes a role: a fork of the chain
                let bea = w.devices[BEA].person.clone();
                let me = &w.devices[OWNER_B];
                w.replicas[OWNER_B]
                    .append_local(
                        me,
                        vec![AppendReq::MemberRole { person: bea, role: "member".into() }],
                        None,
                        clocks[OWNER_B],
                    )
                    .unwrap();
            }
        }
        // After the removal: an op of Carl's beyond what the owner saw, with a later clock
        let carl_me = &w.devices[CARL];
        raw(&mut w.replicas[CARL], carl_me, None, Body::Post { text: "still here".into() }, 9_999_999);
        // An agent setting Done, past the local check
        let ana = &w.devices[2];
        let item = w.replicas[2].projection().column(None).first().map(|(_, id)| id.clone());
        let ana_had_item = item.is_some();
        if let Some(item) = item {
            let body = Body::ItemSet { item: H::new(item), field: "status".into(), value: "\"done\"".into() };
            raw(&mut w.replicas[2], ana, Some("chat-x"), body, clocks[2] + 1);
        }

        let all = everything(&w);
        let reference = deliver(&w.genesis, &all, &mut rng);
        let seen_reasons = reasons(&reference);
        for _ in 0..6 {
            let other = deliver(&w.genesis, &all, &mut rng);
            assert_eq!(other.hash(), reference.hash(), "seed {seed}");
            assert_eq!(heads(&other), heads(&reference), "seed {seed}");
            assert_eq!(other.chain().head(), reference.chain().head(), "seed {seed}");
            assert_eq!(other.projection().to_json(), reference.projection().to_json());
            assert_eq!(reasons(&other), seen_reasons);
        }
        // The replicas themselves converge once every pair has met
        for i in 0..w.replicas.len() {
            for j in 0..w.replicas.len() {
                if i != j {
                    let from = w.replicas[i].clone();
                    sync(&from, &mut w.replicas[j]);
                }
            }
        }
        for r in &w.replicas {
            assert_eq!(r.hash(), reference.hash(), "seed {seed}");
            assert_eq!(heads(r), heads(&reference));
        }
        // Kept and left out, never dropped: every op is in the heads, and the excluded ones are counted
        let total: usize = reference.logs.values().map(|l| l.ops.len()).sum();
        assert_eq!(total, all.iter().filter(|d| matches!(d, Delivery::Op(_))).count());
        // Carl's last op names the chain he knew: before his removal (the clock decides) or after it
        if reference.chain().role_now(&w.devices[CARL].person).is_none() {
            assert!(
                seen_reasons.contains_key("after-removal") || seen_reasons.contains_key("not-a-member"),
                "seed {seed}: {seen_reasons:?}"
            );
        }
        if ana_had_item {
            assert!(seen_reasons.contains_key("done-by-a-chat"), "seed {seed}");
        }
        assert_eq!(reference.projection().waiting, 0);
    }
}

#[test]
fn a_removal_counts_what_the_owner_saw_and_what_came_before_it() {
    let mut rng = Rng(7);
    let w = world(&mut rng);
    let carl = &w.devices[CARL];
    let mut c = w.replicas[CARL].clone();
    let early = raw(&mut c, carl, None, Body::Post { text: "seen by the owner".into() }, 20_000);
    let mut owner = w.replicas[OWNER_A].clone();
    sync(&c, &mut owner);
    let late_before =
        raw(&mut c, carl, None, Body::Post { text: "written before, arrives after".into() }, 20_500);
    // The owner removes Carl at 30 s, having seen only the first post
    owner
        .append_local(
            &w.devices[OWNER_A],
            vec![AppendReq::MemberRemove { person: carl.person.clone() }],
            None,
            30_000,
        )
        .unwrap();
    // Carl's clock runs on; this one is after the removal and past the heads the owner recorded
    c.meta.clock = Hlc::new(40_000, 0);
    let after = raw(&mut c, carl, None, Body::Post { text: "after".into() }, 40_000);
    sync(&c, &mut owner);
    assert_eq!(owner.verdict_of(&early), Verdict::Effective);
    assert_eq!(owner.verdict_of(&late_before), Verdict::Effective);
    assert_eq!(owner.verdict_of(&after), Verdict::Excluded("after-removal"));
    let state = owner.projection().to_json();
    let texts: Vec<&str> =
        state["channel"].as_array().unwrap().iter().map(|p| p["text"].as_str().unwrap()).collect();
    assert_eq!(texts, ["seen by the owner", "written before, arrives after"]);
    // Kept in the log: Carl's head is the excluded op
    assert_eq!(owner.heads()[&carl.device].1, after.id());
    // Carl, told of the removal, writes nothing more
    sync(&owner, &mut c);
    let e = c.append_local(carl, vec![AppendReq::Post { text: "x".into() }], None, 50_000).unwrap_err();
    assert_eq!(e.reason, Some("not-a-member"));
}

#[test]
fn local_writes_are_checked_before_anything_is_signed() {
    let mut rng = Rng(3);
    let mut w = world(&mut rng);
    let (owner, ana, bea) = (&w.devices[OWNER_A], &w.devices[2], &w.devices[BEA]);
    let mut pa = w.replicas[2].clone();
    let mut pb = w.replicas[BEA].clone();
    let p = &mut w.replicas[OWNER_A];
    let (out, _) = p
        .append_local(
            owner,
            vec![AppendReq::ItemCreate {
                fields: serde_json::from_value(json!({"title": "A", "status": "todo"})).unwrap(),
            }],
            None,
            10_000,
        )
        .unwrap();
    let item = out[0]["item"].as_str().unwrap().to_string();
    let n = p.len();
    // A batch with one bad request signs nothing
    let e = p
        .append_local(
            owner,
            vec![
                AppendReq::Post { text: "ok".into() },
                AppendReq::ItemSet { item: "ab".repeat(32), field: "title".into(), value: json!("x") },
            ],
            None,
            10_001,
        )
        .unwrap_err();
    assert_eq!(e.reason, Some("no-such-item"));
    assert_eq!(p.len(), n);
    // An agent never sets Done, by any route
    for req in [
        AppendReq::ItemSet { item: item.clone(), field: "status".into(), value: json!("done") },
        AppendReq::ItemMove { item: item.clone(), after: None, status: Some("done".into()) },
        AppendReq::ItemCreate { fields: serde_json::from_value(json!({"status": "done"})).unwrap() },
    ] {
        let e = p.append_local(owner, vec![req], Some("chat-1".into()), 10_002).unwrap_err();
        assert_eq!(e.reason, Some("forbidden"));
    }
    // A person does
    p.append_local(
        owner,
        vec![AppendReq::ItemSet { item: item.clone(), field: "status".into(), value: json!("done") }],
        None,
        10_003,
    )
    .unwrap();
    assert_eq!(p.projection().field(&item, "status"), Some(json!("done")));
    // An agent writes no membership, a member who is not the owner neither, a viewer nothing
    let rm = || AppendReq::MemberRemove { person: bea.person.clone() };
    assert_eq!(
        p.append_local(owner, vec![rm()], Some("c".into()), 10_004).unwrap_err().reason,
        Some("forbidden")
    );
    assert_eq!(pa.append_local(ana, vec![rm()], None, 10_005).unwrap_err().reason, Some("not-owner"));
    let e = pb.append_local(bea, vec![AppendReq::Post { text: "x".into() }], None, 10_006).unwrap_err();
    assert_eq!(e.reason, Some("forbidden"));
    // Bad shapes
    let bad = AppendReq::ItemCreate { fields: serde_json::from_value(json!({"status": "doing"})).unwrap() };
    assert_eq!(p.append_local(owner, vec![bad], None, 10_007).unwrap_err().reason, Some("bad-params"));
    let bad = AppendReq::ItemCreate { fields: serde_json::from_value(json!({"Rank": "V"})).unwrap() };
    assert_eq!(p.append_local(owner, vec![bad], None, 10_008).unwrap_err().reason, Some("bad-params"));
}

#[test]
fn moves_order_a_column_and_close_edits_are_a_conflict() {
    let mut rng = Rng(5);
    let mut w = world(&mut rng);
    let owner = &w.devices[OWNER_A];
    let mut a = w.replicas[2].clone();
    let p = &mut w.replicas[OWNER_A];
    let mut ids = Vec::new();
    for t in ["a", "b", "c"] {
        let (out, _) = p
            .append_local(
                owner,
                vec![AppendReq::ItemCreate {
                    fields: serde_json::from_value(json!({"title": t, "status": "todo"})).unwrap(),
                }],
                None,
                20_000,
            )
            .unwrap();
        ids.push(out[0]["item"].as_str().unwrap().to_string());
    }
    let order = |p: &Project| -> Vec<String> {
        p.projection().column(Some("todo")).into_iter().map(|(_, id)| id).collect()
    };
    assert_eq!(order(p), ids);
    // c to the top, then a after b
    p.append_local(
        owner,
        vec![AppendReq::ItemMove { item: ids[2].clone(), after: None, status: None }],
        None,
        20_001,
    )
    .unwrap();
    p.append_local(
        owner,
        vec![AppendReq::ItemMove { item: ids[0].clone(), after: Some(ids[1].clone()), status: None }],
        None,
        20_002,
    )
    .unwrap();
    assert_eq!(order(p), [ids[2].clone(), ids[1].clone(), ids[0].clone()]);

    // Ana and the owner retitle one item 500 ms apart without seeing each other: the later wins and
    // the other is shown
    sync(p, &mut a);
    let ana = &w.devices[2];
    a.meta.clock = Hlc::new(30_000, 0);
    a.append_local(
        ana,
        vec![AppendReq::ItemSet { item: ids[1].clone(), field: "title".into(), value: json!("Ana's") }],
        None,
        30_000,
    )
    .unwrap();
    p.meta.clock = Hlc::new(30_500, 0);
    p.append_local(
        owner,
        vec![AppendReq::ItemSet { item: ids[1].clone(), field: "title".into(), value: json!("Jose's") }],
        None,
        30_500,
    )
    .unwrap();
    sync(&a, p);
    sync(p, &mut a);
    assert_eq!(a.hash(), p.hash());
    let state = p.projection().to_json();
    let it = state["items"].as_array().unwrap().iter().find(|i| i["id"] == json!(ids[1])).unwrap();
    assert_eq!(it["fields"]["title"], json!("Jose's"));
    assert_eq!(it["conflicts"][0]["field"], json!("title"));
    assert_eq!(it["conflicts"][0]["value"], json!("Ana's"));
    // The history keeps the overwritten text
    let hist = p.projection().history(&ids[1]);
    assert!(hist.iter().any(|h| h["value"] == json!("Ana's")));
}

#[test]
fn ops_of_a_stranger_or_a_forged_certificate_never_enter_the_log() {
    let mut rng = Rng(11);
    let mut w = world(&mut rng);
    let stranger = SecretKey::generate();
    let s = me(&stranger, "Eve", false);
    let p = &mut w.replicas[OWNER_A];
    let head = p.chain().head().to_string();
    let first = Op::signed(
        &s.device_sk,
        p.id(),
        &s.person,
        1,
        None,
        Hlc::new(1, 0),
        &head,
        None,
        Body::Device { cert: s.cert.clone() },
    );
    let post = Op::signed(
        &s.device_sk,
        p.id(),
        &s.person,
        2,
        Some(first.id()),
        Hlc::new(2, 0),
        &head,
        None,
        Body::Post { text: "let me in".into() },
    );
    let r = p.ingest(vec![first, post]);
    // Not refused, not taken: they wait (bounded) for an `add` that names Eve
    assert!(r.added.is_empty());
    assert_eq!(p.len(), 0);
    assert_eq!(p.pending.len(), 2);
    // A device certificate made by Eve for Ana's person: the certificate does not verify
    let ana_person = &w.devices[2].person;
    let dev = SecretKey::generate();
    let mut fake = DeviceCert::issue(&stranger, &dev.public(), "fake");
    fake.person = ana_person.clone();
    let op = Op::signed(
        &dev,
        p.id(),
        ana_person,
        1,
        None,
        Hlc::new(1, 0),
        p.chain().head(),
        None,
        Body::Device { cert: fake },
    );
    let r = p.ingest(vec![op]);
    assert_eq!(r.refused.len(), 1, "{:?}", r.refused);
    // The check it cost is the sender's strike (`fallback`), as is a forged membership entry's
    assert!(r.fallback);
    let mut entry = add(&stranger, p.chain().head(), &stranger, "Eve", Role::Member, 9);
    entry.owner = H::new(p.chain().owner().to_string());
    let r = p.merge_entries(vec![entry]);
    assert_eq!(r.refused.len(), 1, "{:?}", r.refused);
    assert!(r.fallback);
    // Another project's op
    let mut other = w.replicas[OWNER_A].clone();
    other.id = "cd".repeat(32);
    let o = raw(&mut other, &w.devices[OWNER_A], None, Body::Post { text: "x".into() }, 1);
    assert_eq!(w.replicas[OWNER_A].ingest(vec![o]).refused.len(), 1);
}

#[test]
fn a_project_on_disk_loads_back_and_a_torn_or_forged_tail_is_cut() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-project-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut rng = Rng(9);
    let w = world(&mut rng);
    let owner = &w.devices[OWNER_A];
    let id = w.genesis.id();
    let disk = Disk::open(&dir, &id).unwrap();
    disk.append_entries(&w.replicas[OWNER_A].entries()).unwrap();
    let mut p =
        Project::new(Chain::from_genesis(w.genesis.clone()).unwrap(), Meta::default(), Some(disk.clone()));
    p.merge_entries(w.replicas[OWNER_A].entries());
    for i in 0..20 {
        p.append_local(owner, vec![AppendReq::Post { text: format!("post {i}") }], None, 10_000 + i).unwrap();
    }
    let loaded = Project::load(&dir, &id).unwrap();
    assert_eq!(loaded.hash(), p.hash());
    assert_eq!(loaded.heads(), p.heads());
    assert_eq!(loaded.len(), 21);

    use std::os::unix::fs::PermissionsExt;
    let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&dir.join("projects")), 0o700);
    assert_eq!(mode(disk.dir()), 0o700);
    assert_eq!(mode(&disk.dir().join("ops")), 0o700);
    let file = disk.dir().join("ops").join(format!("{}.log", owner.device));
    assert_eq!(mode(&file), 0o600);
    assert_eq!(mode(&disk.dir().join("members.log")), 0o600);

    // A torn last frame is cut off
    let len = std::fs::metadata(&file).unwrap().len();
    std::fs::OpenOptions::new().append(true).open(&file).unwrap().write_all(&[9, 0, 0, 0, 1, 2]).unwrap();
    let loaded = Project::load(&dir, &id).unwrap();
    assert_eq!(loaded.len(), 21);
    assert_eq!(std::fs::metadata(&file).unwrap().len(), len);

    // An op rewritten by hand in the middle: it and everything after it leave the file
    let mut ops = disk.load_ops().unwrap().remove(0);
    if let Body::Post { text } = &mut ops[10].body {
        *text = "forged".into();
    }
    disk.rewrite_ops(&owner.device, &ops).unwrap();
    let loaded = Project::load(&dir, &id).unwrap();
    assert_eq!(loaded.len(), 10);
    assert_eq!(Disk::open(&dir, &id).unwrap().load_ops().unwrap()[0].len(), 10);
    assert!(!loaded.projection().to_json().to_string().contains("forged"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_invite_is_joined_by_its_person_only_and_both_sides_converge() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-invite-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (jose, ana, eve) = (SecretKey::generate(), SecretKey::generate(), SecretKey::generate());
    let (j, a, a2, e) =
        (me(&jose, "Jose", true), me(&ana, "Ana", false), me(&ana, "Ana", false), me(&eve, "Eve", false));
    let mut pj = Projects::open(&dir.join("j"));
    let mut pa = Projects::open(&dir.join("a"));
    let mut pe = Projects::open(&dir.join("e"));
    let (v, changed) =
        pj.call("project.create", json!({"name": "Board", "remote": "/tmp/x.git"}), Ok(&j), 1_000).unwrap();
    assert!(changed.is_some());
    let project = v["project"].as_str().unwrap().to_string();
    assert_eq!(v["role"], json!("owner"));
    // Without the person key, no project and no invite
    let e1 = pj.call("project.create", json!({"name": "X"}), Ok(&a), 1_000).unwrap_err();
    assert_eq!(e1.reason, Some("no-person-key"));
    let (inv, _) = pj
        .call("project.invite", json!({"project": project, "person": a.person, "name": "Ana"}), Ok(&j), 2_000)
        .unwrap();
    let ticket = inv["ticket"].as_str().unwrap().to_string();
    assert!(ticket.starts_with("claudio-invite:1:"));
    // Another person holding the ticket is refused; an expired ticket too
    let err = pe.call("project.join", json!({"ticket": ticket}), Ok(&e), 3_000).unwrap_err();
    assert_eq!(err.reason, Some("not-invitee"));
    let err = pa.call("project.join", json!({"ticket": ticket}), Ok(&a), u64::MAX / 2).unwrap_err();
    assert_eq!(err.reason, Some("ticket-expired"));
    let err = pa.call("project.join", json!({"ticket": "claudio-invite:1:00"}), Ok(&a), 3_000).unwrap_err();
    assert_eq!(err.reason, Some("bad-ticket"));
    let (joined, _) = pa.call("project.join", json!({"ticket": ticket}), Ok(&a), 3_000).unwrap();
    assert_eq!(joined["role"], json!("member"));
    assert_eq!(joined["remote"], json!("/tmp/x.git"));
    // Ana writes before any op of Jose's has reached her
    let (out, _) = pa
        .call(
            "project.append",
            json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "From Ana", "status": "todo"}}]}),
            Ok(&a),
            4_000,
        )
        .unwrap();
    let item = out["ops"][0]["item"].as_str().unwrap().to_string();
    let (_, ch) = pj
        .call(
            "project.append",
            json!({"project": project, "ops": [{"type": "post", "text": "hello"}]}),
            Ok(&j),
            4_100,
        )
        .unwrap();
    assert!(ch.is_some());
    // Each side hands the other what it lacks
    let (ja, aj) = (pj.get(&project).unwrap().clone(), pa.get(&project).unwrap().clone());
    pj.get_mut(&project).unwrap().ingest(aj.missing_for(&BTreeMap::new()));
    let r = pa.get_mut(&project).unwrap().ingest(ja.missing_for(&BTreeMap::new()));
    assert!(r.refused.is_empty());
    assert_eq!(pj.get(&project).unwrap().hash(), pa.get(&project).unwrap().hash());
    let (state, _) = pj.call("project.state", json!({"project": project}), Ok(&j), 5_000).unwrap();
    assert_eq!(state["items"][0]["id"], json!(item));
    assert_eq!(state["items"][0]["createdBy"]["person"], json!(a.person));
    assert_eq!(state["channel"][0]["text"], json!("hello"));
    let (members, _) = pj.call("project.members", json!({"project": project}), Ok(&j), 5_000).unwrap();
    assert_eq!(members["members"].as_array().unwrap().len(), 2);
    assert_eq!(members["members"][1]["devices"][0]["device"], json!(a.device));
    let (log, _) = pj.call("project.log", json!({"project": project, "item": item}), Ok(&j), 5_000).unwrap();
    assert_eq!(log["ops"][0]["type"], json!("item.create"));
    assert_eq!(log["ops"][0]["status"], json!("effective"));
    assert_eq!(log["history"].as_array().unwrap().len(), 3);
    // Ana's second device joins with the same ticket
    let mut pa2 = Projects::open(&dir.join("a2"));
    pa2.call("project.join", json!({"ticket": ticket}), Ok(&a2), 3_000).unwrap();
    // The projects load back from disk as they were
    let again = Projects::open(&dir.join("j"));
    assert_eq!(again.get(&project).unwrap().hash(), pj.get(&project).unwrap().hash());
    assert_eq!(again.ids(), vec![project.clone()]);
    // Locked: reads answer, writes do not
    let locked = Err(RpcError::app("locked", "x"));
    assert!(pj.call("project.list", json!({}), locked.clone(), 1).is_ok());
    assert_eq!(
        pj.call("project.append", json!({"project": project, "ops": []}), locked, 1).unwrap_err().reason,
        Some("locked")
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_run_of_ten_thousand_ops_checks_by_its_head() {
    let mut rng = Rng(1);
    let w = world(&mut rng);
    let owner = &w.devices[OWNER_A];
    let mut p = w.replicas[OWNER_A].clone();
    let mut now = 10_000;
    for i in 0..10_000 {
        now += 1;
        let (op, _) = if i == 0 {
            p.sign_op(owner, None, Body::Device { cert: owner.cert.clone() }, now)
        } else {
            p.sign_op(owner, None, Body::Post { text: format!("p{i}") }, now)
        };
        // Taken without checks: the run is checked below, as a joining device would
        let id = op.id();
        let l = p.logs.entry(owner.device.clone()).or_insert_with(|| DevLog {
            person: owner.person.clone(),
            ops: Vec::new(),
            ids: Vec::new(),
        });
        l.ops.push(op);
        l.ids.push(id);
    }
    let ops = p.missing_for(&BTreeMap::new());
    let mut fresh = w.replicas[OWNER_B].clone();
    let t = std::time::Instant::now();
    let r = fresh.ingest(ops.clone());
    let run = t.elapsed();
    assert!(!r.fallback && r.refused.is_empty());
    assert_eq!(fresh.len(), 10_000);
    // One signature at the end gone bad: the ops are checked one by one, and all but it stand
    let mut bad = ops;
    bad.last_mut().unwrap().sig = "00".repeat(64);
    let mut fresh = w.replicas[OWNER_B].clone();
    let r = fresh.ingest(bad);
    assert!(r.fallback);
    assert_eq!(fresh.len(), 9_999);
    eprintln!("TIMING project-run-10000 {:.1}", run.as_secs_f64() * 1000.0);
}

#[test]
fn a_removed_member_cannot_write_on_with_a_clock_set_back() {
    let mut rng = Rng(13);
    let w = world(&mut rng);
    let carl = &w.devices[CARL];
    let mut c = w.replicas[CARL].clone();
    raw(&mut c, carl, None, Body::Post { text: "seen by the owner".into() }, 20_000);
    let mut owner = w.replicas[OWNER_A].clone();
    sync(&c, &mut owner);
    owner
        .append_local(
            &w.devices[OWNER_A],
            vec![AppendReq::MemberRemove { person: carl.person.clone() }],
            None,
            30_000,
        )
        .unwrap();
    // Carl, out, keeps his clock just before the removal and writes on: the counter grows, the
    // milliseconds stay
    let late: Vec<Op> = (0..=projection::MAX_PAST_HEADS)
        .map(|i| raw(&mut c, carl, None, Body::Post { text: format!("late {i}") }, 29_000))
        .collect();
    assert!(late.iter().all(|o| o.at < Hlc::new(30_000, 0)));
    // And from a device his person key certifies now, which the owner never saw
    let phone = me(&w.carl, "Carl's phone", false);
    let from_phone = raw(&mut c, &phone, None, Body::Post { text: "from the phone".into() }, 29_000);
    sync(&c, &mut owner);
    // What was in flight counts, up to the bound; nothing past it, nothing from the new device
    assert_eq!(owner.verdict_of(&late[0]), Verdict::Effective);
    assert_eq!(owner.verdict_of(&late[late.len() - 2]), Verdict::Effective);
    assert_eq!(owner.verdict_of(&late[late.len() - 1]), Verdict::Excluded("after-removal"));
    assert_eq!(owner.verdict_of(&from_phone), Verdict::Excluded("after-removal"));
    // Kept in the log all the same, so heads converge
    assert_eq!(owner.heads()[&phone.device].1, from_phone.id());
}

/// Ops nobody can take: a device's log from seq 2 on, its seq 1 never sent. They wait in the room
/// until it is full; none needs a signature to get there.
fn ops_that_never_join(project: &str, members: &str, n: usize) -> Vec<Op> {
    let stranger = SecretKey::generate();
    let dev = me(&stranger, "Eve", false);
    let template = Op::signed(
        &dev.device_sk,
        project,
        &dev.person,
        2,
        Some("ab".repeat(32)),
        Hlc::new(1, 0),
        members,
        None,
        Body::Post { text: "x".into() },
    );
    (0..n).map(|i| Op { seq: i as u64 + 2, ..template.clone() }).collect()
}

#[test]
fn ops_that_never_join_do_not_keep_the_others_out() {
    let mut rng = Rng(17);
    let w = world(&mut rng);
    let mut p = w.replicas[OWNER_A].clone();
    let junk = ops_that_never_join(p.id(), p.chain().head(), MAX_PENDING);
    let r = p.ingest(junk);
    assert!(r.refused.is_empty(), "{:?}", r.refused.first());
    assert_eq!(p.pending.len(), MAX_PENDING);
    // The room is full: one more that waits is turned away
    let more = ops_that_never_join(p.id(), p.chain().head(), 1);
    assert_eq!(p.ingest(more).refused.len(), 1);
    // Ana's ops arrive in order, even backwards in one delivery: they join at once and need no room
    let ana = &w.devices[2];
    let mut a = w.replicas[2].clone();
    let first = raw(&mut a, ana, None, Body::Post { text: "one".into() }, 5_000);
    let second = raw(&mut a, ana, None, Body::Post { text: "two".into() }, 5_001);
    let ops = a.missing_for(&BTreeMap::new());
    assert_eq!(ops.len(), 3);
    let r = p.ingest(ops.into_iter().rev().collect());
    assert!(r.refused.is_empty(), "{:?}", r.refused);
    assert_eq!(r.added.len(), 3);
    assert!(p.holds_seq(&ana.device, 3));
    assert_eq!(p.verdict_of(&first), Verdict::Effective);
    assert_eq!(p.verdict_of(&second), Verdict::Effective);
    // And the owner's own writes still go in
    let owner = &w.devices[OWNER_A];
    p.append_local(owner, vec![AppendReq::Post { text: "still here".into() }], None, 6_000).unwrap();
    assert_eq!(p.pending.len(), MAX_PENDING);
}

#[test]
fn a_ticket_never_carries_the_credentials_of_the_owners_remote() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-invite-remote-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (jose, ana) = (SecretKey::generate(), SecretKey::generate());
    let (j, a) = (me(&jose, "Jose", true), me(&ana, "Ana", false));
    let mut pj = Projects::open(&dir.join("j"));
    let remote = "https://jose:ghp_s3cret@example.org/team/board.git";
    let (v, _) =
        pj.call("project.create", json!({"name": "Board", "remote": remote}), Ok(&j), 1_000).unwrap();
    let project = v["project"].as_str().unwrap().to_string();
    // The owner's own device keeps the remote as given
    assert_eq!(v["remote"], json!(remote));
    let (inv, _) = pj
        .call("project.invite", json!({"project": project, "person": a.person, "name": "Ana"}), Ok(&j), 2_000)
        .unwrap();
    let ticket = inv["ticket"].as_str().unwrap();
    let bytes = hex::decode(ticket.strip_prefix(members::TICKET_PREFIX).unwrap()).unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("s3cret"));
    assert!(!String::from_utf8_lossy(&bytes).contains("jose:"));
    let opened = Ticket::open(ticket).unwrap();
    assert_eq!(opened.ticket.remote.as_deref(), Some("https://example.org/team/board.git"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_remote_is_shared_without_its_user_info() {
    for (given, shared) in [
        ("https://tok@example.org/b.git", "https://example.org/b.git"),
        ("https://x-access-token:tok@example.org:8443/b.git", "https://example.org:8443/b.git"),
        ("http://u:p@example.org/b.git", "http://example.org/b.git"),
        ("ssh://git:pw@example.org/b.git", "ssh://git@example.org/b.git"),
        ("ssh://git@example.org/b.git", "ssh://git@example.org/b.git"),
        ("git@example.org:team/b.git", "git@example.org:team/b.git"),
        ("/srv/git/b.git", "/srv/git/b.git"),
        ("file:///srv/git/b.git", "file:///srv/git/b.git"),
        ("https://example.org/a@b/c.git", "https://example.org/a@b/c.git"),
    ] {
        assert_eq!(shareable_remote(given), shared, "{given}");
    }
}
