//! The op log's properties: any delivery order of the same ops and entries converges to the same
//! projection and heads; authentic ops that do not count are kept and left out; the checks hold on
//! disk as on the wire.

use std::collections::BTreeMap;
use std::io::Write as _;

use iroh::SecretKey;
use serde_json::json;

use super::hlc::Hlc;
use super::members::{Chain, Entry, MemberBody, Role, Ticket, TicketPeer};
use super::op::{Body, H, Op};
use super::projection::Verdict;
use super::rank;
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
        holds_person_key,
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
    let state = p.projection().to_json();
    let milestones: Vec<String> = state["milestones"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap().to_string())
        .collect();
    let decisions: Vec<String> = state["memory"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["fields"]["kind"] == json!("decision"))
        .map(|e| e["id"].as_str().unwrap().to_string())
        .collect();
    let chat = rng.chance(30).then(|| format!("chat-{}", rng.below(3)));
    let pick = |rng: &mut Rng| items.get(rng.below(items.len().max(1))).cloned();
    let req = match rng.below(12) {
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
        7 => AppendReq::Message {
            to: w.devices[2].person.clone(),
            to_chat: chat.clone(),
            text: "hi".into(),
            agent: rng.chance(50).then(|| "backend".into()),
        },
        8 => match milestones.get(rng.below(milestones.len().max(1))) {
            Some(m) if rng.chance(70) => AppendReq::MilestoneSet {
                milestone: m.clone(),
                field: ["name", "state"][rng.below(2)].into(),
                value: if rng.chance(50) { json!(format!("m{}", rng.below(5))) } else { json!("closed") },
            },
            _ => AppendReq::MilestoneCreate { fields: fields(json!({"name": format!("m{}", rng.below(5))})) },
        },
        9 => AppendReq::Intake { mode: ["manual", "flow"][rng.below(2)].into(), agent: None, device: None },
        10 => match decisions.get(rng.below(decisions.len().max(1))) {
            Some(d) if rng.chance(50) => AppendReq::EntryApprove { entry: d.clone() },
            Some(d) if rng.chance(30) => AppendReq::EntryWithdraw { entry: d.clone() },
            Some(d) => AppendReq::EntryCreate {
                fields: fields(
                    json!({"kind": "decision", "title": format!("d{}", rng.below(9)), "supersedes": d}),
                ),
            },
            None => AppendReq::EntryCreate {
                fields: fields(json!({"kind": (["decision", "note"][rng.below(2)]), "title": "first"})),
            },
        },
        _ => AppendReq::Post { text: format!("post {}", rng.below(100)) },
    };
    // A milestone's state is open or closed: a name drawn for it is not one
    let req = match req {
        AppendReq::MilestoneSet { milestone, field, .. } if field == "state" => {
            AppendReq::MilestoneSet { milestone, field, value: json!(["open", "closed"][rng.below(2)]) }
        }
        other => other,
    };
    // Only the person sets their intake and writes memory: the step does not ask an agent to
    let personal = matches!(
        req,
        AppendReq::Intake { .. }
            | AppendReq::EntryCreate { .. }
            | AppendReq::EntryApprove { .. }
            | AppendReq::EntryWithdraw { .. }
    );
    let chat = if personal { None } else { chat };
    // A move after the item itself is refused by the daemon; so is a move whose `after` is in another column
    // Refusals expected: a viewer writes nothing, a removed member who heard of it neither
    let r = p.append_local(me, vec![req.clone()], chat.clone(), now);
    match r {
        Ok(_) => {}
        Err(e) if e.reason == Some("forbidden") => assert_eq!(d, BEA, "{req:?}"),
        Err(e) if e.reason == Some("not-a-member") => assert_eq!(d, CARL, "{req:?}"),
        Err(e) if e.reason == Some("not-proposed") => {}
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
            if round == 30 {
                // The owner assigns new items without assignees to Carl, then Ana: Carl's removal
                // below drops him from the items created after it, wherever they arrive
                let me = &w.devices[OWNER_A];
                let req = policy_req(
                    "members",
                    &[],
                    true,
                    "people",
                    &[&w.devices[CARL].person, &w.devices[2].person],
                );
                w.replicas[OWNER_A].append_local(me, vec![req], None, clocks[OWNER_A]).unwrap();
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
        // An agent setting its person's intake, past the local check
        let body = Body::Intake { mode: "flow".into(), agent: None, device: None };
        raw(&mut w.replicas[2], ana, Some("chat-y"), body, clocks[2] + 2);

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
        assert!(seen_reasons.contains_key("intake-by-a-chat"), "seed {seed}");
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
fn a_viewer_joins_with_its_device_written_and_a_revoked_invitee_writes_nothing_that_counts() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-revoked-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (jose, bea, carl) = (SecretKey::generate(), SecretKey::generate(), SecretKey::generate());
    let (j, b, c) = (me(&jose, "Jose", true), me(&bea, "Bea", false), me(&carl, "Carl", false));
    let mut pj = Projects::open(&dir.join("j"));
    let mut pb = Projects::open(&dir.join("b"));
    let mut pc = Projects::open(&dir.join("c"));
    let (v, _) = pj.call("project.create", json!({"name": "Board"}), Ok(&j), 1_000).unwrap();
    let project = v["project"].as_str().unwrap().to_string();
    let invite = |pj: &mut Projects, who: &Me, role: &str| {
        let (inv, _) = pj
            .call(
                "project.invite",
                json!({"project": project, "person": who.person, "name": "x", "role": role}),
                Ok(&j),
                2_000,
            )
            .unwrap();
        inv["ticket"].as_str().unwrap().to_string()
    };
    let (tb, tc) = (invite(&mut pj, &b, "viewer"), invite(&mut pj, &c, "member"));
    // A viewer writes nothing, but joining writes its device's certificate, which every role may
    let (joined, changed) = pb.call("project.join", json!({"ticket": tb}), Ok(&b), 3_000).unwrap();
    assert_eq!(joined["role"], json!("viewer"));
    assert_eq!(changed.unwrap().ops.len(), 1);
    let (members, _) = pb.call("project.members", json!({"project": project}), Ok(&b), 3_000).unwrap();
    let row = members["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["person"] == json!(b.person))
        .unwrap()
        .clone();
    assert_eq!(row["devices"][0]["device"], json!(b.device));
    // The owner takes back Carl's invite before he joins: the ticket still opens the project on his
    // device, which believes the chain it carries, but nothing he writes counts at the owner's
    pj.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "member.remove", "person": c.person}]}),
        Ok(&j),
        3_500,
    )
    .unwrap();
    pc.call("project.join", json!({"ticket": tc}), Ok(&c), 4_000).unwrap();
    pc.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "post", "text": "after the revoke"}]}),
        Ok(&c),
        4_100,
    )
    .unwrap();
    let carls = pc.get(&project).unwrap().clone();
    pj.get_mut(&project).unwrap().ingest(carls.missing_for(&BTreeMap::new()));
    let (state, _) = pj.call("project.state", json!({"project": project}), Ok(&j), 5_000).unwrap();
    assert_eq!(state["channel"], json!([]));
    let (members, _) = pj.call("project.members", json!({"project": project}), Ok(&j), 5_000).unwrap();
    let row = members["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["person"] == json!(c.person))
        .unwrap()
        .clone();
    assert_eq!(row["role"], json!(null));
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
    // Joining writes the device's certificate at once: the members see Ana's device before she writes
    let (members, _) = pa.call("project.members", json!({"project": project}), Ok(&a), 3_000).unwrap();
    let ana_row = members["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["person"] == json!(a.person))
        .unwrap()
        .clone();
    assert_eq!(ana_row["devices"][0]["device"], json!(a.device));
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
    // A message names its sending agent when Claudio gives one, as data of its own
    pj.call(
        "project.append",
        json!({"project": project, "chat": "c1", "ops": [
            {"type": "message", "to": a.person, "text": "from the agent", "agent": "backend"},
            {"type": "message", "to": a.person, "toChat": "c9", "text": "no agent"},
        ]}),
        Ok(&j),
        4_200,
    )
    .unwrap();
    let err = pj
        .call(
            "project.append",
            json!({"project": project, "ops": [{"type": "message", "to": a.person, "text": "x", "agent": "a\nb"}]}),
            Ok(&j),
            4_300,
        )
        .unwrap_err();
    assert_eq!(err.reason, Some("bad-params"));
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
    let (seen, _) = pa.call("project.state", json!({"project": project}), Ok(&a), 5_000).unwrap();
    assert_eq!(seen["messages"][0]["agent"], json!("backend"));
    assert_eq!(seen["messages"][0]["text"], json!("from the agent"));
    assert_eq!(seen["messages"][0]["by"]["chat"], json!("c1"));
    assert_eq!(seen["messages"][1]["agent"], json!(null));
    assert_eq!(seen["messages"][1]["toChat"], json!("c9"));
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

/// The owner's other devices: an invite for the owner's own person is a ticket that adds no entry and
/// changes no role, which only a device certified by the owner's person key redeems, as a member's
/// second device redeems the member's ticket.
#[test]
fn the_owners_other_devices_join_with_an_owner_ticket_and_exchange_ops() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-own-devices-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (jose, eve) = (SecretKey::generate(), SecretKey::generate());
    let (a, b, c) = (me(&jose, "Jose", true), me(&jose, "Jose", false), me(&jose, "Jose", false));
    let e = me(&eve, "Eve", false);
    let (mut pa, mut pb, mut pc, mut pe) = (
        Projects::open(&dir.join("a")),
        Projects::open(&dir.join("b")),
        Projects::open(&dir.join("c")),
        Projects::open(&dir.join("e")),
    );
    let (v, _) =
        pa.call("project.create", json!({"name": "Board", "remote": "/tmp/x.git"}), Ok(&a), 1_000).unwrap();
    let project = v["project"].as_str().unwrap().to_string();
    pa.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "From A", "status": "todo"}}]}),
        Ok(&a),
        1_500,
    )
    .unwrap();
    let entries = pa.get(&project).unwrap().entries().len();
    // The owner's devices join as the owner: another role is refused before anything is signed
    let err = pa
        .call(
            "project.invite",
            json!({"project": project, "person": a.person, "name": "Jose", "role": "member"}),
            Ok(&a),
            2_000,
        )
        .unwrap_err();
    assert_eq!(err.reason, Some("bad-params"));
    let (inv, _) = pa
        .call(
            "project.invite",
            json!({"project": project, "person": a.person, "name": "Jose", "ttlMs": 60_000}),
            Ok(&a),
            2_000,
        )
        .unwrap();
    assert_eq!(inv["entry"], json!(null), "no entry: the owner is in already");
    assert_eq!(pa.get(&project).unwrap().entries().len(), entries, "the chain is untouched");
    let ticket = inv["ticket"].as_str().unwrap().to_string();
    // Read as joining reads it
    let (read, _) = pb.call("project.ticket", json!({"ticket": ticket}), Ok(&b), 2_500).unwrap();
    assert_eq!(read["role"], json!("owner"));
    assert_eq!(read["invitee"], json!(a.person));
    assert_eq!(read["forMe"], json!(true));
    // Another person's device is refused, and so is the owner's device once the ticket expired
    let err = pe.call("project.join", json!({"ticket": ticket}), Ok(&e), 3_000).unwrap_err();
    assert_eq!(err.reason, Some("not-invitee"));
    let err = pb.call("project.join", json!({"ticket": ticket}), Ok(&b), 62_001).unwrap_err();
    assert_eq!(err.reason, Some("ticket-expired"));
    assert!(pb.get(&project).is_none() && pe.get(&project).is_none());
    // An honest daemon whose identity is inconsistent (its person is the owner's, its certificate
    // another key's) joins nothing and writes nothing. This is a local check only: an attacker runs
    // a daemon of their own, and what keeps their device out is the issuing peer's admission,
    // `live::tests::admission_refuses_a_device_that_claims_the_owners_person_with_another_key`
    let forged = Me { person: a.person.clone(), person_name: Some("Jose".into()), ..me(&eve, "Jose", false) };
    let mut pf = Projects::open(&dir.join("f"));
    assert!(pf.call("project.join", json!({"ticket": ticket}), Ok(&forged), 3_000).is_err());
    assert!(pf.get(&project).is_none(), "nothing of the project is written");
    // The second and third devices join, as the owner
    let (joined, _) = pb.call("project.join", json!({"ticket": ticket}), Ok(&b), 3_000).unwrap();
    assert_eq!(joined["role"], json!("owner"));
    assert_eq!(joined["remote"], json!("/tmp/x.git"));
    let (joined, _) = pc.call("project.join", json!({"ticket": ticket}), Ok(&c), 3_100).unwrap();
    assert_eq!(joined["role"], json!("owner"));
    // They exchange ops with the first device and with each other
    let (out, _) = pb
        .call(
            "project.append",
            json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "From B", "status": "todo"}}]}),
            Ok(&b),
            4_000,
        )
        .unwrap();
    let from_b = out["ops"][0]["item"].as_str().unwrap().to_string();
    pc.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "post", "text": "from C"}]}),
        Ok(&c),
        4_100,
    )
    .unwrap();
    for _ in 0..2 {
        let (sa, sb, sc) = (
            pa.get(&project).unwrap().clone(),
            pb.get(&project).unwrap().clone(),
            pc.get(&project).unwrap().clone(),
        );
        let (ra, rb, rc) =
            (pa.get_mut(&project).unwrap(), pb.get_mut(&project).unwrap(), pc.get_mut(&project).unwrap());
        sync(&sb, ra);
        sync(&sc, ra);
        sync(&sa, rb);
        sync(&sc, rb);
        sync(&sa, rc);
        sync(&sb, rc);
    }
    let hash = pa.get(&project).unwrap().hash();
    assert_eq!(pb.get(&project).unwrap().hash(), hash);
    assert_eq!(pc.get(&project).unwrap().hash(), hash);
    let (state, _) = pc.call("project.state", json!({"project": project}), Ok(&c), 5_000).unwrap();
    // Two items at the end of one column: their order is the ranks', whichever device wrote first
    let items = state["items"].as_array().unwrap();
    let mut titles: Vec<&str> = items.iter().map(|i| i["fields"]["title"].as_str().unwrap()).collect();
    titles.sort_unstable();
    assert_eq!(titles, vec!["From A", "From B"]);
    let item_b = items.iter().find(|i| i["id"] == json!(from_b)).unwrap();
    assert_eq!(item_b["createdBy"]["device"], json!(b.device));
    assert_eq!(state["channel"][0]["text"], json!("from C"));
    let (counts, _) = pa.call("project.state", json!({"project": project}), Ok(&a), 5_000).unwrap();
    assert_eq!(counts["counts"]["excluded"], json!(0), "every op of the owner's devices counts");
    // One member, the owner, with three devices; no second membership entry
    let (members, _) = pa.call("project.members", json!({"project": project}), Ok(&a), 5_000).unwrap();
    let rows = members["members"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["role"], json!("owner"));
    let mut devices: Vec<&str> =
        rows[0]["devices"].as_array().unwrap().iter().map(|d| d["device"].as_str().unwrap()).collect();
    devices.sort_unstable();
    let mut want = vec![a.device.as_str(), b.device.as_str(), c.device.as_str()];
    want.sort_unstable();
    assert_eq!(devices, want);
    assert_eq!(pa.get(&project).unwrap().entries().len(), entries);
    // A device of the owner's that is not the creator does not invite: it holds no person key here
    let err = pb
        .call(
            "project.invite",
            json!({"project": project, "person": b.person, "name": "Jose"}),
            Ok(&b),
            6_000,
        )
        .unwrap_err();
    assert_eq!(err.reason, Some("not-owner"));
    let _ = std::fs::remove_dir_all(&dir);
}

