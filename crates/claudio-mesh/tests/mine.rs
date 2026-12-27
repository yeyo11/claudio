//! The "My devices" space between real daemons on loopback, relays off, driven through the JSON-RPC
//! socket as the core drives it (docs/plans/my-devices-channel.md, W1): Jose on two or three
//! devices, Ana on one, sharing a project. A post reaches Jose's other devices and never a byte of
//! it reaches Ana's; a device that was off catches up through a third, in pages; a revoked device
//! is refused, and what a device unaware of the revocation relays is left out by the one that
//! knows; a daemon without the space gets no frame of it and keeps its session.

mod common;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use common::*;
use serde_json::{Value, json};

const SECOND: Duration = Duration::from_secs(1);
const SHARE_KEY: &str = "github.com/acme/board";

/// Every daemon of this file starts under this lock: one test starts a daemon without the space
/// through the environment, which the others must not inherit.
static SPAWN: Mutex<()> = Mutex::new(());

fn start(s: &Scratch, name: &str, bind: &str) -> Node {
    let _g = SPAWN.lock().unwrap_or_else(|e| e.into_inner());
    Node::start_with(s, name, &["--bind", bind, "--relay", "off", "--git-sync-ms", "off"])
}

/// A daemon that stands in for one of before the space: it neither announces nor reads it.
fn start_without_space(s: &Scratch, name: &str) -> Node {
    let _g = SPAWN.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: every daemon of this test binary starts under `SPAWN`, and nothing else here reads
    // the environment while it is held
    unsafe { std::env::set_var("CLAUDIO_MESH_NO_SPACE", "1") };
    let n = Node::start_with(s, name, &["--bind", "127.0.0.1:0", "--relay", "off", "--git-sync-ms", "off"]);
    unsafe { std::env::remove_var("CLAUDIO_MESH_NO_SPACE") };
    n
}

fn restart(n: &mut Node) {
    let _g = SPAWN.lock().unwrap_or_else(|e| e.into_inner());
    n.restart();
}

fn free_port() -> String {
    let sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    format!("127.0.0.1:{}", sock.local_addr().unwrap().port())
}

