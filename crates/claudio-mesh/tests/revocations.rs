//! Replicated device revocations between real daemons on loopback, relays off, driven through the
//! JSON-RPC socket as the core drives it (docs/plans/people-projects-mesh.md, "Replicated device
//! revocations"): Jose on devices A and B, Ana a member. Jose revokes B on A; Ana's daemon refuses
//! B's live session, keeps B's earlier ops and leaves out its later ones, and seals nothing more to
//! B, whether it learns of the revocation at once (live), through the refs, or after B's ops. A
//! forged revocation changes nothing, and a daemon that stands in for 0.26.1 keeps syncing.

mod common;

use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use claudio_mesh::devlist::{Change, DeviceList};
use claudio_mesh::keys::{DeviceCert, pk_from_hex};
use claudio_mesh::project::hlc::Hlc;
use claudio_mesh::project::revocation::{Record, encode_blob};
use claudio_mesh::project::{refs, seal};
use common::*;
use serde_json::{Value, json};

const SECOND: Duration = Duration::from_secs(1);

/// Every daemon of this file starts under this lock: one test starts a daemon of 0.26.1's kind
/// through the environment, which the others must not inherit.
static SPAWN: Mutex<()> = Mutex::new(());

/// A fixed port, so a daemon that restarts is found where its peers last reached it
fn free_port() -> String {
    let sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    format!("127.0.0.1:{}", sock.local_addr().unwrap().port())
}

fn start(s: &Scratch, name: &str) -> Node {
    let _g = SPAWN.lock().unwrap_or_else(|e| e.into_inner());
    let bind = free_port();
    Node::start_with(s, name, &["--bind", &bind, "--relay", "off", "--git-sync-ms", "off"])
}

/// A daemon that stands in for one of 0.26.1: it neither announces nor reads revocations.
fn start_old(s: &Scratch, name: &str) -> Node {
    let _g = SPAWN.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: every daemon of this test binary starts under `SPAWN`, and nothing else here reads
    // the environment while it is held
    unsafe { std::env::set_var("CLAUDIO_MESH_NO_REVOCATIONS", "1") };
    let bind = free_port();
    let n = Node::start_with(s, name, &["--bind", &bind, "--relay", "off", "--git-sync-ms", "off"]);
    unsafe { std::env::remove_var("CLAUDIO_MESH_NO_REVOCATIONS") };
    n
}

fn restart(n: &mut Node) {
    let _g = SPAWN.lock().unwrap_or_else(|e| e.into_inner());
    n.restart();
}

fn until(what: &str, timeout: Duration, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !cond() {
        assert!(Instant::now() < deadline, "{what}: not within {timeout:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn person_of(n: &mut Node) -> String {
    n.call("identity.status", json!({}))["person"].as_str().unwrap().to_string()
}

fn git(dir: &Path, args: &[&str], input: Option<&[u8]>) -> String {
    use std::io::Write;
    let mut child = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "claudio")
        .env("GIT_AUTHOR_EMAIL", "claudio@mesh.invalid")
        .env("GIT_COMMITTER_NAME", "claudio")
        .env("GIT_COMMITTER_EMAIL", "claudio@mesh.invalid")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input.unwrap_or_default()).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim().to_string()
}

fn bare_remote(s: &Scratch) -> String {
    let remote = s.0.join("remote.git");
    git(&s.0, &["init", "--bare", "--quiet", remote.to_str().unwrap()], None);
    remote.to_str().unwrap().to_string()
}

fn sync(n: &mut Node, project: &str) -> Value {
    n.call("project.sync", json!({"project": project}))
}

fn hash(n: &mut Node, project: &str) -> String {
    n.call("project.state", json!({"project": project}))["hash"].as_str().unwrap().to_string()
}