/// An owner's device that joined with the owner's ticket leaves on its own, as a member's device does:
/// the membership is untouched. The owner's last device in the project, and a device that holds the
/// person key, still do not leave: the project would be left with no device that can change it.
/// L4 of the 2026-12-27 review, with the owner's ruling (seven days, like a member's ticket): the
/// owner's own ticket, shown as a QR on screen, carries only the device that issued it, never the
/// addresses of the owner's other devices; a member's ticket still names every device of the owner.
#[test]
fn the_owners_own_ticket_names_only_the_issuing_device_and_lives_seven_days() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-own-ticket-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (jose, ana) = (SecretKey::generate(), SecretKey::generate());
    let mut a = me(&jose, "Jose", true);
    let (b, c) = (me(&jose, "Jose", false), me(&jose, "Jose", false));
    let peer = |m: &Me, port: u16| TicketPeer {
        device: H::new(m.device.clone()),
        addrs: vec![format!("192.0.2.1:{port}").parse().unwrap()],
        relay: None,
    };
    a.peers = vec![peer(&a, 1), peer(&b, 2), peer(&c, 3)];
    let mut pa = Projects::open(&dir.join("a"));
    let (v, _) = pa.call("project.create", json!({"name": "Board"}), Ok(&a), 1_000).unwrap();
    let project = v["project"].as_str().unwrap().to_string();
    let (own, _) = pa
        .call(
            "project.invite",
            json!({"project": project, "person": a.person, "name": "Jose"}),
            Ok(&a),
            2_000,
        )
        .unwrap();
    let t = Ticket::open(own["ticket"].as_str().unwrap()).unwrap().ticket;
    assert_eq!(t.peers, vec![peer(&a, 1)], "only the issuing device");
    assert_eq!(t.expires_ms - t.issued_ms, 7 * 24 * 3_600_000, "seven days, the owner's ruling");
    let ana_person = pk_hex(&ana.public());
    let (member, _) = pa
        .call(
            "project.invite",
            json!({"project": project, "person": ana_person, "name": "Ana"}),
            Ok(&a),
            2_000,
        )
        .unwrap();
    let t = Ticket::open(member["ticket"].as_str().unwrap()).unwrap().ticket;
    assert_eq!(t.peers.len(), 3, "a member reaches whichever device of the owner is up");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_owners_joined_device_leaves_and_the_last_one_does_not() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-own-leave-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let jose = SecretKey::generate();
    let peer = |m: &Me| TicketPeer { device: H::new(m.device.clone()), addrs: Vec::new(), relay: None };
    let (mut a, mut b, mut c) = (me(&jose, "Jose", true), me(&jose, "Jose", false), me(&jose, "Jose", false));
    // What each device's person list says is live: C has heard that A was revoked
    a.peers = vec![peer(&a), peer(&b), peer(&c)];
    b.peers = vec![peer(&b), peer(&a), peer(&c)];
    c.peers = vec![peer(&c), peer(&b)];
    let (mut pa, mut pb, mut pc) =
        (Projects::open(&dir.join("a")), Projects::open(&dir.join("b")), Projects::open(&dir.join("c")));
    let (v, _) =
        pa.call("project.create", json!({"name": "Board", "remote": "/tmp/x.git"}), Ok(&a), 1_000).unwrap();
    let project = v["project"].as_str().unwrap().to_string();
    // The only device in the project, which also holds the person key: today's refusal
    let err = pa.leave(&a, &project).err().expect("refused");
    assert_eq!(err.reason, Some("forbidden"));
    let (inv, _) = pa
        .call(
            "project.invite",
            json!({"project": project, "person": a.person, "name": "Jose"}),
            Ok(&a),
            2_000,
        )
        .unwrap();
    let ticket = inv["ticket"].as_str().unwrap().to_string();
    pb.call("project.join", json!({"ticket": ticket}), Ok(&b), 3_000).unwrap();
    let entries = pa.get(&project).unwrap().entries().len();
    // B joined onto the wrong clone: it leaves before A's ops ever reached it, since the ticket names
    // A, the device that issued it, and B's person list says A is live
    let (left, _) = pb.leave(&b, &project).expect("an owner's joined device leaves");
    assert_eq!(left["project"], json!(project));
    assert!(pb.get(&project).is_none(), "the replica is gone from B");
    assert_eq!(pa.get(&project).unwrap().entries().len(), entries, "the membership is untouched");
    // A, which holds the person key, still does not leave, even with B back in the project
    pb.call("project.join", json!({"ticket": ticket}), Ok(&b), 4_000).unwrap();
    {
        let sb = pb.get(&project).unwrap().clone();
        sync(&sb, pa.get_mut(&project).unwrap());
    }
    let err = pa.leave(&a, &project).err().expect("refused");
    assert_eq!(err.reason, Some("forbidden"));
    assert!(err.message.contains("person key"), "{}", err.message);
    // C knows A as revoked and has no other device of the owner in the project: it is the last one
    pc.call("project.join", json!({"ticket": ticket}), Ok(&c), 5_000).unwrap();
    let err = pc.leave(&c, &project).err().expect("refused");
    assert_eq!(err.reason, Some("forbidden"));
    assert!(err.message.contains("last"), "{}", err.message);
    // Once B's ops reach C, B is a live device of the owner there: C leaves
    {
        let sb = pb.get(&project).unwrap().clone();
        sync(&sb, pc.get_mut(&project).unwrap());
    }
    pc.leave(&c, &project).expect("another live device of the owner holds the project");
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