fn until(what: &str, timeout: Duration, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !cond() {
        assert!(Instant::now() < deadline, "{what}: not within {timeout:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Enrols `new` from `approver` and waits until both see each other and `new` holds the profile
/// key, which the space key comes from.
fn add_device(approver: &mut Node, new: &mut Node) {
    enrol(approver, new, json!({}));
    let (a_id, n_id) = (approver.id(), new.id());
    wait_online(approver, &n_id);
    wait_online(new, &a_id);
    until("the profile key reaches the new device", 10 * SECOND, || {
        new.read_keys()["profileKey"].is_string()
    });
}

fn post(n: &mut Node, text: &str) -> Value {
    n.call(
        "mine.append",
        json!({"shareKey": SHARE_KEY, "chat": "chat-1", "payload": {"kind": "post", "text": text}}),
    )
}

fn read_all(n: &mut Node) -> Value {
    let mut after = serde_json::Map::new();
    let mut ops = Vec::new();
    let mut last;
    loop {
        last = n.call("mine.read", json!({"shareKey": SHARE_KEY, "after": after, "limit": 2000}));
        ops.extend(last["ops"].as_array().unwrap().iter().cloned());
        after = last["cursor"].as_object().unwrap().clone();
        if last["more"] != json!(true) {
            break;
        }
    }
    last["ops"] = json!(ops);
    last
}

fn texts(n: &mut Node) -> Vec<String> {
    read_all(n)["ops"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["payload"]["text"].as_str().unwrap().to_string())
        .collect()
}

fn files_under(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd {
        let p = e.unwrap().path();
        if p.is_dir() {
            out.extend(files_under(&p));
        } else {
            out.push(p);
        }
    }
    out
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}

fn person_of(n: &mut Node) -> String {
    n.call("identity.status", json!({}))["person"].as_str().unwrap().to_string()
}

#[test]
fn a_post_reaches_my_other_device_and_no_byte_of_it_reaches_another_person() {
    let s = Scratch::new("mine-post");
    let mut j1 = start(&s, "J1", "127.0.0.1:0");
    j1.create_person("Jose");
    let mut j2 = start(&s, "J2", "127.0.0.1:0");
    add_device(&mut j1, &mut j2);
    let mut ana = start(&s, "A", "127.0.0.1:0");
    ana.create_person("Ana");
    let (j1_id, j2_id) = (j1.id(), j2.id());

    // Jose and Ana share a project, with a live session between their daemons
    let project =
        j1.call("project.create", json!({"name": "Board"}))["project"].as_str().unwrap().to_string();
    let ana_person = person_of(&mut ana);
    let t = j1.call(
        "project.invite",
        json!({"project": project, "person": ana_person, "name": "Ana", "role": "member"}),
    )["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    ana.call("project.join", json!({"ticket": t}));
    until("Jose and Ana are in a live session", 10 * SECOND, || {
        !ana.call("project.syncStatus", json!({"project": project}))["live"].as_array().unwrap().is_empty()
    });
    j1.call("project.append", json!({"project": project, "ops": [{"type": "post", "text": "for-everyone"}]}));
    until("Ana reads the project's post", 10 * SECOND, || {
        ana.call("project.state", json!({"project": project}))["channel"].as_array().unwrap().len() == 1
    });

    // One scope for the repository on both devices, and neither sees its name
    let scope = j1.call("mine.status", json!({"shareKey": SHARE_KEY}))["scope"].as_str().unwrap().to_string();
    assert_eq!(j2.call("mine.status", json!({"shareKey": SHARE_KEY}))["scope"], json!(scope));
    until("each device announced the space to the other", 10 * SECOND, || {
        let st = j1.call("mine.status", json!({}));
        st["peers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["device"] == json!(j2_id) && p["space"] == json!(true))
    });

    j2.events.clear();
    let t0 = Instant::now();
    let secret = "only-for-my-devices-7f3a";
    let out = post(&mut j1, secret);
    assert_eq!((out["scope"].as_str(), out["seq"].as_u64()), (Some(scope.as_str()), Some(1)));
    // The op as the plan's protocol table has it (§4.6): `at` nested, the payload one JSON object
    assert!(out["at"]["atMs"].as_u64().unwrap() > 0 && out["at"]["c"].is_u64(), "{out}");
    assert_eq!(
        (out["chat"].as_str(), &out["payload"]),
        (Some("chat-1"), &json!({"kind": "post", "text": secret}))
    );
    let refused = j1.call_err("mine.append", json!({"scope": scope, "payload": "{\"kind\":\"post\"}"}));
    assert_eq!(refused["data"]["reason"], json!("bad-params"), "{refused}");
    // presence.list says which of my devices announced the space
    until("J2 announces the space in J1's presence", 10 * SECOND, || {
        j1.call("presence.list", json!({}))["devices"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["device"] == json!(j2_id) && d["mine"] == json!(2))
    });
    let (ev, at) = j2.events.wait("mine.changed", 10 * SECOND, |p| p["scope"] == json!(scope));
    eprintln!("TIMING mine_post_to_other_device {:.1}", ms(at - t0));
    assert_eq!(ev["devices"], json!([j1_id]));
    let r = read_all(&mut j2);
    let op = &r["ops"][0];
    assert_eq!(op["payload"], json!({"kind": "post", "text": secret}));
    assert_eq!(
        (op["device"].as_str(), op["chat"].as_str(), op["seq"].as_u64()),
        (Some(j1_id.as_str()), Some("chat-1"), Some(1))
    );
    assert_eq!(op["op"], out["op"]);
    assert_eq!(op["at"], out["at"]);
    assert_eq!(op["scope"], json!(scope));
    assert_eq!(r["cursor"][&j1_id], json!(1));
    assert_eq!(r["floors"][&j1_id], json!(1));
    let st = j2.call("mine.status", json!({"scope": scope}));
    assert_eq!((st["version"].clone(), st["scope"].clone()), (json!(2), json!(scope)), "{st}");
    assert_eq!(st["scopes"][0]["authors"], json!([{"device": j1_id, "floor": 1, "head": 1, "ops": 1}]));
    assert_eq!(st["scopes"][0]["catchingUp"], json!([]));
    // Read again from the cursor: nothing new
    let again = j2.call("mine.read", json!({"scope": scope, "after": r["cursor"]}));
    assert_eq!(again["ops"], json!([]));

    // A signal reaches Jose's other device, and is never logged
    j2.events.clear();
    let sent = j1.call("mine.signal", json!({"scope": scope, "payload": "{\"chats\":[]}"}));
    assert_eq!(sent["devices"], json!([j2_id]));
    let (sig, _) = j2.events.wait("mine.signal", 5 * SECOND, |p| p["scope"] == json!(scope));
    assert_eq!((sig["device"].as_str(), sig["deviceName"].as_str()), (Some(j1_id.as_str()), Some("J1")));
    assert_eq!(texts(&mut j2), [secret]);

    // A reply from J2 comes back to J1
    j1.events.clear();
    j2.call(
        "mine.append",
        json!({"scope": scope, "payload": {"kind": "reply", "to": out["op"], "text": "seen"}}),
    );
    j1.events.wait("mine.changed", 10 * SECOND, |p| p["devices"] == json!([j2_id]));
    assert_eq!(texts(&mut j1), [secret, "seen"]);

    // No frame of the space reached Ana's daemon, and no byte of it is in her data directory or
    // her copy of the project's log
    std::thread::sleep(SECOND);
    let st = ana.call("mine.status", json!({}));
    assert_eq!(st["framesReceived"], json!(0), "{st}");
    assert_eq!(st["scopes"], json!([]));
    let j1_log = std::fs::read(j1.data.join("mine").join(&scope).join(format!("{j1_id}.log"))).unwrap();
    assert!(j1_log.len() > 200);
    // A slice of the sealed payload and the signature, as they travel
    let sealed_part = &j1_log[j1_log.len() - 120..j1_log.len() - 80];
    let scope_raw = hex::decode(&scope).unwrap();
    let ana_files = files_under(&ana.data);
    assert!(ana_files.iter().any(|f| f.to_string_lossy().contains("projects")), "Ana holds the project");
    for f in &ana_files {
        // A temporary file the writer renamed meanwhile is read as its final name next time
        let Ok(bytes) = std::fs::read(f) else { continue };
        for (what, needle) in [
            ("the text", secret.as_bytes()),
            ("the scope", scope.as_bytes()),
            ("the scope's bytes", &scope_raw[..]),
            ("the sealed op", sealed_part),
            ("the op's hash", out["op"].as_str().unwrap().as_bytes()),
        ] {
            assert!(!contains(&bytes, needle), "{what} is in {}", f.display());
        }
    }
    // Jose's own devices hold it sealed: no plaintext on their disks either
    for f in files_under(&j2.data).iter().chain(files_under(&j1.data).iter()) {
        let Ok(bytes) = std::fs::read(f) else { continue };
        assert!(!contains(&bytes, secret.as_bytes()), "{}", f.display());
    }
    // Ana's daemon has the space; she just is not one of Jose's devices
    assert_eq!(ana.call("mine.status", json!({}))["enabled"], json!(true));
}

#[test]
fn a_device_that_was_off_catches_up_through_a_third_in_pages_and_resumes_after_a_dropped_session() {
    let s = Scratch::new("mine-catchup");
    let ports = [free_port(), free_port(), free_port()];
    let mut j1 = start(&s, "J1", &ports[0]);
    j1.create_person("Jose");
    let mut j2 = start(&s, "J2", &ports[1]);
    add_device(&mut j1, &mut j2);
    let mut j3 = start(&s, "J3", &ports[2]);
    add_device(&mut j1, &mut j3);
    let (j1_id, j2_id, j3_id) = (j1.id(), j2.id(), j3.id());
    wait_online(&mut j2, &j3_id);
    let scope = j1.call("mine.status", json!({"shareKey": SHARE_KEY}))["scope"].as_str().unwrap().to_string();
    until("J1 sees both devices with the space", 10 * SECOND, || {
        let st = j1.call("mine.status", json!({}));
        st["peers"].as_array().unwrap().iter().filter(|p| p["space"] == json!(true)).count() == 2
    });

    // J3 holds the first 300, then goes off
    for i in 0..300 {
        post(&mut j1, &format!("p{i}"));
    }
    until("J3 holds the first 300", 20 * SECOND, || read_all(&mut j3)["cursor"][&j1_id] == json!(300));
    j3.stop();
    // J1 writes 1,500 more while J3 is off; J2 takes them live; then J1 goes off too
    let t0 = Instant::now();
    for i in 300..1800 {
        post(&mut j1, &format!("p{i}"));
    }
    eprintln!("TIMING mine_1500_appends {:.1}", ms(t0.elapsed()));
    until("J2 holds all 1,800", 30 * SECOND, || read_all(&mut j2)["cursor"][&j1_id] == json!(1800));
    j1.stop();

    // J3 comes back: only J2 is there, and it serves J1's ops a page at a time from J3's own head
    j3.events.clear();
    let t0 = Instant::now();
    restart(&mut j3);
    wait_online(&mut j3, &j2_id);
    // Drop the session once the first page has landed: the catch-up resumes from J3's head
    j3.events.wait("mine.changed", 20 * SECOND, |p| p["scope"] == json!(scope) && p["from"] == json!(j2_id));
    let mid = j3.call("mine.status", json!({}));
    let held_mid = mid["scopes"][0]["ops"].as_u64().unwrap();
    eprintln!("mine catch-up: J3 held {held_mid} ops when J2's session was dropped");
    j2.kill();
    restart(&mut j2);
    until("J3 holds all 1,800 through J2", 60 * SECOND, || {
        read_all(&mut j3)["cursor"][&j1_id] == json!(1800)
    });
    eprintln!("TIMING mine_catch_up_1500_through_a_third {:.1}", ms(t0.elapsed()));
    let all = texts(&mut j3);
    assert_eq!(all.len(), 1800);
    assert_eq!((all[0].as_str(), all[1799].as_str()), ("p0", "p1799"));
    // J1 never served it: it was off the whole time
    assert!(!online(&mut j3, &j1_id));
    let st = j3.call("mine.status", json!({}));
    assert_eq!(st["scopes"][0]["ops"], json!(1800));
    assert_eq!(st["scopes"][0]["authors"][0]["floor"], json!(1));
}

#[test]
fn a_revoked_device_is_refused_and_a_relay_unaware_of_it_is_left_out_by_the_device_that_knows() {
    let s = Scratch::new("mine-revoked");
    let ports = [free_port(), free_port(), free_port()];
    let mut j1 = start(&s, "J1", &ports[0]);
    j1.create_person("Jose");
    let mut j2 = start(&s, "J2", &ports[1]);
    add_device(&mut j1, &mut j2);
    let mut j3 = start(&s, "J3", &ports[2]);
    add_device(&mut j1, &mut j3);
    let (j1_id, j2_id, j3_id) = (j1.id(), j2.id(), j3.id());
    wait_online(&mut j2, &j3_id);
    wait_online(&mut j3, &j2_id);
    until("every device has the space", 10 * SECOND, || {
        let st = j1.call("mine.status", json!({}));
        st["peers"].as_array().unwrap().iter().filter(|p| p["space"] == json!(true)).count() == 2
    });
    post(&mut j1, "before");
    until("J3 holds J1's first post", 10 * SECOND, || texts(&mut j3) == ["before"]);

    // J2 and J3 go off; J1 revokes J3 and writes, alone; then J1 goes off too
    j3.stop();
    j2.stop();
    j1.call("devices.revoke", json!({"device": j3_id, "reason": "lost"}));
    post(&mut j1, "after-revocation");
    j1.stop();

    // J2 and J3 come back, neither aware: J3 writes, and J2 takes it as any device's
    restart(&mut j2);
    restart(&mut j3);
    wait_online(&mut j2, &j3_id);
    until("J3 has the space on J2", 10 * SECOND, || {
        let st = j2.call("mine.status", json!({}));
        st["peers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["device"] == json!(j3_id) && p["space"] == json!(true))
    });
    post(&mut j3, "from-the-revoked-device");
    until("J2, unaware, shows J3's post", 10 * SECOND, || {
        texts(&mut j2).contains(&"from-the-revoked-device".into())
    });

    // J1 comes back. J2 offers J3's op; J1 knows of the revocation and does not take it (L3 of the
    // 2026-12-27 review: a stolen device must not fill every device's disk with ops nobody reads)
    j1.events.clear();
    restart(&mut j1);
    wait_online(&mut j1, &j2_id);
    post(&mut j2, "from-j2-after");
    until("J1 caught up with J2", 20 * SECOND, || texts(&mut j1).contains(&"from-j2-after".into()));
    std::thread::sleep(2 * SECOND);
    let st = j1.call("mine.status", json!({}));
    let j3_on_j1: u64 = st["scopes"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|s| s["authors"].as_array().unwrap().iter())
        .filter(|a| a["device"] == json!(j3_id))
        .map(|a| a["ops"].as_u64().unwrap())
        .sum();
    assert_eq!(j3_on_j1, 0, "J1 took an op the revoked device wrote: {st}");
    let r = read_all(&mut j1);
    let shown: Vec<&str> =
        r["ops"].as_array().unwrap().iter().map(|o| o["payload"]["text"].as_str().unwrap()).collect();
    assert_eq!(shown, ["before", "after-revocation", "from-j2-after"]);
    assert_eq!(r["hidden"], json!([]));

    // J2 learns of the revocation from J1: it closes J3's session and leaves the op it took, when
    // unaware, out of reads
    until("J2 learns of the revocation", 10 * SECOND, || !online(&mut j2, &j3_id));
    until("J2 leaves the op out", 10 * SECOND, || {
        let r = read_all(&mut j2);
        r["hidden"] == json!([{"device": j3_id, "ops": 1}])
    });
    assert_eq!(texts(&mut j2), ["before", "after-revocation", "from-j2-after"]);

    // The revoked device is refused, and gets nothing new
    std::thread::sleep(3 * SECOND);
    assert!(!online(&mut j1, &j3_id));
    assert!(!online(&mut j2, &j3_id));
    let held = j3.call("mine.status", json!({}));
    let j1_on_j3 = held["scopes"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|s| s["authors"].as_array().unwrap().iter())
        .find(|a| a["device"] == json!(j1_id))
        .map(|a| a["head"].as_u64().unwrap());
    assert_eq!(j1_on_j3, Some(1), "J3 never got J1's post after the revocation: {held}");
}

#[test]
fn a_peer_without_the_space_gets_no_frame_and_its_session_stays_up() {
    let s = Scratch::new("mine-skew");
    let mut j1 = start(&s, "J1", "127.0.0.1:0");
    j1.create_person("Jose");
    let mut old = start_without_space(&s, "OLD");
    add_device(&mut j1, &mut old);
    let old_id = old.id();
    let mut j2 = start(&s, "J2", "127.0.0.1:0");
    add_device(&mut j1, &mut j2);
    let j2_id = j2.id();
    until("J2 has the space on J1", 10 * SECOND, || {
        let st = j1.call("mine.status", json!({}));
        st["peers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["device"] == json!(j2_id) && p["space"] == json!(true))
    });
    let st = j1.call("mine.status", json!({}));
    let old_peer =
        st["peers"].as_array().unwrap().iter().find(|p| p["device"] == json!(old_id)).unwrap().clone();
    assert_eq!((old_peer["online"].clone(), old_peer["space"].clone()), (json!(true), json!(false)));

    j1.events.clear();
    old.events.clear();
    for i in 0..20 {
        post(&mut j1, &format!("p{i}"));
    }
    j1.call("mine.signal", json!({"shareKey": SHARE_KEY, "payload": "x"}));
    until("J2 holds the posts", 10 * SECOND, || texts(&mut j2).len() == 20);
    std::thread::sleep(2 * SECOND);
    // The old daemon got no frame of the space, and its session never dropped
    let st = old.call("mine.status", json!({}));
    assert_eq!((st["enabled"].clone(), st["framesReceived"].clone()), (json!(false), json!(0)), "{st}");
    // The same shape as a daemon with the space (plan §4.6), and nothing in it
    assert_eq!(
        (st["version"].clone(), st["scopes"].clone(), st["peers"].clone()),
        (json!(null), json!([]), json!([]))
    );
    let e = old.call_err("mine.read", json!({"shareKey": SHARE_KEY}));
    assert_eq!(reason(&e), "no-space");
    assert!(online(&mut j1, &old_id) && online(&mut old, &j1.id()));
    let drops: Vec<Value> = j1
        .events
        .drain(Duration::from_millis(100))
        .into_iter()
        .filter(|v| v["method"] == json!("presence.offline") && v["params"]["device"] == json!(old_id))
        .collect();
    assert!(drops.is_empty(), "{drops:?}");
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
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

fn forks(n: &mut Node) -> Vec<Value> {
    n.call("mine.status", json!({}))["scopes"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|s| s["forks"].as_array().cloned().unwrap_or_default())
        .collect()
}

/// Review M1 and the owner's ruling 4: a device restored from a backup wrote at once and signed a
/// second op at a seq it had already used, and the others dropped every later post of it. Now it
/// holds its writes until it has caught up with another of the person's devices, and then goes on
/// from the ops it had lost.
#[test]
fn a_device_restored_from_a_backup_holds_its_writes_until_it_caught_up_with_another() {
    let s = Scratch::new("mine-restore");
    let ports = [free_port(), free_port()];
    let mut j1 = start(&s, "J1", &ports[0]);
    j1.create_person("Jose");
    let mut j2 = start(&s, "J2", &ports[1]);
    add_device(&mut j1, &mut j2);
    until("J1 sees J2 with the space", 10 * SECOND, || {
        let st = j1.call("mine.status", json!({}));
        st["peers"].as_array().unwrap().iter().any(|p| p["space"] == json!(true))
    });
    assert_eq!(j1.call("mine.status", json!({}))["held"], json!(false));
    post(&mut j1, "p1");
    until("J2 holds p1", 10 * SECOND, || texts(&mut j2) == ["p1"]);
    j1.stop();
    let backup = s.0.join("J1-mine-backup");
    copy_dir(&j1.data.join("mine"), &backup);
    restart(&mut j1);
    until("J1 caught up with J2 after a plain restart", 20 * SECOND, || {
        j1.call("mine.status", json!({}))["held"] == json!(false)
    });
    post(&mut j1, "p2");
    post(&mut j1, "p3");
    until("J2 holds p3", 10 * SECOND, || texts(&mut j2).len() == 3);

    // J1's disk comes back from the backup while J2 is off
    j2.stop();
    j1.stop();
    std::fs::remove_dir_all(j1.data.join("mine")).unwrap();
    copy_dir(&backup, &j1.data.join("mine"));
    restart(&mut j1);
    let st = j1.call("mine.status", json!({}));
    assert_eq!(st["held"], json!(true), "{st}");
    let e = j1.call_err(
        "mine.append",
        json!({"shareKey": SHARE_KEY, "chat": "chat-1", "payload": {"kind": "post", "text": "too-soon"}}),
    );
    assert_eq!(e["data"]["reason"], json!("held"), "{e}");

    // J2 comes back: J1 takes the ops it lost from it, then writes again from there
    j1.events.clear();
    restart(&mut j2);
    until("J1 caught up with J2", 30 * SECOND, || j1.call("mine.status", json!({}))["held"] == json!(false));
    j1.events.wait("mine.held", 10 * SECOND, |p| p["held"] == json!(false));
    assert_eq!(texts(&mut j1), ["p1", "p2", "p3"]);
    let out = post(&mut j1, "p4");
    assert_eq!(out["seq"], json!(4));
    until("J2 holds p4", 10 * SECOND, || texts(&mut j2) == ["p1", "p2", "p3", "p4"]);
    assert!(forks(&mut j1).is_empty() && forks(&mut j2).is_empty());
}

/// Review H1: a page of `mine.read` was cut by count only, so a catch-up over long posts made one
/// answer line larger than the core's 8 MiB limit, and the core dropped its socket on every fold.
#[test]
fn a_read_of_three_hundred_long_posts_comes_in_lines_the_core_can_take() {
    let s = Scratch::new("mine-long");
    let mut j1 = start(&s, "J1", "127.0.0.1:0");
    j1.create_person("Jose");
    let long = "z".repeat(32 << 10);
    for i in 0..300 {
        post(&mut j1, &format!("{i:03}{long}"));
    }
    let mut after = json!({});
    let mut got = 0;
    let mut pages = 0;
    loop {
        let r = j1.call("mine.read", json!({"shareKey": SHARE_KEY, "after": after, "limit": 512}));
        let line = serde_json::to_vec(&r).unwrap().len();
        assert!(line < 6 << 20, "an answer of {line} bytes");
        got += r["ops"].as_array().unwrap().len();
        pages += 1;
        after = r["cursor"].clone();
        if r["more"] != json!(true) {
            break;
        }
    }
    assert_eq!(got, 300);
    assert!(pages >= 3, "{pages} pages");
}