fn titles(n: &mut Node, project: &str) -> Vec<String> {
    let st = n.call("project.state", json!({"project": project}));
    let mut t: Vec<String> = st["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["fields"]["title"].as_str().unwrap_or_default().to_string())
        .collect();
    t.sort();
    t
}

fn live_peers(n: &mut Node, project: &str) -> Vec<String> {
    let st = n.call("project.syncStatus", json!({"project": project}));
    st["live"].as_array().unwrap().iter().map(|p| p["device"].as_str().unwrap().to_string()).collect()
}

fn create(n: &mut Node, project: &str, title: &str) {
    n.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": title, "status": "todo"}}]}),
    );
}

/// Whether `n` holds `device` of `person` as revoked in the project (`project.members`).
fn revoked_here(n: &mut Node, project: &str, device: &str) -> bool {
    let m = n.call("project.members", json!({"project": project}));
    m["members"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| m["devices"].as_array().unwrap().iter())
        .any(|d| d["device"] == json!(device) && d["revoked"] == json!(true))
}

/// The records `n` stores for the project, as it stored them (`revocations.json`).
fn records_at(n: &Node, project: &str) -> Vec<Record> {
    let path = n.data.join("projects").join(project).join("revocations.json");
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Where `n` cuts `device`'s ops: the smallest head its records give it (`None`: none gives one).
fn cut_at(n: &Node, project: &str, device: &str) -> Option<u64> {
    records_at(n, project)
        .iter()
        .flat_map(|r| r.heads.iter().filter(|(d, _)| d.0 == device).map(|(_, h)| *h))
        .min()
}

/// The record `publisher` published that `n` stores: its list's length and the head it gives
/// `device`.
fn record_of(n: &Node, project: &str, publisher: &str, device: &str) -> Option<(usize, Option<u64>)> {
    records_at(n, project)
        .into_iter()
        .find(|r| r.publisher.device == publisher)
        .map(|r| (r.entries.len(), r.heads.iter().find(|(d, _)| d.0 == device).map(|(_, h)| *h)))
}

/// The verdict `n` gives each op of `device`, by title for item creations.
fn verdicts(n: &mut Node, project: &str, device: &str) -> Vec<(String, String)> {
    let log = n.call("project.log", json!({"project": project, "device": device}));
    log["ops"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|o| o["type"] == json!("item.create"))
        .map(|o| {
            let title = o["fields"]["title"].as_str().unwrap_or_default().to_string();
            let why = o["reason"].as_str().unwrap_or(o["status"].as_str().unwrap_or_default()).to_string();
            (title, why)
        })
        .collect()
}

struct Board {
    s: Scratch,
    a: Node,
    b: Node,
    ana: Node,
    project: String,
    jose: String,
    b_id: String,
}

/// Jose on A and B, Ana a member, every daemon in live sessions, and an item B wrote that every
/// daemon holds. `remote` gives the project a git remote, every daemon's ref pushed once.
fn board(name: &str, remote: bool) -> Board {
    let s = Scratch::new(name);
    let remote = remote.then(|| bare_remote(&s));
    let mut a = start(&s, "A");
    a.create_person("Jose");
    let mut b = start(&s, "B");
    enrol(&mut a, &mut b, json!({}));
    let (a_id, b_id) = (a.id(), b.id());
    wait_online(&mut a, &b_id);
    let mut ana = start(&s, "N");
    ana.create_person("Ana");
    let (jose, ana_person) = (person_of(&mut a), person_of(&mut ana));
    let mut p = json!({"name": "Board"});
    if let Some(r) = &remote {
        p["remote"] = json!(r);
    }
    let project = a.call("project.create", p)["project"].as_str().unwrap().to_string();
    let t =
        a.call("project.invite", json!({"project": project, "person": ana_person, "name": "Ana"}))["ticket"]
            .as_str()
            .unwrap()
            .to_string();
    ana.call("project.join", json!({"ticket": t}));
    // The owner's own ticket, for B
    let t = a.call("project.invite", json!({"project": project, "person": jose, "name": "Jose"}))["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    b.call("project.join", json!({"ticket": t}));
    until("Ana in live sessions with A and B", 15 * SECOND, || {
        let peers = live_peers(&mut ana, &project);
        peers.contains(&a_id) && peers.contains(&b_id)
    });
    create(&mut b, &project, "B before");
    until("every daemon holds B's item", 10 * SECOND, || {
        titles(&mut ana, &project) == ["B before"] && titles(&mut a, &project) == ["B before"]
    });
    if remote.is_some() {
        for n in [&mut a, &mut b, &mut ana] {
            let r = sync(n, &project);
            assert_eq!(r["sealedTo"], json!(3), "{}: {r}", n.name);
        }
    }
    Board { s, a, b, ana, project, jose, b_id }
}

/// The review's check: A revokes B; Ana's daemon learns it live, refuses B's session from then on,
/// keeps B's earlier item and leaves out what B writes after, read from B's ref; Ana's next batch
/// is sealed to A and Ana only, and B cannot open it.
#[test]
fn a_member_refuses_a_revoked_owner_device_and_its_later_ops_and_seals_nothing_more_to_it() {
    let Board { s: _s, mut a, mut b, mut ana, project, b_id, .. } = board("rev-live", true);
    // B is stolen: it is off when A revokes it, so it never hears of it, and keeps acting
    b.stop();
    a.call("devices.revoke", json!({"device": b_id, "reason": "stolen"}));
    until("Ana holds the revocation", 10 * SECOND, || revoked_here(&mut ana, &project, &b_id));
    assert!(revoked_here(&mut a, &project, &b_id));
    let r = sync(&mut a, &project);
    assert_eq!(r["revocationsPushed"], json!(true), "{r}");
    assert_eq!(r["sealedTo"], json!(2), "A seals to Ana and itself: {r}");

    restart(&mut b);
    assert_eq!(titles(&mut b, &project), ["B before"]);
    create(&mut b, &project, "B after");
    // B dials Ana again and again: refused every time
    std::thread::sleep(3 * SECOND);
    assert!(!live_peers(&mut ana, &project).contains(&b_id), "Ana admitted the revoked device");
    assert!(live_peers(&mut b, &project).is_empty(), "B is in a session: {:?}", live_peers(&mut b, &project));
    assert!(titles(&mut ana, &project) == ["B before"], "nothing of B's came live");

    // B's ref carries its new item; Ana reads it, keeps it, and leaves it out
    let r = sync(&mut b, &project);
    assert_eq!(r["pushed"], json!(true), "{r}");
    let r = sync(&mut ana, &project);
    assert!(r["ops"].as_u64().unwrap() >= 1, "Ana took B's new op: {r}");
    assert_eq!(titles(&mut ana, &project), ["B before"]);
    assert_eq!(
        verdicts(&mut ana, &project, &b_id),
        [
            ("B before".to_string(), "effective".to_string()),
            ("B after".to_string(), "after-revocation".to_string())
        ]
    );
    // Ana's next batch leaves B out
    create(&mut ana, &project, "Ana after");
    let r = sync(&mut ana, &project);
    assert_eq!(r["pushed"], json!(true), "{r}");
    assert_eq!(r["sealedTo"], json!(2), "{r}");
    let r = sync(&mut b, &project);
    assert!(r["unreadable"].as_u64().unwrap() >= 1, "B cannot open Ana's new batch: {r}");
    assert!(!titles(&mut b, &project).contains(&"Ana after".to_string()));

    // B's new op reaches A through the refs as well: left out there too, and both boards agree
    let r = sync(&mut a, &project);
    assert_eq!(r["revocationsPushed"], json!(false), "the remote holds A's record already: {r}");
    assert_eq!(titles(&mut a, &project), ["Ana after", "B before"]);
    assert_eq!(hash(&mut a, &project), hash(&mut ana, &project));

    // Kept across a restart: Ana still refuses B and still leaves its op out
    restart(&mut ana);
    assert!(revoked_here(&mut ana, &project, &b_id));
    assert_eq!(titles(&mut ana, &project), ["Ana after", "B before"]);
}

/// H1 of the 2026-12-27 review: a revoked device gets no window. A's clock runs ten minutes ahead
/// of B's when A revokes B, which is what a thief who sets B's clock back gets: every op B writes
/// after is "before" the record by its clock, and one past B's head that A held must still be left
/// out on Ana's board, whatever its clock says.
#[test]
fn a_revoked_device_with_its_clock_set_back_gets_no_window() {
    let Board { s: _s, mut a, mut b, mut ana, project, b_id, .. } = board("rev-backdated", true);
    b.stop();
    a.stop();
    let meta = a.data.join("projects").join(&project).join("meta.json");
    let mut m: Value = serde_json::from_slice(&std::fs::read(&meta).unwrap()).unwrap();
    let ahead = claudio_mesh::keys::now_ms() + 10 * 60_000;
    m["clock"] = json!({"at_ms": ahead, "c": 0});
    std::fs::write(&meta, serde_json::to_vec(&m).unwrap()).unwrap();
    restart(&mut a);
    a.call("devices.revoke", json!({"device": b_id, "reason": "stolen"}));
    // A just started: it gives B a head once it has caught up with Ana (mesh-2 of the final review)
    until("Ana cuts B at A's head", 15 * SECOND, || cut_at(&ana, &project, &b_id) == Some(2));
    assert!(revoked_here(&mut ana, &project, &b_id));
    let r = sync(&mut a, &project);
    assert_eq!(r["revocationsPushed"], json!(true), "{r}");

    // B, on the thief's side, writes one op a little after its last honest one by its own clock:
    // ten minutes before the record's
    restart(&mut b);
    create(&mut b, &project, "B back-dated");
    let log = b.call("project.log", json!({"project": project, "device": b_id}));
    let at = log["ops"].as_array().unwrap().last().unwrap()["atMs"].as_u64().unwrap();
    assert!(at + 5 * 60_000 < ahead, "B's op is minutes before the record by its clock: {at} vs {ahead}");
    let r = sync(&mut b, &project);
    assert_eq!(r["pushed"], json!(true), "{r}");
    let r = sync(&mut ana, &project);
    assert!(r["ops"].as_u64().unwrap() >= 1, "Ana took B's new op: {r}");
    assert_eq!(
        verdicts(&mut ana, &project, &b_id),
        [
            ("B before".to_string(), "effective".to_string()),
            ("B back-dated".to_string(), "after-revocation".to_string())
        ]
    );
    assert_eq!(titles(&mut ana, &project), ["B before"]);
}

/// M2 of the 2026-12-27 review: Jose revokes B on A while his home server C is off. C, unaware,
/// takes B's later item live; when A's list reaches C, C publishes a record whose head for B covers
/// that item. A's record holds the earlier, smaller head, and on Ana's board it is that one that
/// cuts: a later, wider view never reopens what an earlier one shut.
#[test]
fn the_earliest_head_cuts_and_a_later_publisher_never_reopens_it() {
    let Board { s, mut a, mut b, mut ana, project, b_id, jose } = board("rev-earliest", true);
    let mut c = start(&s, "C");
    enrol(&mut a, &mut c, json!({}));
    let t = a.call("project.invite", json!({"project": project, "person": jose, "name": "Jose"}))["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    c.call("project.join", json!({"ticket": t}));
    until("C holds B's item", 15 * SECOND, || titles(&mut c, &project) == ["B before"]);
    // C and B off; Ana off too, so nothing of A's reaches C through her
    c.stop();
    b.stop();
    ana.stop();
    a.call("devices.revoke", json!({"device": b_id, "reason": "stolen"}));
    let r = sync(&mut a, &project);
    assert_eq!(r["revocationsPushed"], json!(true), "{r}");
    a.stop();

    // The thief brings B up beside C, which has not heard: C admits it and takes its new item
    restart(&mut c);
    restart(&mut b);
    until("B and C in a live session", 20 * SECOND, || live_peers(&mut c, &project).contains(&b_id));
    create(&mut b, &project, "B after");
    until("C counts B's new item", 10 * SECOND, || titles(&mut c, &project) == ["B after", "B before"]);
    b.stop();

    // A comes back: C learns of the revocation and publishes its own record: with the wider head
    // when the list reaches it before A's record, with A's head when after (never above a cut held)
    restart(&mut a);
    until("C holds B as revoked", 20 * SECOND, || revoked_here(&mut c, &project, &b_id));
    let c_id = c.id();
    until("C publishes its record", 20 * SECOND, || record_of(&c, &project, &c_id, &b_id).is_some());
    let r = sync(&mut c, &project);
    assert_eq!(r["revocationsPushed"], json!(true), "C pushes its own record: {r}");
    // Ana hears both records and both devices' ops, through the remote and live
    restart(&mut ana);
    until("Ana holds B's new op and both records", 20 * SECOND, || {
        let _ = sync(&mut ana, &project);
        verdicts(&mut ana, &project, &b_id).len() == 2 && revoked_here(&mut ana, &project, &b_id)
    });
    assert_eq!(
        verdicts(&mut ana, &project, &b_id),
        [
            ("B before".to_string(), "effective".to_string()),
            ("B after".to_string(), "after-revocation".to_string())
        ]
    );
    assert_eq!(titles(&mut ana, &project), ["B before"]);
    until("C's board agrees", 10 * SECOND, || titles(&mut c, &project) == ["B before"]);
}

/// Ana is off when A revokes B, and B (unaware) writes on and reaches Ana live before A does: Ana
/// counts B's new item until A tells her, then leaves it out and closes B's session, and her board
/// equals A's.
#[test]
fn a_member_who_learns_of_the_revocation_late_leaves_out_what_it_counted() {
    let Board { s: _s, mut a, mut b, mut ana, project, b_id, .. } = board("rev-late", false);
    let a_id = a.id();
    b.stop();
    ana.stop();
    a.call("devices.revoke", json!({"device": b_id, "reason": "lost"}));
    a.stop();

    restart(&mut ana);
    restart(&mut b);
    until("Ana and B in a live session", 15 * SECOND, || live_peers(&mut ana, &project).contains(&b_id));
    create(&mut b, &project, "B after");
    until("Ana counts B's new item", 10 * SECOND, || titles(&mut ana, &project) == ["B after", "B before"]);
    assert!(!revoked_here(&mut ana, &project, &b_id));

    restart(&mut a);
    until("A and Ana in a live session", 15 * SECOND, || live_peers(&mut ana, &project).contains(&a_id));
    until("Ana leaves B's new item out", 10 * SECOND, || titles(&mut ana, &project) == ["B before"]);
    assert!(revoked_here(&mut ana, &project, &b_id));
    until("Ana closes B's session", 10 * SECOND, || !live_peers(&mut ana, &project).contains(&b_id));
    until("A holds B's new op too, and both boards agree", 10 * SECOND, || {
        verdicts(&mut a, &project, &b_id).len() == 2 && hash(&mut a, &project) == hash(&mut ana, &project)
    });
    assert_eq!(titles(&mut a, &project), ["B before"]);
}

/// A revocation that the person's key did not sign, pushed into the revocations' namespace by
/// someone who may push to the remote, sealed to Ana: refused, and A keeps counting on Ana's board.
#[test]
fn a_forged_revocation_is_refused() {
    let Board { s, mut a, mut ana, project, jose, .. } = board("rev-forged", true);
    let (a_id, ana_id) = (a.id(), ana.id());
    // Mallory's own person key and device, a list that revokes A, dressed up as Jose's
    let mallory = iroh::SecretKey::generate();
    let device = iroh::SecretKey::generate();
    let cert = DeviceCert::issue(&mallory, &device.public(), "M");
    let mut list = DeviceList::genesis(&mallory, "Jose", cert.clone()).unwrap();
    list.append(&mallory, Change::Revoke { device: a_id.clone(), reason: "forged".into() }).unwrap();
    let mut forged = Record::publish(&device, &cert, &project, &list, Hlc::new(u64::MAX / 2, 0), |_| Some(0));
    forged.person.0 = jose.clone();
    for e in &mut forged.entries {
        e.person = jose.clone();
    }
    // And Mallory's own, honest record naming a device of Jose's: of someone else's list
    let mut own = DeviceList::genesis(&mallory, "Mallory", cert.clone()).unwrap();
    own.append(&mallory, Change::Revoke { device: a_id.clone(), reason: "not mine".into() }).unwrap();
    let stranger = Record::publish(&device, &cert, &project, &own, Hlc::new(1, 0), |_| Some(0));

    let to = [seal::recipient(&pk_from_hex(&ana_id).unwrap()).unwrap()];
    let remote = s.0.join("remote.git");
    let gd = remote.to_str().unwrap();
    let blobs = [(jose.clone(), vec![forged, stranger.clone()]), (person_of_key(&mallory), vec![stranger])];
    for (person, records) in &blobs {
        let sealed = seal::seal(&to, &encode_blob(records)).unwrap();
        let blob = git(&s.0, &["--git-dir", gd, "hash-object", "-w", "--stdin"], Some(&sealed));
        let tree =
            git(&s.0, &["--git-dir", gd, "mktree"], Some(format!("100644 blob {blob}\tbatch\n").as_bytes()));
        let commit = git(&s.0, &["--git-dir", gd, "commit-tree", tree.as_str(), "-m", "claudio"], None);
        git(&s.0, &["--git-dir", gd, "update-ref", &refs::revocations_ref(&project, person), &commit], None);
    }
    // And a blob far past what records weigh, under the ref of a person the project names (M3)
    let ana_person = person_of(&mut ana);
    let big = vec![7u8; refs::MAX_REVOCATIONS_BLOB + 1];
    let blob = git(&s.0, &["--git-dir", gd, "hash-object", "-w", "--stdin"], Some(&big));
    let tree =
        git(&s.0, &["--git-dir", gd, "mktree"], Some(format!("100644 blob {blob}\tbatch\n").as_bytes()));
    let commit = git(&s.0, &["--git-dir", gd, "commit-tree", tree.as_str(), "-m", "claudio"], None);
    git(&s.0, &["--git-dir", gd, "update-ref", &refs::revocations_ref(&project, &ana_person), &commit], None);

    let r = sync(&mut ana, &project);
    assert_eq!(r["revocations"], json!(0), "{r}");
    // Jose's ref is read and both its records refused; Mallory names no one in the project and the
    // blob is too large: neither is read
    assert_eq!(r["revocationsRefused"], json!(2), "{r}");
    assert_eq!(r["revocationsUnread"], json!(2), "{r}");
    // The next round reads no tip it read already: nothing is checked again
    let r = sync(&mut ana, &project);
    assert_eq!(r["revocationsRefused"], json!(0), "a refused record is checked once per tip: {r}");
    assert_eq!(r["revocationsUnread"], json!(2), "{r}");
    assert!(!revoked_here(&mut ana, &project, &a_id));
    assert!(live_peers(&mut ana, &project).contains(&a_id));
    create(&mut a, &project, "A after");
    until("A's new item counts on Ana's board", 10 * SECOND, || {
        titles(&mut ana, &project) == ["A after", "B before"]
    });
}

fn person_of_key(sk: &iroh::SecretKey) -> String {
    claudio_mesh::keys::pk_hex(&sk.public())
}

/// Carl's daemon stands in for 0.26.1: it is sent no revocation frame and keeps its sessions and
/// its refs rounds over a remote that holds the new namespace. It is the one it does not protect: it
/// admits the revoked B and counts B's new item, which it relays to Ana, who leaves it out.
#[test]
fn a_daemon_of_0_26_1_keeps_syncing_without_the_protection() {
    let Board { s, mut a, mut b, mut ana, project, b_id, .. } = board("rev-old", true);
    let mut carl = start_old(&s, "C");
    carl.create_person("Carl");
    let carl_person = person_of(&mut carl);
    let t = a.call("project.invite", json!({"project": project, "person": carl_person, "name": "Carl"}))
        ["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    carl.call("project.join", json!({"ticket": t}));
    let (a_id, carl_id) = (a.id(), carl.id());
    until("Carl in sessions with A and Ana", 15 * SECOND, || {
        let p = live_peers(&mut carl, &project);
        p.contains(&a_id) && p.contains(&ana.id())
    });
    let r = sync(&mut carl, &project);
    assert_eq!(r["pushed"], json!(true), "{r}");
    assert!(r.get("revocations").is_none_or(|v| v == &json!(0)), "{r}");

    b.stop();
    a.call("devices.revoke", json!({"device": b_id, "reason": "stolen"}));
    until("Ana holds the revocation", 10 * SECOND, || revoked_here(&mut ana, &project, &b_id));
    let r = sync(&mut a, &project);
    assert_eq!(r["revocationsPushed"], json!(true), "{r}");
    // Carl's sessions stay up: no frame it cannot read reached it
    std::thread::sleep(2 * SECOND);
    let p = live_peers(&mut carl, &project);
    assert!(p.contains(&a_id) && p.contains(&ana.id()), "{p:?}");
    create(&mut a, &project, "A after");
    until("A's item reaches Carl", 10 * SECOND, || {
        titles(&mut carl, &project).contains(&"A after".to_string())
    });
    // Its refs round over a remote with the namespace it never fetches
    let r = sync(&mut carl, &project);
    assert!(r["pushed"].is_boolean(), "{r}");
    assert!(!revoked_here(&mut carl, &project, &b_id), "Carl knows nothing of it");

    // What it does not get: B comes back, Carl admits it and counts its item, and relays it
    restart(&mut b);
    create(&mut b, &project, "B after");
    until("Carl admits B and counts its item", 15 * SECOND, || {
        titles(&mut carl, &project).contains(&"B after".to_string())
    });
    until("Ana holds B's new op, relayed by Carl", 10 * SECOND, || {
        verdicts(&mut ana, &project, &b_id).len() == 2
    });
    assert_eq!(
        verdicts(&mut ana, &project, &b_id)[1],
        ("B after".to_string(), "after-revocation".to_string())
    );
    assert!(!titles(&mut ana, &project).contains(&"B after".to_string()));
    assert!(!live_peers(&mut ana, &project).contains(&b_id));
    let _ = carl_id;
}

/// mesh-2 of the final review: Jose revoked B; later he enrols a new machine N and joins it to the
/// project. N's logs are empty when it first ticks, and it never saw B's log while B was Jose's: its
/// record gives B no head of its own (only A's, once A's record reached it), so B's earlier item
/// still counts on Ana's board and on N's.
#[test]
fn a_device_that_joined_after_the_revocation_cuts_nothing_of_the_history() {
    let Board { s, mut a, mut b, mut ana, project, b_id, jose } = board("rev-joined-late", false);
    b.stop();
    a.call("devices.revoke", json!({"device": b_id, "reason": "lost"}));
    until("Ana cuts B at A's head", 10 * SECOND, || cut_at(&ana, &project, &b_id) == Some(2));
    assert_eq!(titles(&mut ana, &project), ["B before"]);

    let mut n = start(&s, "M");
    enrol(&mut a, &mut n, json!({}));
    let n_id = n.id();
    let t = a.call("project.invite", json!({"project": project, "person": jose, "name": "Jose"}))["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    n.call("project.join", json!({"ticket": t}));
    until("Ana holds N's record", 20 * SECOND, || record_of(&ana, &project, &n_id, &b_id).is_some());
    let (_, head) = record_of(&ana, &project, &n_id, &b_id).unwrap();
    assert!(head.is_none() || head == Some(2), "N gives B no head of its own: {head:?}");
    assert_eq!(cut_at(&ana, &project, &b_id), Some(2));
    assert_eq!(
        verdicts(&mut ana, &project, &b_id),
        [("B before".to_string(), "effective".to_string())],
        "B's earlier item still counts"
    );
    assert_eq!(titles(&mut ana, &project), ["B before"]);
    until("N holds B's item, cut at A's head", 15 * SECOND, || {
        titles(&mut n, &project) == ["B before"] && cut_at(&n, &project, &b_id) == Some(2)
    });
    assert_eq!(hash(&mut n, &project), hash(&mut ana, &project));
}

/// mesh-1 of the final review, with a daemon of 0.26.1 in the project: A revokes B having held 2
/// of its ops. B comes back and writes on; Carl's daemon, which reads no revocation, admits it and
/// relays its item to A and Ana, who keep it and leave it out. Then Jose enrols a new device, so
/// A's list grows and A publishes again: its new record must carry the head that cut, never B's
/// whole log, or the thief's item counts on every board.
#[test]
fn a_republish_after_the_list_grows_never_reopens_what_was_shut() {
    let Board { s, mut a, mut b, mut ana, project, b_id, .. } = board("rev-republish", false);
    let mut carl = start_old(&s, "C");
    carl.create_person("Carl");
    let carl_person = person_of(&mut carl);
    let t = a.call("project.invite", json!({"project": project, "person": carl_person, "name": "Carl"}))
        ["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    carl.call("project.join", json!({"ticket": t}));
    let (a_id, ana_id) = (a.id(), ana.id());
    until("Carl in sessions with A and Ana", 15 * SECOND, || {
        let p = live_peers(&mut carl, &project);
        p.contains(&a_id) && p.contains(&ana_id)
    });

    b.stop();
    a.call("devices.revoke", json!({"device": b_id, "reason": "stolen"}));
    until("Ana cuts B at A's head", 10 * SECOND, || cut_at(&ana, &project, &b_id) == Some(2));
    let (first_len, first_head) = record_of(&ana, &project, &a_id, &b_id).unwrap();
    assert_eq!(first_head, Some(2));

    // The thief brings B back: Carl admits it and relays its item to A and Ana
    restart(&mut b);
    create(&mut b, &project, "B after");
    until("A and Ana hold B's new op, relayed by Carl", 20 * SECOND, || {
        verdicts(&mut a, &project, &b_id).len() == 2 && verdicts(&mut ana, &project, &b_id).len() == 2
    });
    b.stop();
    for n in [&mut a, &mut ana] {
        assert_eq!(titles(n, &project), ["B before"], "{}", n.name);
    }

    // Weeks later Jose enrols a new device: the list grows and A publishes again
    let mut n = start(&s, "M");
    enrol(&mut a, &mut n, json!({}));
    until("Ana holds A's new record", 20 * SECOND, || {
        record_of(&ana, &project, &a_id, &b_id).is_some_and(|(len, _)| len > first_len)
    });
    assert_eq!(record_of(&ana, &project, &a_id, &b_id).unwrap().1, Some(2), "A's new record keeps the cut");
    assert_eq!(cut_at(&ana, &project, &b_id), Some(2));
    assert_eq!(cut_at(&a, &project, &b_id), Some(2));
    for n in [&mut a, &mut ana] {
        assert_eq!(
            verdicts(n, &project, &b_id)[1],
            ("B after".to_string(), "after-revocation".to_string()),
            "{}",
            n.name
        );
        assert_eq!(titles(n, &project), ["B before"], "{}", n.name);
    }
    // Carl's sessions stayed up throughout: no frame it cannot read reached it
    let p = live_peers(&mut carl, &project);
    assert!(p.contains(&a_id) && p.contains(&ana_id), "{p:?}");
}