fn fields(v: serde_json::Value) -> Map<String, Value> {
    serde_json::from_value(v).unwrap()
}

fn policy_req(create: &str, creators: &[&str], agents: bool, arrival: &str, people: &[&str]) -> AppendReq {
    let list = |l: &[&str]| (!l.is_empty()).then(|| l.iter().map(|p| p.to_string()).collect());
    AppendReq::ProjectPolicy(PolicyReq {
        create: create.into(),
        creators: list(creators),
        agents: Some(agents),
        arrival: Some(arrival.into()),
        arrival_people: list(people),
    })
}

/// An `item.create` body with a title, placed at the top.
fn new_item(title: &str, extra: &[(&str, serde_json::Value)]) -> Body {
    let mut f = vec![("title".to_string(), json!(title).to_string())];
    f.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
    Body::ItemCreate { fields: f, rank: rank::between(None, None).unwrap() }
}

/// Everything the world holds, delivered to fresh replicas in two random orders: both must show the
/// same, with the same verdicts. Returns one of them.
fn delivered_twice(w: &World, rng: &mut Rng) -> Project {
    let all = everything(w);
    let a = deliver(&w.genesis, &all, rng);
    let b = deliver(&w.genesis, &all, rng);
    assert_eq!(a.projection().to_json(), b.projection().to_json());
    assert_eq!(a.hash(), b.hash());
    assert_eq!(reasons(&a), reasons(&b));
    a
}

fn milestone<'a>(state: &'a Value, id: &str) -> &'a Value {
    state["milestones"].as_array().unwrap().iter().find(|m| m["id"] == json!(id)).unwrap()
}

