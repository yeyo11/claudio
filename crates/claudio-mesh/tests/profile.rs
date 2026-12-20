//! The person's profile between two daemons on loopback, relays off, driven through the JSON-RPC
//! socket the way the core drives it: ops signed and sealed, synced only over the admitted session,
//! last writer wins per item, the loser shown, overrides and switches per device.
//!
//! Timings are printed as `TIMING <name> <ms>` (run with `--nocapture`); docs/mesh-profile.md
//! records them.

mod common;

use std::time::{Duration, Instant};

use common::*;
use serde_json::{Value, json};

const SECOND: Duration = Duration::from_secs(1);

fn timing(name: &str, d: Duration) {
    eprintln!("TIMING {name} {:.1}", ms(d));
}

fn files_under(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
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

/// A person on A, and B enrolled without the person key: B gets the profile key from A over their
/// session, as `identity.keys` for its vault.
fn pair(s: &Scratch) -> (Node, Node, String, String) {
    pair_with(s, ["127.0.0.1:0".into(), "127.0.0.1:0".into()])
}

/// A UDP port free now on loopback, for a daemon that must come back where the other expects it.
fn free_port() -> String {
    let sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    format!("127.0.0.1:{}", sock.local_addr().unwrap().port())
}

fn pair_with(s: &Scratch, binds: [String; 2]) -> (Node, Node, String, String) {
    let mut a = Node::start_with(s, "A", &["--bind", &binds[0], "--relay", "off"]);
    a.create_person("Jose");
    let mut b = Node::start_with(s, "B", &["--bind", &binds[1], "--relay", "off"]);
    enrol(&mut a, &mut b, json!({}));
    let (a_id, b_id) = (a.id(), b.id());
    wait_online(&mut a, &b_id);
    wait_online(&mut b, &a_id);
    // `identity.keys` says the keys changed; the core reads them with its capability
    let deadline = std::time::Instant::now() + 10 * SECOND;
    let keys = loop {
        b.events.wait("identity.keys", 10 * SECOND, |_| true);
        let keys = b.read_keys();
        if keys["profileKey"].is_string() || std::time::Instant::now() > deadline {
            break keys;
        }
    };
    assert!(keys["profileKey"].is_string(), "{keys}");
    assert!(keys["personWrapKey"].is_null(), "B was enrolled without the person key: {keys}");
    assert_eq!(keys["holdsPersonKey"], json!(false));
    assert_eq!(b.call("identity.status", json!({}))["holdsProfileKey"], json!(true));
    (a, b, a_id, b_id)
}

fn read_item(n: &mut Node, item: &str) -> Option<Value> {
    let r = n.call("profile.read", json!({}));
    r["items"].as_array().unwrap().iter().find(|i| i["item"] == json!(item)).cloned()
}

fn write(n: &mut Node, writes: Value) -> Value {
    n.call("profile.write", json!({"writes": writes}))
}

fn wait_changed(n: &mut Node, item: &str) -> Instant {
    n.events
        .wait("profile.changed", 10 * SECOND, |p| {
            p["items"].as_array().is_some_and(|i| i.contains(&json!(item)))
        })
        .1
}

#[test]
fn the_profile_travels_to_the_persons_other_device_sealed_on_disk() {
    let s = Scratch::new("profile-sync");
    let (mut a, mut b, a_id, b_id) = pair(&s);

    let t0 = Instant::now();
    let r = write(
        &mut a,
        json!([
            {"item": "settings:model", "value": "opus-unique-value"},
            {"item": "mcp:github", "value": {"type": "http", "url": "https://mcp.example/github"}},
        ]),
    );
    assert_eq!(r["written"].as_array().unwrap().len(), 2, "{r}");
    let at = wait_changed(&mut b, "settings:model");
    timing("profile_write_to_other_device", at - t0);
    let m = read_item(&mut b, "settings:model").unwrap();
    assert_eq!(m["value"], json!("opus-unique-value"));
    assert_eq!(m["source"], json!("shared"));
    assert_eq!(m["shared"]["device"], json!(a_id));
    assert_eq!(m["shared"]["origin"], json!("claudio"));
    assert_eq!(m["on"], json!(true));
    let first = m["shared"]["op"].as_str().unwrap().to_string();

    // B changes it after seeing A's (a terminal edit there): it wins, and there is no conflict
    a.events.clear();
    let r = write(
        &mut b,
        json!([{"item": "settings:model", "value": "sonnet-unique-value", "origin": "terminal", "base": first}]),
    );
    assert_eq!(r["written"].as_array().unwrap().len(), 1, "{r}");
    wait_changed(&mut a, "settings:model");
    let m = read_item(&mut a, "settings:model").unwrap();
    assert_eq!(m["value"], json!("sonnet-unique-value"));
    assert_eq!(m["shared"]["device"], json!(b_id));
    assert_eq!(m["shared"]["origin"], json!("terminal"));
    assert_eq!(m["shared"]["base"], json!(first));
    assert!(m["conflict"].is_null(), "{m}");

    // Writing back what is already there makes no op: the daemon's own no-echo guard
    let r = write(
        &mut a,
        json!([{"item": "settings:model", "value": "sonnet-unique-value", "origin": "applied"}]),
    );
    assert_eq!(r["unchanged"], json!(["settings:model"]), "{r}");

    // A removal travels too
    b.events.clear();
    write(&mut a, json!([{"item": "mcp:github", "remove": true}]));
    wait_changed(&mut b, "mcp:github");
    let g = read_item(&mut b, "mcp:github").unwrap();
    assert!(g["value"].is_null());
    assert_eq!(g["shared"]["removed"], json!(true));

    // Nothing in either data directory holds a value or the profile key
    let profile_key = b.profile_key.clone().unwrap();
    for n in [&a, &b] {
        for f in files_under(&n.data) {
            let text = String::from_utf8_lossy(&std::fs::read(&f).unwrap()).to_string();
            for secret in ["opus-unique-value", "sonnet-unique-value", "mcp.example", profile_key.as_str()] {
                assert!(!text.contains(secret), "{} holds {secret}", f.display());
            }
        }
    }

    // B restarted with the keys its vault kept reads the same profile, and still syncs
    b.restart();
    wait_online(&mut a, &b_id);
    assert_eq!(read_item(&mut b, "settings:model").unwrap()["value"], json!("sonnet-unique-value"));
    a.events.clear();
    write(&mut b, json!([{"item": "file:CLAUDE.md", "value": {"text": "# Me\n"}}]));
    wait_changed(&mut a, "file:CLAUDE.md");
    assert_eq!(read_item(&mut a, "file:CLAUDE.md").unwrap()["value"]["text"], json!("# Me\n"));
}

#[test]
fn writes_made_apart_converge_and_the_losing_one_is_shown() {
    let s = Scratch::new("profile-apart");
    // Both daemons stop in turn, so each must come back on the address the other holds
    let (mut a, mut b, a_id, b_id) = pair_with(&s, [free_port(), free_port()]);
    // Both change CLAUDE.md without seeing each other's change
    b.stop();
    write(&mut a, json!([{"item": "file:CLAUDE.md", "value": {"text": "from A"}}]));
    a.stop();
    b.restart();
    std::thread::sleep(Duration::from_millis(5));
    write(&mut b, json!([{"item": "file:CLAUDE.md", "value": {"text": "from B"}}]));
    let t0 = Instant::now();
    a.restart();
    wait_online(&mut a, &b_id);
    wait_changed(&mut a, "file:CLAUDE.md");
    wait_changed(&mut b, "file:CLAUDE.md");
    timing("profile_converged_after_reconnect", t0.elapsed());
    let on_a = read_item(&mut a, "file:CLAUDE.md").unwrap();
    let on_b = read_item(&mut b, "file:CLAUDE.md").unwrap();
    for m in [&on_a, &on_b] {
        assert_eq!(m["value"]["text"], json!("from B"), "{m}");
        assert_eq!(m["shared"]["device"], json!(b_id));
        assert_eq!(m["conflict"]["value"]["text"], json!("from A"), "{m}");
        assert_eq!(m["conflict"]["device"], json!(a_id));
    }
    assert_eq!(on_a["shared"]["op"], on_b["shared"]["op"]);
    assert_eq!(on_a["conflict"]["op"], on_b["conflict"]["op"]);
}

#[test]
fn switches_overrides_and_confirmations_belong_to_each_device() {
    let s = Scratch::new("profile-switches");
    let (mut a, mut b, _a_id, b_id) = pair(&s);
    let sw = a.call("profile.switches", json!({}));
    assert_eq!(
        sw,
        json!({"plugins": true, "mcpServers": true, "userFiles": true, "settings": true, "claudioSettings": true, "secrets": {}, "confirmed": {}})
    );

    // A secret is off until switched on, one by one
    let r = write(&mut a, json!([{"item": "secret:github-token", "value": "t0ken"}]));
    assert_eq!(r["refused"], json!([{"item": "secret:github-token", "reason": "switched-off"}]));
    let e = a.call_err("profile.setSwitches", json!({"secrets": {"settings:model": true}}));
    assert_eq!(reason(&e), "bad-params");
    a.call("profile.setSwitches", json!({"secrets": {"secret:github-token": true}}));
    let r = write(&mut a, json!([{"item": "secret:github-token", "value": "t0ken"}]));
    assert_eq!(r["written"].as_array().unwrap().len(), 1, "{r}");
    wait_changed(&mut b, "secret:github-token");
    // B holds it, switched off there until its person says otherwise
    assert_eq!(read_item(&mut b, "secret:github-token").unwrap()["on"], json!(false));

    // A path that differs on B is B's override; A keeps the shared value
    write(&mut a, json!([{"item": "mcp:fs", "value": {"command": "/usr/bin/fs"}}]));
    wait_changed(&mut b, "mcp:fs");
    a.events.clear();
    write(&mut b, json!([{"item": "mcp:fs", "value": {"command": "/opt/fs/bin/fs"}, "scope": "device"}]));
    wait_changed(&mut a, "mcp:fs");
    let on_a = read_item(&mut a, "mcp:fs").unwrap();
    assert_eq!(on_a["value"]["command"], json!("/usr/bin/fs"));
    assert_eq!(on_a["source"], json!("shared"));
    assert_eq!(on_a["overrides"][0]["forDevice"], json!(b_id));
    let on_b = read_item(&mut b, "mcp:fs").unwrap();
    assert_eq!(on_b["value"]["command"], json!("/opt/fs/bin/fs"));
    assert_eq!(on_b["source"], json!("override"));

    // A kind switched off on B: B neither writes it; A is not affected
    b.call("profile.setSwitches", json!({"plugins": false}));
    let r = write(&mut b, json!([{"item": "plugin:x@m", "value": {"version": "1", "enabled": true}}]));
    assert_eq!(r["refused"][0]["reason"], json!("switched-off"));
    write(&mut a, json!([{"item": "plugin:x@m", "value": {"version": "1", "enabled": true}}]));
    wait_changed(&mut b, "plugin:x@m");
    assert_eq!(read_item(&mut b, "plugin:x@m").unwrap()["on"], json!(false));
    assert_eq!(read_item(&mut a, "plugin:x@m").unwrap()["on"], json!(true));

    // A guard value is confirmed on each device by its person, and the confirmation stays there
    write(&mut a, json!([{"item": "settings:hooks", "value": {"Stop": []}}]));
    wait_changed(&mut b, "settings:hooks");
    let op = read_item(&mut b, "settings:hooks").unwrap()["shared"]["op"].clone();
    let sw = b.call("profile.confirm", json!({"item": "settings:hooks", "op": op}));
    assert_eq!(sw["confirmed"]["settings:hooks"], op);
    assert_eq!(a.call("profile.switches", json!({}))["confirmed"], json!({}));
    b.restart();
    assert_eq!(b.call("profile.switches", json!({}))["confirmed"]["settings:hooks"], op);
    assert_eq!(b.call("profile.switches", json!({}))["plugins"], json!(false));
    let sw = b.call("profile.confirm", json!({"item": "settings:hooks", "op": null}));
    assert_eq!(sw["confirmed"], json!({}));
}

#[test]
fn a_device_not_enrolled_has_no_profile() {
    let s = Scratch::new("profile-none");
    let mut a = Node::start(&s, "A");
    let e = a.call_err("profile.read", json!({}));
    assert_eq!(reason(&e), "locked");
    a.create_person("Jose");
    assert_eq!(a.call("identity.status", json!({}))["holdsProfileKey"], json!(true));
    assert_eq!(a.call("profile.read", json!({}))["items"], json!([]));
    let e = a.call_err("profile.write", json!({"writes": [{"item": "settings:x", "colour": 1}]}));
    assert_eq!(reason(&e), "bad-params", "{e}");
    let r = write(&mut a, json!([{"item": "settings:x"}, {"item": "../etc:x", "value": 1}]));
    assert_eq!(r["refused"].as_array().unwrap().len(), 2, "{r}");
}

/// Decision 1.8 A: what the person chose in step 2 of approving a device becomes the new device's
/// first switches; a device approved without a choice starts with the defaults.
#[test]
fn the_approvers_choice_becomes_the_new_devices_switches() {
    let s = Scratch::new("profile-takes");
    let mut a = Node::start_with(&s, "A", &["--bind", "127.0.0.1:0", "--relay", "off"]);
    a.create_person("Jose");
    let mut b = Node::start_with(&s, "B", &["--bind", "127.0.0.1:0", "--relay", "off"]);
    let takes = json!({"plugins": false, "mcpServers": true, "userFiles": false, "settings": true, "claudioSettings": false});
    enrol(&mut a, &mut b, json!({"takes": takes}));
    let sw = b.call("profile.switches", json!({}));
    assert_eq!(
        (&sw["plugins"], &sw["mcpServers"], &sw["userFiles"], &sw["settings"], &sw["claudioSettings"]),
        (&json!(false), &json!(true), &json!(false), &json!(true), &json!(false)),
        "{sw}"
    );
    assert_eq!(sw["secrets"], json!({}), "secrets stay off, one by one on the device");
    // Kept across a restart: they are the device's own switches now
    b.restart();
    assert_eq!(b.call("profile.switches", json!({}))["plugins"], json!(false));
    // The approver's own switches are untouched
    assert_eq!(a.call("profile.switches", json!({}))["plugins"], json!(true));

    let mut c = Node::start_with(&s, "C", &["--bind", "127.0.0.1:0", "--relay", "off"]);
    enrol(&mut a, &mut c, json!({}));
    let sw = c.call("profile.switches", json!({}));
    assert_eq!((&sw["plugins"], &sw["claudioSettings"]), (&json!(true), &json!(true)), "{sw}");

    // A choice of the wrong shape is refused before any code is checked
    let mut d = Node::start_with(&s, "D", &["--bind", "127.0.0.1:0", "--relay", "off"]);
    let qr = a.qr();
    a.call("devices.enrolOpen", json!({}));
    let start = d.call("devices.enrolStart", json!({"qr": qr, "deviceName": "D"}));
    let bad = a.call_err(
        "devices.enrolApprove",
        json!({"device": start["deviceId"], "code": start["code"], "takes": {"plugins": false}}),
    );
    assert_eq!(reason(&bad), "bad-params");
}

/// A device's kind, as its core said it, reaches the person's other devices with its status, and
/// stays known while the device is off.
#[test]
fn a_devices_kind_reaches_the_others_and_outlives_its_session() {
    let s = Scratch::new("presence-kind");
    let (mut a, mut b, a_id, b_id) = pair(&s);
    let kind_of = |n: &mut Node, device: &str| -> Value {
        let list = n.call("presence.list", json!({}));
        list["devices"].as_array().unwrap().iter().find(|d| d["device"] == json!(device)).unwrap()["kind"]
            .clone()
    };
    assert!(kind_of(&mut b, &a_id).is_null(), "A has not said");
    let bad = a.call_err("presence.setKind", json!({"kind": "toaster"}));
    assert_eq!(reason(&bad), "bad-params");
    a.call("presence.setKind", json!({"kind": "laptop"}));
    let deadline = Instant::now() + 10 * SECOND;
    while kind_of(&mut b, &a_id) != json!("laptop") {
        assert!(Instant::now() < deadline, "A's kind never reached B");
        std::thread::sleep(Duration::from_millis(50));
    }
    // B never said: A shows none
    assert!(kind_of(&mut a, &b_id).is_null());
    // A goes off; B still draws it as a laptop, across B's own restart too
    a.stop();
    b.events.wait("presence.offline", 10 * SECOND, |p| p["device"] == json!(a_id));
    assert_eq!(kind_of(&mut b, &a_id), json!("laptop"));
    b.restart();
    assert_eq!(kind_of(&mut b, &a_id), json!("laptop"));
}