#[test]
fn milestones_are_last_writer_wins_per_field_whatever_the_order() {
    let mut rng = Rng(21);
    let mut w = world(&mut rng);
    let (owner, ana) = (&w.devices[OWNER_A], &w.devices[2]);
    let (out, _) = w.replicas[OWNER_A]
        .append_local(
            owner,
            vec![
                AppendReq::MilestoneCreate { fields: fields(json!({"name": "v1", "state": "open"})) },
                AppendReq::MilestoneCreate { fields: fields(json!({"name": "v2"})) },
            ],
            None,
            10_000,
        )
        .unwrap();
    assert_eq!(out[0]["type"], json!("milestone.create"));
    let v1 = out[0]["milestone"].as_str().unwrap().to_string();
    assert_eq!(out[0]["milestone"], out[0]["op"]);
    let v2 = out[1]["milestone"].as_str().unwrap().to_string();
    let from = w.replicas[OWNER_A].clone();
    sync(&from, &mut w.replicas[2]);
    // Ana renames it later than the owner does, without either seeing the other; her agent closes it
    w.replicas[2].meta.clock = Hlc::new(20_000, 0);
    let set = |m: &str, f: &str, v: Value| AppendReq::MilestoneSet {
        milestone: m.into(),
        field: f.into(),
        value: v,
    };
    w.replicas[2].append_local(ana, vec![set(&v1, "name", json!("v1.1"))], None, 20_000).unwrap();
    w.replicas[2]
        .append_local(ana, vec![set(&v1, "state", json!("closed"))], Some("chat-1".into()), 20_001)
        .unwrap();
    w.replicas[OWNER_A].append_local(owner, vec![set(&v1, "name", json!("Owner's"))], None, 12_000).unwrap();
    w.replicas[OWNER_A]
        .append_local(owner, vec![set(&v1, "description", json!("The first cut"))], None, 12_001)
        .unwrap();

    let p = delivered_twice(&w, &mut rng);
    let state = p.projection().to_json();
    let m1 = milestone(&state, &v1);
    assert_eq!(m1["fields"], json!({"name": "v1.1", "state": "closed", "description": "The first cut"}));
    assert_eq!(m1["createdBy"]["person"], json!(owner.person));
    assert_eq!(m1["createdMs"], json!(10_000));
    assert_eq!(m1["updatedMs"], json!(20_001));
    // Ordered by their creation
    let ids: Vec<&str> =
        state["milestones"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(ids, [v1.as_str(), v2.as_str()]);
    // The replicas themselves agree once they meet
    let (a, o) = (w.replicas[2].clone(), w.replicas[OWNER_A].clone());
    sync(&a, &mut w.replicas[OWNER_A]);
    sync(&o, &mut w.replicas[2]);
    assert_eq!(w.replicas[2].hash(), p.hash());
    assert_eq!(w.replicas[OWNER_A].hash(), p.hash());
    // The log shows them
    let log = p.log_json(&LogParams { project: p.id().into(), ..Default::default() }).unwrap();
    let kinds: Vec<&str> =
        log["ops"].as_array().unwrap().iter().map(|o| o["type"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"milestone.create") && kinds.contains(&"milestone.set"), "{kinds:?}");
    let create = log["ops"].as_array().unwrap().iter().find(|o| o["op"] == json!(v1)).unwrap();
    assert_eq!(create["milestone"], json!(v1));
    assert_eq!(create["fields"]["name"], json!("v1"));
}

#[test]
fn an_intake_is_the_last_its_person_set_and_never_an_agents() {
    let mut rng = Rng(23);
    let mut w = world(&mut rng);
    let (owner, ana, ana2) = (&w.devices[OWNER_A], &w.devices[2], &w.devices[3]);
    let intake = |mode: &str, agent: Option<&str>| AppendReq::Intake {
        mode: mode.into(),
        agent: agent.map(str::to_string),
        device: None,
    };
    let (out, _) = w.replicas[2].append_local(ana, vec![intake("manual", None)], None, 10_000).unwrap();
    assert_eq!(out[0], json!({"type": "intake", "op": out[0]["op"]}));
    // Her second device, later: it wins, and names itself as where the agent runs
    w.replicas[3].meta.clock = Hlc::new(11_000, 0);
    w.replicas[3].append_local(ana2, vec![intake("agent", Some("backend"))], None, 11_000).unwrap();
    w.replicas[OWNER_A].append_local(owner, vec![intake("flow", None)], None, 10_500).unwrap();
    // An agent of Ana's sets it later still, past the local check: kept, and left out
    let by_chat = raw(
        &mut w.replicas[2],
        ana,
        Some("chat-1"),
        Body::Intake { mode: "manual".into(), agent: None, device: None },
        12_000,
    );

    let p = delivered_twice(&w, &mut rng);
    assert_eq!(p.verdict_of(&by_chat), Verdict::Excluded("intake-by-a-chat"));
    let state = p.projection().to_json();
    let mine = &state["intake"][&ana.person];
    assert_eq!(mine["mode"], json!("agent"));
    assert_eq!(mine["agent"], json!("backend"));
    assert_eq!(mine["device"], json!(ana2.device));
    assert_eq!(mine["atMs"], json!(11_000));
    assert_eq!(state["intake"][&owner.person]["mode"], json!("flow"));
    assert_eq!(state["intake"][&owner.person]["agent"], Value::Null);
    assert_eq!(state["intake"].as_object().unwrap().len(), 2);
}

#[test]
fn the_owners_policy_excludes_item_creates_on_every_replica() {
    let mut rng = Rng(25);
    let mut w = world(&mut rng);
    let (owner, ana) = (&w.devices[OWNER_A], &w.devices[2]);
    // Ana writes and the owner sees it; then she creates on a replica that has not heard of the
    // policy: written before it, so judged at the entry it names
    raw(&mut w.replicas[2], ana, None, Body::Post { text: "hello".into() }, 8_000);
    let from = w.replicas[2].clone();
    sync(&from, &mut w.replicas[OWNER_A]);
    let before = raw(&mut w.replicas[2], ana, None, new_item("before the policy", &[]), 9_000);
    let (out, _) = w.replicas[OWNER_A]
        .append_local(owner, vec![policy_req("owner", &[], true, "nobody", &[])], None, 10_000)
        .unwrap();
    assert_eq!(out[0]["type"], json!("project.policy"));
    assert!(out[0]["entry"].is_string());
    let from = w.replicas[OWNER_A].clone();
    sync(&from, &mut w.replicas[2]);
    // Refused before signing, and excluded wherever it arrives when signed anyway
    let e = w.replicas[2]
        .append_local(
            ana,
            vec![AppendReq::ItemCreate { fields: fields(json!({"title": "x"})) }],
            None,
            11_000,
        )
        .unwrap_err();
    assert_eq!(e.reason, Some("forbidden"));
    assert!(e.message.contains("only the owner creates items"), "{}", e.message);
    let closed = raw(&mut w.replicas[2], ana, None, new_item("closed", &[]), 11_001);
    // Her other writes still count
    let post = raw(&mut w.replicas[2], ana, None, Body::Post { text: "still writing".into() }, 11_002);
    let owners =
        raw(&mut w.replicas[OWNER_A], owner, Some("chat-o"), new_item("by the owner's agent", &[]), 11_003);

    // Then: the owner and Ana create, agents do not
    w.replicas[OWNER_A]
        .append_local(owner, vec![policy_req("people", &[&ana.person], false, "nobody", &[])], None, 12_000)
        .unwrap();
    let from = w.replicas[OWNER_A].clone();
    sync(&from, &mut w.replicas[2]);
    sync(&from, &mut w.replicas[CARL]);
    let e = w.replicas[2]
        .append_local(
            ana,
            vec![AppendReq::ItemCreate { fields: fields(json!({"title": "x"})) }],
            Some("chat-1".into()),
            13_000,
        )
        .unwrap_err();
    assert_eq!(e.reason, Some("forbidden"));
    assert!(e.message.contains("no agent"), "{}", e.message);
    let named = raw(&mut w.replicas[2], ana, None, new_item("Ana is named", &[]), 13_001);
    let her_agent = raw(&mut w.replicas[2], ana, Some("chat-1"), new_item("her agent", &[]), 13_002);
    let carl = &w.devices[CARL];
    let e = w.replicas[CARL]
        .append_local(
            carl,
            vec![AppendReq::ItemCreate { fields: fields(json!({"title": "x"})) }],
            None,
            13_003,
        )
        .unwrap_err();
    assert_eq!(e.reason, Some("forbidden"));
    let carls = raw(&mut w.replicas[CARL], carl, None, new_item("Carl is not", &[]), 13_004);
    let owner_agent =
        raw(&mut w.replicas[OWNER_A], owner, Some("chat-o"), new_item("no agents", &[]), 13_005);
    let owner_self = raw(&mut w.replicas[OWNER_A], owner, None, new_item("the owner", &[]), 13_006);
    // A tracker import is its person's create: past `agents: false`, but not past who creates
    w.replicas[2]
        .append_local(
            ana,
            vec![AppendReq::ItemCreate { fields: fields(json!({"title": "x"})) }],
            Some("tracker:github".into()),
            13_007,
        )
        .unwrap();
    let her_import =
        raw(&mut w.replicas[2], ana, Some("tracker:github"), new_item("Ana's import", &[]), 13_008);
    let carls_import =
        raw(&mut w.replicas[CARL], carl, Some("tracker:github"), new_item("Carl's import", &[]), 13_009);

    for p in [delivered_twice(&w, &mut rng), delivered_twice(&w, &mut rng)] {
        assert_eq!(p.verdict_of(&before), Verdict::Effective);
        assert_eq!(p.verdict_of(&closed), Verdict::Excluded("intake-closed"));
        assert_eq!(p.verdict_of(&post), Verdict::Effective);
        assert_eq!(p.verdict_of(&owners), Verdict::Effective);
        assert_eq!(p.verdict_of(&named), Verdict::Effective);
        assert_eq!(p.verdict_of(&her_agent), Verdict::Excluded("intake-agents"));
        assert_eq!(p.verdict_of(&carls), Verdict::Excluded("intake-closed"));
        assert_eq!(p.verdict_of(&owner_agent), Verdict::Excluded("intake-agents"));
        assert_eq!(p.verdict_of(&owner_self), Verdict::Effective);
        assert_eq!(p.verdict_of(&her_import), Verdict::Effective);
        assert_eq!(p.verdict_of(&carls_import), Verdict::Excluded("intake-closed"));
        let state = p.state_json(None);
        let titles: BTreeSet<&str> = state["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["fields"]["title"].as_str().unwrap())
            .collect();
        assert_eq!(
            titles,
            BTreeSet::from([
                "before the policy",
                "by the owner's agent",
                "Ana is named",
                "the owner",
                "x",
                "Ana's import"
            ])
        );
        assert_eq!(
            state["policy"],
            json!({"create": "people", "creators": [ana.person], "agents": false, "arrival": "nobody", "arrivalPeople": []})
        );
    }
}

#[test]
fn arrival_assigns_new_items_alike_on_every_replica() {
    let mut rng = Rng(27);
    let mut w = world(&mut rng);
    let (owner, ana) = (&w.devices[OWNER_A], &w.devices[2]);
    let (bea_p, carl_p) = (w.devices[BEA].person.clone(), w.devices[CARL].person.clone());
    w.replicas[OWNER_A]
        .append_local(owner, vec![policy_req("members", &[], true, "creator", &[])], None, 10_000)
        .unwrap();
    let from = w.replicas[OWNER_A].clone();
    sync(&from, &mut w.replicas[2]);
    let plain = raw(&mut w.replicas[2], ana, None, new_item("plain", &[]), 11_000);
    let empty = raw(&mut w.replicas[2], ana, None, new_item("empty", &[("assignees", json!([]))]), 11_001);
    let named =
        raw(&mut w.replicas[2], ana, None, new_item("named", &[("assignees", json!([bea_p]))]), 11_002);

    // Then to Carl, Ana and Bea (a viewer is a member too), once the owner has seen Ana's creates;
    // Carl is removed after it
    let from = w.replicas[2].clone();
    sync(&from, &mut w.replicas[OWNER_A]);
    w.replicas[OWNER_A]
        .append_local(
            owner,
            vec![policy_req("members", &[], true, "people", &[&carl_p, &ana.person, &bea_p])],
            None,
            12_000,
        )
        .unwrap();
    let from = w.replicas[OWNER_A].clone();
    sync(&from, &mut w.replicas[2]);
    // Ana creates before she hears of Carl's removal: Carl is a member at the entry she names
    let ana_before = raw(&mut w.replicas[2], ana, None, new_item("before the removal", &[]), 12_500);
    w.replicas[OWNER_A]
        .append_local(owner, vec![AppendReq::MemberRemove { person: carl_p.clone() }], None, 13_000)
        .unwrap();
    let after = raw(&mut w.replicas[OWNER_A], owner, None, new_item("after the removal", &[]), 13_001);

    for p in [delivered_twice(&w, &mut rng), delivered_twice(&w, &mut rng)] {
        let pr = p.projection();
        assert_eq!(pr.field(&plain.id(), "assignees"), Some(json!([ana.person])));
        assert_eq!(pr.field(&empty.id(), "assignees"), Some(json!([ana.person])));
        assert_eq!(pr.field(&named.id(), "assignees"), Some(json!([bea_p])));
        assert_eq!(pr.field(&ana_before.id(), "assignees"), Some(json!([carl_p, ana.person, bea_p])));
        assert_eq!(pr.field(&after.id(), "assignees"), Some(json!([ana.person, bea_p])));
        // Written as the create itself: its clock and its author, in the item's history
        let hist = pr.history(&plain.id());
        let a = hist.iter().find(|h| h["field"] == json!("assignees")).unwrap();
        assert_eq!(a["op"], json!(plain.id()));
        assert_eq!(a["by"]["person"], json!(ana.person));
    }
    // Under the default policy nothing is assigned
    let mut rng = Rng(28);
    let mut w = world(&mut rng);
    let ana = &w.devices[2];
    let plain = raw(&mut w.replicas[2], ana, None, new_item("plain", &[]), 11_000);
    assert_eq!(w.replicas[2].projection().field(&plain.id(), "assignees"), None);
}

#[test]
fn policy_intake_and_milestone_writes_are_checked_before_anything_is_signed() {
    let mut rng = Rng(29);
    let mut w = world(&mut rng);
    let (owner, ana) = (&w.devices[OWNER_A], &w.devices[2]);
    let mut pa = w.replicas[2].clone();
    let mut pb = w.replicas[BEA].clone();
    let p = &mut w.replicas[OWNER_A];
    let stranger = pk_hex(&SecretKey::generate().public());
    let reason = |r: Result<(Vec<Value>, Ingest), RpcError>| r.unwrap_err().reason;

    // The policy: the owner's person key only, never an agent, people who are members now
    let ok = || policy_req("owner", &[], true, "creator", &[]);
    assert_eq!(reason(pa.append_local(ana, vec![ok()], None, 10_000)), Some("not-owner"));
    assert_eq!(reason(p.append_local(owner, vec![ok()], Some("c".into()), 10_000)), Some("forbidden"));
    let no_key = Me { person_sk: None, holds_person_key: false, ..me(&SecretKey::generate(), "x", false) };
    let no_key = Me { person: owner.person.clone(), ..no_key };
    assert_eq!(reason(p.append_local(&no_key, vec![ok()], None, 10_000)), Some("not-owner"));
    for (req, why) in [
        (policy_req("members", &[&ana.person], true, "nobody", &[]), "bad-params"),
        (policy_req("people", &[], true, "nobody", &[]), "bad-params"),
        (policy_req("people", &[&stranger], true, "nobody", &[]), "not-a-member"),
        (policy_req("members", &[], true, "creator", &[&ana.person]), "bad-params"),
        (policy_req("members", &[], true, "people", &[&stranger]), "not-a-member"),
        (policy_req("members", &[], true, "people", &[&ana.person, &ana.person]), "bad-params"),
        (policy_req("anyone", &[], true, "nobody", &[]), "bad-params"),
        (policy_req("members", &[], true, "everyone", &[]), "bad-params"),
    ] {
        assert_eq!(reason(p.append_local(owner, vec![req.clone()], None, 10_000)), Some(why), "{req:?}");
    }
    let n = p.chain().len();
    // A batch with a bad request writes no entry either
    let e = p.append_local(owner, vec![ok(), AppendReq::Post { text: String::new() }], None, 10_000);
    assert_eq!(reason(e), Some("bad-params"));
    assert_eq!(p.chain().len(), n);

    // The intake: the person's own, with an agent exactly when the mode is agent
    let intake = |mode: &str, agent: Option<&str>| AppendReq::Intake {
        mode: mode.into(),
        agent: agent.map(str::to_string),
        device: None,
    };
    assert_eq!(
        reason(pa.append_local(ana, vec![intake("manual", None)], Some("c".into()), 10_000)),
        Some("forbidden")
    );
    assert_eq!(reason(pa.append_local(ana, vec![intake("agent", None)], None, 10_000)), Some("bad-params"));
    assert_eq!(
        reason(pa.append_local(ana, vec![intake("flow", Some("x"))], None, 10_000)),
        Some("bad-params")
    );
    let bad_device = AppendReq::Intake { mode: "flow".into(), agent: None, device: Some("zz".into()) };
    assert_eq!(reason(pa.append_local(ana, vec![bad_device], None, 10_000)), Some("bad-params"));
    let bea = &w.devices[BEA];
    assert_eq!(reason(pb.append_local(bea, vec![intake("manual", None)], None, 10_000)), Some("forbidden"));

    // Milestones: one that exists, values that fit
    let set = AppendReq::MilestoneSet { milestone: "ab".repeat(32), field: "name".into(), value: json!("x") };
    assert_eq!(reason(p.append_local(owner, vec![set], None, 10_000)), Some("no-such-milestone"));
    let bad = AppendReq::MilestoneCreate { fields: fields(json!({"name": ""})) };
    assert_eq!(reason(p.append_local(owner, vec![bad], None, 10_000)), Some("bad-params"));
    let bad = AppendReq::MilestoneCreate { fields: fields(json!({"state": "done"})) };
    assert_eq!(reason(p.append_local(owner, vec![bad], None, 10_000)), Some("bad-params"));
    let (out, _) = p
        .append_local(
            owner,
            vec![AppendReq::MilestoneCreate { fields: fields(json!({"name": "v1"})) }],
            None,
            10_000,
        )
        .unwrap();
    let m = out[0]["milestone"].as_str().unwrap().to_string();
    let set =
        AppendReq::MilestoneSet { milestone: m.clone(), field: "state".into(), value: json!("shipped") };
    assert_eq!(reason(p.append_local(owner, vec![set], None, 10_001)), Some("bad-params"));
    // Relations and an item's milestone are ids
    let bad = AppendReq::ItemCreate { fields: fields(json!({"blocks": ["x"]})) };
    assert_eq!(reason(p.append_local(owner, vec![bad], None, 10_002)), Some("bad-params"));
    let (out, _) = p
        .append_local(
            owner,
            vec![AppendReq::ItemCreate {
                fields: fields(json!({"title": "a", "blocks": [m], "milestone": m})),
            }],
            None,
            10_003,
        )
        .unwrap();
    let item = out[0]["item"].as_str().unwrap();
    assert_eq!(p.projection().field(item, "milestone"), Some(json!(m)));

    // The default policy shows in the state until the owner sets one
    assert_eq!(
        p.state_json(Some(&owner.person))["policy"],
        json!({"create": "members", "creators": [], "agents": true, "arrival": "nobody", "arrivalPeople": []})
    );
    p.append_local(owner, vec![ok()], None, 10_004).unwrap();
    assert_eq!(p.state_json(None)["policy"]["create"], json!("owner"));
    assert_eq!(p.state_json(None)["policy"]["arrival"], json!("creator"));
    // The owner's own items still go in; a batch with a refused create signs nothing
    sync(&p.clone(), &mut pa);
    let n = pa.len();
    let e = pa.append_local(
        ana,
        vec![
            AppendReq::Post { text: "ok".into() },
            AppendReq::ItemCreate { fields: fields(json!({"title": "x"})) },
        ],
        None,
        10_005,
    );
    assert_eq!(reason(e), Some("forbidden"));
    assert_eq!(pa.len(), n);
    let (out, _) = p
        .append_local(
            owner,
            vec![AppendReq::ItemCreate { fields: fields(json!({"title": "mine"})) }],
            None,
            10_006,
        )
        .unwrap();
    let mine = out[0]["item"].as_str().unwrap();
    assert_eq!(p.projection().field(mine, "assignees"), Some(json!([owner.person])));
    // The entry is in the members' list of entries, and changes no one's membership
    let members = p.members_json();
    let last = members["entries"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["type"], json!("project.policy"));
    assert_eq!(members["members"].as_array().unwrap().len(), 4);
}

fn entry_req(f: serde_json::Value) -> AppendReq {
    AppendReq::EntryCreate { fields: fields(f) }
}

fn approval_req(approvers: &str, people: &[&str], required: Option<u64>) -> AppendReq {
    AppendReq::ProjectApproval(ApprovalReq {
        approvers: approvers.into(),
        people: (!people.is_empty()).then(|| people.iter().map(|p| p.to_string()).collect()),
        required,
    })
}

fn memory<'a>(state: &'a Value, id: &str) -> &'a Value {
    state["memory"].as_array().unwrap().iter().find(|e| e["id"] == json!(id)).unwrap()
}

fn approvers_of(entry: &Value) -> Vec<String> {
    entry["approvals"].as_array().unwrap().iter().map(|a| a["person"].as_str().unwrap().to_string()).collect()
}

#[test]
fn decisions_are_approved_and_superseded_alike_on_every_replica() {
    let mut rng = Rng(31);
    let mut w = world(&mut rng);
    let (owner, ana, carl) = (&w.devices[OWNER_A], &w.devices[2], &w.devices[CARL]);
    // Under the default rule a member's own decision is binding when written
    let (out, _) = w.replicas[2]
        .append_local(
            ana,
            vec![entry_req(json!({
                "kind": "decision",
                "title": "Keep the board in rows",
                "context": "Every reader of items reads rows",
                "decided": "The rows are a copy of the projection",
                "rejected": [{"option": "Serve the board from project.state", "why": "a second code path"}],
            }))],
            None,
            10_000,
        )
        .unwrap();
    assert_eq!(out[0]["type"], json!("entry.create"));
    let d1 = out[0]["entry"].as_str().unwrap().to_string();
    assert_eq!(out[0]["entry"], out[0]["op"]);
    // An agent's entry and approval, past the local checks: kept, and left out
    let agents = raw(
        &mut w.replicas[2],
        ana,
        Some("chat-1"),
        Body::EntryCreate {
            fields: vec![("kind".into(), "\"note\"".into()), ("text".into(), "\"x\"".into())],
        },
        10_001,
    );
    // The owner sees it, then restricts approval to Ana and himself, two approvals needed
    let from = w.replicas[2].clone();
    sync(&from, &mut w.replicas[OWNER_A]);
    w.replicas[OWNER_A]
        .append_local(owner, vec![approval_req("people", &[&ana.person], Some(2))], None, 11_000)
        .unwrap();
    let from = w.replicas[OWNER_A].clone();
    sync(&from, &mut w.replicas[CARL]);
    sync(&from, &mut w.replicas[2]);
    let from = w.replicas[2].clone();
    sync(&from, &mut w.replicas[CARL]);
    sync(&from, &mut w.replicas[OWNER_A]);
    // Carl proposes the reversal and writes a note; he approves nothing
    let (out, _) = w.replicas[CARL]
        .append_local(
            carl,
            vec![
                entry_req(
                    json!({"kind": "decision", "title": "Serve the board from the log", "supersedes": d1}),
                ),
                entry_req(json!({"kind": "note", "text": "Asked on the channel"})),
            ],
            None,
            12_000,
        )
        .unwrap();
    let d2 = out[0]["entry"].as_str().unwrap().to_string();
    let note = out[1]["entry"].as_str().unwrap().to_string();
    let e = w.replicas[CARL].append_local(
        carl,
        vec![AppendReq::EntryApprove { entry: d2.clone() }],
        None,
        12_001,
    );
    assert_eq!(e.unwrap_err().reason, Some("forbidden"));
    let carls =
        raw(&mut w.replicas[CARL], carl, None, Body::EntryApprove { entry: H::new(d2.clone()) }, 12_002);
    let from = w.replicas[CARL].clone();
    sync(&from, &mut w.replicas[OWNER_A]);
    sync(&from, &mut w.replicas[2]);
    {
        let state = w.replicas[OWNER_A].projection().to_json();
        assert_eq!(memory(&state, &d2)["status"], json!("proposed"));
        assert_eq!(memory(&state, &d2)["required"], json!(2));
        assert_eq!(memory(&state, &d1)["status"], json!("approved"));
    }
    // The owner and Ana approve it at once, each on their own replica; Ana's agent tries too
    w.replicas[OWNER_A]
        .append_local(owner, vec![AppendReq::EntryApprove { entry: d2.clone() }], None, 13_000)
        .unwrap();
    {
        let state = w.replicas[OWNER_A].projection().to_json();
        assert_eq!(memory(&state, &d2)["status"], json!("proposed"), "one of two");
    }
    w.replicas[2].meta.clock = Hlc::new(13_000, 0);
    let (out, _) = w.replicas[2]
        .append_local(ana, vec![AppendReq::EntryApprove { entry: d2.clone() }], None, 13_000)
        .unwrap();
    assert_eq!(out[0]["entry"], json!(d2));
    let her_agent = raw(
        &mut w.replicas[2],
        ana,
        Some("chat-1"),
        Body::EntryApprove { entry: H::new(d2.clone()) },
        13_001,
    );

    for p in [delivered_twice(&w, &mut rng), delivered_twice(&w, &mut rng)] {
        assert_eq!(p.verdict_of(&agents), Verdict::Excluded("memory-by-a-chat"));
        assert_eq!(p.verdict_of(&carls), Verdict::Excluded("not-an-approver"));
        assert_eq!(p.verdict_of(&her_agent), Verdict::Excluded("approval-by-a-chat"));
        let state = p.state_json(None);
        let first = memory(&state, &d1);
        assert_eq!(first["status"], json!("superseded"));
        assert_eq!(first["supersededBy"], json!([d2]));
        assert_eq!(approvers_of(first), std::slice::from_ref(&ana.person));
        assert_eq!(first["required"], json!(1));
        assert_eq!(first["fields"]["rejected"][0]["option"], json!("Serve the board from project.state"));
        let second = memory(&state, &d2);
        assert_eq!(second["status"], json!("approved"));
        assert_eq!(second["createdBy"]["person"], json!(carl.person));
        let mut who = approvers_of(second);
        who.sort();
        let mut expected = vec![owner.person.clone(), ana.person.clone()];
        expected.sort();
        assert_eq!(who, expected);
        let n = memory(&state, &note);
        assert_eq!(n["status"], json!("approved"));
        assert_eq!(n["required"], json!(0));
        assert_eq!(n["approvals"], json!([]));
        assert_eq!(state["memory"].as_array().unwrap().len(), 3, "the agent's entry is not there");
        assert_eq!(state["approval"], json!({"approvers": "people", "people": [ana.person], "required": 2}));
    }
    // The replicas themselves agree once they meet
    let all: Vec<Project> = w.replicas.clone();
    for i in [OWNER_A, 2, CARL] {
        for other in &all {
            sync(other, &mut w.replicas[i]);
        }
    }
    assert_eq!(w.replicas[OWNER_A].hash(), w.replicas[2].hash());
    assert_eq!(w.replicas[CARL].hash(), w.replicas[2].hash());
    let state = w.replicas[CARL].projection().to_json();
    assert_eq!(memory(&state, &d2)["status"], json!("approved"));
}

#[test]
fn memory_writes_are_checked_before_anything_is_signed() {
    let mut rng = Rng(33);
    let mut w = world(&mut rng);
    let (owner, ana) = (&w.devices[OWNER_A], &w.devices[2]);
    let mut pa = w.replicas[2].clone();
    let mut pb = w.replicas[BEA].clone();
    let p = &mut w.replicas[OWNER_A];
    let stranger = pk_hex(&SecretKey::generate().public());
    let reason = |r: Result<(Vec<Value>, Ingest), RpcError>| r.unwrap_err().reason;

    // The approval rule: the owner's person key, never an agent, people who are members now, 1 to 16
    let ok = || approval_req("owner", &[], Some(1));
    assert_eq!(reason(pa.append_local(ana, vec![ok()], None, 10_000)), Some("not-owner"));
    assert_eq!(reason(p.append_local(owner, vec![ok()], Some("c".into()), 10_000)), Some("forbidden"));
    for (req, why) in [
        (approval_req("members", &[&ana.person], None), "bad-params"),
        (approval_req("people", &[], None), "bad-params"),
        (approval_req("people", &[&stranger], None), "not-a-member"),
        (approval_req("people", &[&ana.person, &ana.person], None), "bad-params"),
        (approval_req("members", &[], Some(0)), "bad-params"),
        (approval_req("members", &[], Some(17)), "bad-params"),
        (approval_req("members", &[], Some(300)), "bad-params"),
        (approval_req("anyone", &[], None), "bad-params"),
    ] {
        assert_eq!(reason(p.append_local(owner, vec![req.clone()], None, 10_000)), Some(why), "{req:?}");
    }
    assert_eq!(
        p.state_json(None)["approval"],
        json!({"approvers": "members", "people": [], "required": 1}),
        "the default until the owner sets one"
    );

    // Entries: a kind, values that fit, items and decisions that exist; never an agent nor a viewer
    for (f, why) in [
        (json!({"text": "no kind"}), "bad-params"),
        (json!({"kind": "closed", "text": "x"}), "bad-params"),
        (json!({"kind": "note", "title": ""}), "bad-params"),
        (json!({"kind": "note", "item": "ab".repeat(32)}), "no-such-item"),
        (json!({"kind": "note", "items": ["ab".repeat(32)]}), "no-such-item"),
        (json!({"kind": "decision", "supersedes": "ab".repeat(32)}), "no-such-entry"),
    ] {
        assert_eq!(reason(p.append_local(owner, vec![entry_req(f.clone())], None, 10_000)), Some(why), "{f}");
    }
    let note = entry_req(json!({"kind": "note", "text": "x"}));
    assert_eq!(
        reason(p.append_local(owner, vec![note.clone()], Some("c".into()), 10_000)),
        Some("forbidden")
    );
    let bea = &w.devices[BEA];
    assert_eq!(reason(pb.append_local(bea, vec![note.clone()], None, 10_000)), Some("forbidden"));
    let (out, _) = p.append_local(owner, vec![note], None, 10_001).unwrap();
    let n = out[0]["entry"].as_str().unwrap().to_string();
    // Only a decision supersedes, and only a decision
    let over_note = entry_req(json!({"kind": "decision", "supersedes": n}));
    assert_eq!(reason(p.append_local(owner, vec![over_note], None, 10_002)), Some("bad-params"));
    let (out, _) = p
        .append_local(owner, vec![entry_req(json!({"kind": "decision", "title": "a"}))], None, 10_003)
        .unwrap();
    let d = out[0]["entry"].as_str().unwrap().to_string();
    let by_note = entry_req(json!({"kind": "note", "supersedes": d}));
    assert_eq!(reason(p.append_local(owner, vec![by_note], None, 10_004)), Some("bad-params"));
    // Approvals: of an entry that exists, never of a note, never by an agent, only by an approver
    let approve = |e: &str| AppendReq::EntryApprove { entry: e.to_string() };
    assert_eq!(
        reason(p.append_local(owner, vec![approve(&"ab".repeat(32))], None, 10_005)),
        Some("no-such-entry")
    );
    assert_eq!(reason(p.append_local(owner, vec![approve(&n)], None, 10_005)), Some("bad-params"));
    assert_eq!(reason(p.append_local(owner, vec![approve(&d)], Some("c".into()), 10_005)), Some("forbidden"));
    p.append_local(owner, vec![ok()], None, 10_006).unwrap();
    sync(&p.clone(), &mut pa);
    assert_eq!(reason(pa.append_local(ana, vec![approve(&d)], None, 10_007)), Some("forbidden"));
    let n_ops = pa.len();
    // A batch with a refused request signs nothing
    let e = pa.append_local(ana, vec![AppendReq::Post { text: "ok".into() }, approve(&d)], None, 10_008);
    assert_eq!(reason(e), Some("forbidden"));
    assert_eq!(pa.len(), n_ops);
    // The rule is in the members' entries, and changes no one's membership
    let members = p.members_json();
    let last = members["entries"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["type"], json!("project.approval"));
    assert_eq!(last["approvers"], json!("owner"));
    assert_eq!(members["members"].as_array().unwrap().len(), 4);
}

/// Security review of phase 3, finding 1: an op is judged by the rules at the membership entry it
/// names, and its writer chooses that entry. A rule records the heads the owner had seen, so naming
/// an entry from before it brings the older rule back only for what was written before it.
#[test]
fn naming_an_entry_before_the_owners_rules_does_not_bring_the_old_rules_back() {
    let mut rng = Rng(41);
    let mut w = world(&mut rng);
    let (owner, ana, carl) = (&w.devices[OWNER_A], &w.devices[2], &w.devices[CARL]);
    // Carl writes, and the owner sees it; then one more create the owner has not seen yet
    let seen = raw(&mut w.replicas[CARL], carl, None, Body::Post { text: "seen".into() }, 5_000);
    let from = w.replicas[CARL].clone();
    sync(&from, &mut w.replicas[OWNER_A]);
    let in_flight = raw(&mut w.replicas[CARL], carl, None, new_item("in flight", &[]), 9_500);
    // The owner: only the owner creates items, and only the owner approves the project's memory
    w.replicas[OWNER_A]
        .append_local(
            owner,
            vec![policy_req("owner", &[], true, "nobody", &[]), approval_req("owner", &[], Some(1))],
            None,
            10_000,
        )
        .unwrap();
    // Ana hears it and writes a decision, which waits for the owner
    let from = w.replicas[OWNER_A].clone();
    sync(&from, &mut w.replicas[2]);
    let (out, _) = w.replicas[2]
        .append_local(ana, vec![entry_req(json!({"kind": "decision", "title": "Ana's"}))], None, 20_000)
        .unwrap();
    let ana_decision = out[0]["entry"].as_str().unwrap().to_string();
    let ana_ops: Vec<Op> = w.replicas[2].missing_for(&BTreeMap::new());
    assert!(w.replicas[CARL].ingest(ana_ops).refused.is_empty());
    // Carl's daemon never takes the owner's new entries, so his ops keep naming the entry before the
    // rules, and he signs what the rules refuse him
    assert_ne!(w.replicas[CARL].chain.head(), w.replicas[OWNER_A].chain.head());
    let late = raw(&mut w.replicas[CARL], carl, None, new_item("late", &[]), 20_001);
    let approve = raw(
        &mut w.replicas[CARL],
        carl,
        None,
        Body::EntryApprove { entry: H::new(ana_decision.clone()) },
        20_002,
    );
    let carls = raw(
        &mut w.replicas[CARL],
        carl,
        None,
        Body::EntryCreate {
            fields: vec![("kind".into(), "\"decision\"".into()), ("title".into(), "\"Carl's\"".into())],
        },
        20_003,
    );
    // And from a device the owner never saw, its clock set back before the rules
    let phone = me(&w.carl, "Carl's phone", false);
    w.replicas[CARL].meta.clock = Hlc::new(9_000, 0);
    let from_phone = raw(&mut w.replicas[CARL], &phone, None, new_item("from the phone", &[]), 9_000);
    assert!(from_phone.at < Hlc::new(10_000, 0));

    for p in [delivered_twice(&w, &mut rng), delivered_twice(&w, &mut rng)] {
        assert_eq!(p.verdict_of(&seen), Verdict::Effective);
        assert_eq!(p.verdict_of(&in_flight), Verdict::Effective, "written before the rules");
        assert_eq!(p.verdict_of(&late), Verdict::Excluded("intake-closed"));
        assert_eq!(p.verdict_of(&from_phone), Verdict::Excluded("intake-closed"));
        assert_eq!(p.verdict_of(&approve), Verdict::Excluded("not-an-approver"));
        let state = p.state_json(None);
        let theirs = memory(&state, &ana_decision);
        assert_eq!(theirs["status"], json!("proposed"));
        assert_eq!(theirs["approvals"], json!([]));
        let his = memory(&state, &carls.id());
        assert_eq!(his["status"], json!("proposed"), "his own decision does not approve itself");
        assert_eq!(his["required"], json!(1));
        assert_eq!(his["approvals"], json!([]));
        let titles: BTreeSet<&str> = state["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["fields"]["title"].as_str().unwrap())
            .collect();
        assert_eq!(titles, BTreeSet::from(["in flight"]));
    }
    // The rules carry the heads they are judged by
    let members = w.replicas[OWNER_A].members_json();
    let policy = members["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["type"] == json!("project.policy"))
        .unwrap()
        .clone();
    let heads = policy["heads"].as_array().unwrap();
    assert!(heads.iter().any(|h| h["device"] == json!(carl.device) && h["seq"] == json!(2)), "{heads:?}");
}

/// Every replica hears everything the others hold
fn meet_all(replicas: &mut [Project]) {
    for _ in 0..2 {
        let all: Vec<Project> = replicas.to_vec();
        for to in replicas.iter_mut() {
            for other in &all {
                sync(other, to);
            }
        }
    }
}

#[test]
fn a_withdrawal_counts_only_before_the_approvals_that_bind_and_every_order_agrees() {
    let mut rng = Rng(41);
    let mut w = world(&mut rng);
    let (owner, ana, bea, carl) = (&w.devices[OWNER_A], &w.devices[2], &w.devices[BEA], &w.devices[CARL]);
    // Two approvals needed, so what Ana writes stays a proposal until the owner approves it
    w.replicas[OWNER_A]
        .append_local(owner, vec![approval_req("members", &[], Some(2))], None, 11_000)
        .unwrap();
    meet_all(&mut w.replicas);
    let (out, _) = w.replicas[2]
        .append_local(
            ana,
            vec![
                entry_req(json!({"kind": "decision", "title": "approved first"})),
                entry_req(json!({"kind": "decision", "title": "withdrawn first"})),
                entry_req(json!({"kind": "decision", "title": "left proposed"})),
                entry_req(json!({"kind": "note", "text": "a note"})),
            ],
            None,
            12_000,
        )
        .unwrap();
    let ids: Vec<String> = out.iter().map(|o| o["entry"].as_str().unwrap().to_string()).collect();
    let (d1, d2, d3, note) = (&ids[0], &ids[1], &ids[2], &ids[3]);
    meet_all(&mut w.replicas);
    // A decision that would supersede d1 if it ever bound
    let (out, _) = w.replicas[2]
        .append_local(
            ana,
            vec![entry_req(json!({"kind": "decision", "title": "reverses the first", "supersedes": d1}))],
            None,
            12_500,
        )
        .unwrap();
    let d4 = out[0]["entry"].as_str().unwrap().to_string();
    meet_all(&mut w.replicas);

    // The owner approves d1 before Carl's withdrawal of it: it binds, the withdrawal is left out
    w.replicas[OWNER_A]
        .append_local(owner, vec![AppendReq::EntryApprove { entry: d1.clone() }], None, 13_000)
        .unwrap();
    meet_all(&mut w.replicas);
    let late = w.replicas[CARL]
        .append_local(carl, vec![AppendReq::EntryWithdraw { entry: d1.clone() }], None, 14_000)
        .unwrap_err();
    assert_eq!(late.reason, Some("not-proposed"), "an approved entry cannot be withdrawn");
    // A device that skips the check: the projection still does not let it undo an approval
    let forced =
        raw(&mut w.replicas[CARL], carl, None, Body::EntryWithdraw { entry: H::new(d1.clone()) }, 14_100);

    // The checks before anything is signed
    let devices = &w.devices;
    let replicas = &mut w.replicas;
    let mut refuse = |d: usize, entry: &str, chat: Option<&str>| {
        replicas[d]
            .append_local(
                &devices[d],
                vec![AppendReq::EntryWithdraw { entry: entry.into() }],
                chat.map(str::to_string),
                14_200,
            )
            .unwrap_err()
            .reason
    };
    assert_eq!(refuse(BEA, d2, None), Some("forbidden"), "a viewer writes nothing");
    assert_eq!(refuse(CARL, d2, Some("chat-1")), Some("forbidden"), "never a chat");
    assert_eq!(refuse(CARL, note, None), Some("bad-params"), "a note is no proposal");
    assert_eq!(refuse(CARL, &"ab".repeat(32), None), Some("no-such-entry"));
    // The same ops from a device that skips the checks are kept in the log and left out
    let viewers =
        raw(&mut w.replicas[BEA], bea, None, Body::EntryWithdraw { entry: H::new(d2.clone()) }, 14_300);
    let chats = raw(
        &mut w.replicas[CARL],
        carl,
        Some("chat-1"),
        Body::EntryWithdraw { entry: H::new(d2.clone()) },
        14_301,
    );

    // Carl withdraws d2 and d4; the owner approves d2 afterwards, which no longer counts
    w.replicas[CARL]
        .append_local(
            carl,
            vec![
                AppendReq::EntryWithdraw { entry: d2.clone() },
                AppendReq::EntryWithdraw { entry: d4.clone() },
            ],
            None,
            15_000,
        )
        .unwrap();
    let twice = w.replicas[CARL].append_local(
        carl,
        vec![AppendReq::EntryWithdraw { entry: d2.clone() }],
        None,
        15_100,
    );
    assert_eq!(twice.unwrap_err().reason, Some("not-proposed"), "already withdrawn");
    let from = w.replicas[CARL].clone();
    sync(&from, &mut w.replicas[OWNER_A]);
    w.replicas[OWNER_A]
        .append_local(owner, vec![AppendReq::EntryApprove { entry: d2.clone() }], None, 16_000)
        .unwrap();
    meet_all(&mut w.replicas);

    for p in [delivered_twice(&w, &mut rng), delivered_twice(&w, &mut rng)] {
        assert_eq!(p.verdict_of(&forced), Verdict::Effective, "a valid op whose effect the clocks decide");
        assert_eq!(p.verdict_of(&viewers), Verdict::Excluded("viewer"));
        assert_eq!(p.verdict_of(&chats), Verdict::Excluded("withdrawal-by-a-chat"));
        let state = p.state_json(None);
        let first = memory(&state, d1);
        assert_eq!(first["status"], json!("approved"), "approved before the withdrawal");
        assert_eq!(first["supersededBy"], json!([]), "a withdrawn decision supersedes nothing");
        assert_eq!(first["withdrawal"], Value::Null);
        let second = memory(&state, d2);
        assert_eq!(second["status"], json!("withdrawn"));
        assert_eq!(second["withdrawal"]["person"], json!(carl.person));
        assert_eq!(approvers_of(second), vec![ana.person.clone()], "the approval after it does not count");
        assert_eq!(memory(&state, &d4)["status"], json!("withdrawn"));
        assert_eq!(memory(&state, d3)["status"], json!("proposed"));
        assert_eq!(memory(&state, note)["status"], json!("approved"));
    }
}

/// The run of 2026-12-20, defect 4: a rule asks for no more approvals than people who may give them,
/// checked when the owner signs it. A rule that a removal later leaves unmeetable stays in force:
/// the chain and the ops judged by it remain valid, and the owner sets a new one.
#[test]
fn an_unmeetable_approval_rule_is_refused_when_signed_and_kept_when_a_removal_makes_it_so() {
    let mut rng = Rng(53);
    let mut w = world(&mut rng);
    let (owner, ana, carl) = (&w.devices[OWNER_A], &w.devices[2], &w.devices[CARL]);
    let reason = |r: Result<(Vec<Value>, Ingest), RpcError>| r.unwrap_err().reason;
    let p = &mut w.replicas[OWNER_A];
    // The owner, Ana and Carl write; Bea is a viewer, so three people may approve
    for req in [
        approval_req("members", &[], Some(4)),
        approval_req("owner", &[], Some(2)),
        approval_req("people", &[&ana.person], Some(3)),
    ] {
        assert_eq!(
            reason(p.append_local(owner, vec![req.clone()], None, 10_000)),
            Some("unmeetable-rule"),
            "{req:?}"
        );
    }
    assert_eq!(p.state_json(None)["approval"], json!({"approvers": "members", "people": [], "required": 1}));
    p.append_local(owner, vec![approval_req("members", &[], Some(3))], None, 10_001).unwrap();
    // Carl leaves the project: three approvals now outnumber the two who may give them
    p.append_local(owner, vec![AppendReq::MemberRemove { person: carl.person.clone() }], None, 10_002)
        .unwrap();
    assert_eq!(p.state_json(None)["approval"], json!({"approvers": "members", "people": [], "required": 3}));
    // Every replica takes the chain as it is, the unmeetable rule included
    let from = w.replicas[OWNER_A].clone();
    let pa = &mut w.replicas[2];
    sync(&from, pa);
    assert_eq!(pa.state_json(None)["approval"]["required"], json!(3));
    assert_eq!(pa.chain().canonical_entries().len(), from.chain().canonical_entries().len());
    // The owner can lower it, and only to what the two left can meet
    let p = &mut w.replicas[OWNER_A];
    assert_eq!(
        reason(p.append_local(owner, vec![approval_req("members", &[], Some(3))], None, 10_003)),
        Some("unmeetable-rule")
    );
    p.append_local(owner, vec![approval_req("members", &[], Some(2))], None, 10_004).unwrap();
}

/// The run of 2026-12-20, defect 6: the device that creates a project writes its certificate at
/// once, as a joiner's does, so the owner is listed with it; a project made before that heals when
/// the owner's device next writes, whatever it writes.
#[test]
fn the_creating_device_is_listed_with_the_owner_and_an_older_project_heals_at_its_next_write() {
    let dir = std::env::temp_dir().join(format!("claudio-mesh-owner-device-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let jose = SecretKey::generate();
    let j = me(&jose, "Jose", true);
    let owners_devices = |members: &Value| -> Value {
        let list = members["members"].as_array().unwrap();
        list.iter().find(|m| m["role"] == json!("owner")).unwrap()["devices"].clone()
    };
    let mut pj = Projects::open(&dir);
    let (v, changed) = pj.call("project.create", json!({"name": "Board"}), Ok(&j), 1_000).unwrap();
    let project = v["project"].as_str().unwrap().to_string();
    assert_eq!(changed.unwrap().ops.len(), 1, "the certificate travels like any op");
    let (members, _) = pj.call("project.members", json!({"project": project}), Ok(&j), 1_001).unwrap();
    let listed = json!([{"device": j.device, "name": "Jose", "seq": 1, "revoked": false}]);
    assert_eq!(owners_devices(&members), listed);
    // On disk too: the daemon started again lists it
    let again = Projects::open(&dir);
    assert_eq!(owners_devices(&again.get(&project).unwrap().members_json()), listed);
    let _ = std::fs::remove_dir_all(&dir);

    // A project made before: the owner's devices have no log until they write
    let mut rng = Rng(57);
    let mut w = world(&mut rng);
    let (a, b) = (&w.devices[OWNER_A], &w.devices[OWNER_B]);
    let pa = &mut w.replicas[OWNER_A];
    assert_eq!(owners_devices(&pa.members_json()), json!([]));
    // A member op alone, which once wrote no certificate, heals it
    pa.append_local(a, vec![approval_req("owner", &[], Some(1))], None, 10_000).unwrap();
    assert_eq!(owners_devices(&pa.members_json())[0]["device"], json!(a.device));
    // And so does any other write
    let pb = &mut w.replicas[OWNER_B];
    pb.append_local(b, vec![AppendReq::Post { text: "hi".into() }], None, 10_000).unwrap();
    assert_eq!(owners_devices(&pb.members_json())[0]["device"], json!(b.device));
}

// ---- which head a device publishes for a revoked device (mesh-1 and mesh-2 of the final review) --

/// Jose's devices A (the person key) and a phone, enrolled in that order, the phone then revoked.
fn jose_with_a_phone() -> (SecretKey, Me, Me, crate::devlist::DeviceList) {
    use crate::devlist::{Change, DeviceList};
    let jose = SecretKey::generate();
    let (a, phone) = (me(&jose, "A", true), me(&jose, "Phone", false));
    let mut list = DeviceList::genesis(&jose, "Jose", a.cert.clone()).unwrap();
    list.append(&jose, Change::Enrol { cert: phone.cert.clone(), holds_person_key: false }).unwrap();
    list.append(&jose, Change::Revoke { device: phone.device.clone(), reason: "lost".into() }).unwrap();
    (jose, a, phone, list)
}

fn enrol_into(list: &mut crate::devlist::DeviceList, jose: &SecretKey, d: &Me) {
    use crate::devlist::Change;
    list.append(jose, Change::Enrol { cert: d.cert.clone(), holds_person_key: false }).unwrap();
}

/// A replica of Jose's project, joined at `joined_ms` (0: before anything).
fn jose_replica(genesis: &Entry, joined_ms: u64) -> Project {
    let meta = Meta { joined_ms, ..Meta::default() };
    Project::new(Chain::from_genesis(genesis.clone()).unwrap(), meta, None)
}

fn phone_head(p: &Project, jose: &SecretKey, phone: &Me) -> Option<u64> {
    p.revocations.cut(&pk_hex(&jose.public()), &phone.device).and_then(|c| c.head)
}

/// What `p` makes of the phone's ops: (counted, left out).
fn phone_counted(p: &Project, phone: &Me) -> (usize, usize) {
    let ops = p.ops_of(&phone.device, 0);
    let out = ops.iter().filter(|o| matches!(p.verdict_of(o), Verdict::Excluded(_))).count();
    (ops.len() - out, out)
}

/// mesh-1: A revokes the phone having held 5 of its ops. The thief writes 40 more, which reach A
/// (from a member that took them first, or a daemon of 0.26.1) and are kept, left out. Weeks later
/// Jose enrols a new device: the list grows, A publishes again, and its new record must not carry
/// the phone's whole log as its head, or every member's board counts the thief's 40 ops.
#[test]
fn a_republish_after_the_list_grows_never_raises_the_head_that_cuts() {
    let (jose, a, phone, mut list) = jose_with_a_phone();
    let genesis = Entry::genesis(&jose, "Board", "Jose", Hlc::new(1_000, 0));
    let mut pa = jose_replica(&genesis, 0);
    for i in 0..4 {
        raw(&mut pa, &phone, None, new_item(&format!("honest {i}"), &[]), 2_000 + i);
    }
    pa.mark_caught_up();
    let rec = pa.my_revocation(&a, &list).expect("A publishes");
    assert!(pa.take_revocations(vec![rec]).changed);
    assert_eq!(phone_head(&pa, &jose, &phone), Some(5));
    for i in 0..40 {
        raw(&mut pa, &phone, None, new_item(&format!("thief {i}"), &[]), 3_000 + i);
    }
    assert_eq!(phone_counted(&pa, &phone), (5, 40));
    // Nothing new: no record
    assert!(pa.my_revocation(&a, &list).is_none());

    enrol_into(&mut list, &jose, &me(&jose, "New", false));
    let again = pa.my_revocation(&a, &list).expect("the list grew: A publishes again");
    assert_eq!(again.heads.iter().map(|(_, h)| *h).collect::<Vec<_>>(), [5]);
    pa.take_revocations(vec![again]);
    assert_eq!(phone_head(&pa, &jose, &phone), Some(5));
    assert_eq!(phone_counted(&pa, &phone), (5, 40), "the thief's ops stay out");
}

/// mesh-2: Jose revoked the phone months ago, after it wrote 30 honest ops; A published head 31.
/// Now Jose enrols a new machine N and joins it to the project: its logs are empty, or partial
/// while live sync runs. Its record must never cut the phone's history, on its own board or on a
/// member's that holds A's record.
#[test]
fn a_device_that_joined_after_the_revocation_never_cuts_the_history() {
    let (jose, a, phone, mut list) = jose_with_a_phone();
    let genesis = Entry::genesis(&jose, "Board", "Jose", Hlc::new(1_000, 0));
    let mut pa = jose_replica(&genesis, 0);
    for i in 0..30 {
        raw(&mut pa, &phone, None, new_item(&format!("honest {i}"), &[]), 2_000 + i);
    }
    pa.mark_caught_up();
    let ra = pa.my_revocation(&a, &list).unwrap();
    pa.take_revocations(vec![ra.clone()]);
    assert_eq!(phone_head(&pa, &jose, &phone), Some(31));
    // A member's daemon (Ana's, say) holds every op and A's record
    let mut member = jose_replica(&genesis, 0);
    sync(&pa, &mut member);
    member.take_revocations(vec![ra.clone()]);
    assert_eq!(phone_counted(&member, &phone), (31, 0));

    let n = me(&jose, "N", false);
    enrol_into(&mut list, &jose, &n);
    let joined = crate::keys::now_ms() + 60_000;
    for held in [0usize, 10] {
        // N just joined, holding none or 10 of the phone's ops and none of the records; it even
        // caught up with a peer that is behind (a daemon of 0.26.1, which holds no record)
        let mut pn = jose_replica(&genesis, joined);
        pn.ingest(pa.ops_of(&phone.device, 0).into_iter().take(held).collect());
        pn.mark_caught_up();
        let rn = pn.my_revocation(&n, &list).expect("N publishes the list it holds");
        assert!(rn.heads.is_empty(), "held {held}: N saw none of the phone's log before it was revoked");
        pn.take_revocations(vec![rn.clone()]);
        assert!(pn.revoked_device(&jose_person(&jose), &phone.device), "the phone is revoked at N");
        assert_eq!(phone_head(&pn, &jose, &phone), None);
        assert_eq!(phone_counted(&pn, &phone), (held, 0), "held {held}: nothing of it is cut at N");
        // At the member's, N's record changes nothing
        let mut m = member.clone();
        assert!(!m.take_revocations(vec![rn]).changed);
        assert_eq!(phone_counted(&m, &phone), (31, 0), "held {held}");
        // Once A's record reaches N, it cuts there too, and N's next record repeats A's head
        sync(&pa, &mut pn);
        pn.take_revocations(vec![ra.clone()]);
        assert_eq!(phone_head(&pn, &jose, &phone), Some(31));
        let rn = pn.my_revocation(&n, &list).expect("N now has a head to give");
        assert_eq!(rn.heads.iter().map(|(_, h)| *h).collect::<Vec<_>>(), [31]);
    }
}

fn jose_person(jose: &SecretKey) -> String {
    pk_hex(&jose.public())
}

/// The other half of the rule: a device of Jose's enrolled and in the project before the phone was
/// revoked gives its own count, but only once it has caught up since it started; and a device
/// enrolled after the revocation gives none even when it caught up (it never saw the phone's log
/// while it was the phone's).
#[test]
fn only_a_witness_that_caught_up_gives_its_own_count() {
    let (jose, a, phone, mut list) = jose_with_a_phone();
    let genesis = Entry::genesis(&jose, "Board", "Jose", Hlc::new(1_000, 0));
    let mut pa = jose_replica(&genesis, 0);
    for i in 0..6 {
        raw(&mut pa, &phone, None, new_item(&format!("honest {i}"), &[]), 2_000 + i);
    }
    // Before it caught up (a restart, say): the list, no head
    let early = pa.my_revocation(&a, &list).unwrap();
    assert!(early.heads.is_empty());
    pa.take_revocations(vec![early]);
    assert_eq!(phone_counted(&pa, &phone), (7, 0), "no head yet: nothing is cut");
    assert!(pa.my_revocation(&a, &list).is_none(), "nothing new to say");
    // Caught up: it publishes again, now with its count
    pa.mark_caught_up();
    let r = pa.my_revocation(&a, &list).expect("a head to give");
    assert_eq!(r.heads.iter().map(|(_, h)| *h).collect::<Vec<_>>(), [7]);
    pa.take_revocations(vec![r]);
    assert_eq!(phone_head(&pa, &jose, &phone), Some(7));

    // A device enrolled after the revocation, in the project from the start, caught up: no head
    let late = me(&jose, "Late", false);
    enrol_into(&mut list, &jose, &late);
    let mut pl = jose_replica(&genesis, 0);
    sync(&pa, &mut pl);
    pl.mark_caught_up();
    let r = pl.my_revocation(&late, &list).unwrap();
    assert!(r.heads.is_empty());
}

/// Catching up, as live sync sees it: a peer's summary this device's heads cover, now or once the
/// ops it lacked are taken.
#[test]
fn a_device_catches_up_when_it_holds_what_a_peer_announced() {
    let (jose, _a, phone, _list) = jose_with_a_phone();
    let genesis = Entry::genesis(&jose, "Board", "Jose", Hlc::new(1_000, 0));
    let mut full = jose_replica(&genesis, 0);
    for i in 0..3 {
        raw(&mut full, &phone, None, new_item(&format!("op {i}"), &[]), 2_000 + i);
    }
    let theirs: BTreeMap<String, u64> = full.heads().into_iter().map(|(d, (s, _))| (d, s)).collect();
    let mut p = jose_replica(&genesis, 0);
    assert!(!p.caught_up());
    p.peer_heads("peer", &theirs);
    assert!(!p.caught_up(), "it lacks the peer's ops");
    p.ingest(full.ops_of(&phone.device, 0).into_iter().take(2).collect());
    assert!(!p.caught_up(), "still one short");
    p.ingest(full.ops_of(&phone.device, 2));
    assert!(p.caught_up());
    // A peer that holds less is caught up with at once
    let mut q = jose_replica(&genesis, 0);
    q.peer_heads("empty", &BTreeMap::new());
    assert!(q.caught_up());
}
