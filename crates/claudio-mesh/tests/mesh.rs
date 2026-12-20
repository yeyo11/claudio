//! Two and three daemons on loopback, relays off: enrolment, presence, revocation, admission and
//! recovery, driven through the JSON-RPC socket the way the core drives them.
//!
//! Timings are printed as `TIMING <name> <ms>` (run with `--nocapture`); docs/mesh-daemon.md
//! records them.

mod common;

use std::time::{Duration, Instant};

use claudio_mesh::daemon::MAX_UNADMITTED;
use claudio_mesh::keys::{DeviceCert, pk_from_hex, sk_from_hex};
use claudio_mesh::wire::{Ctl, DEVICE_ALPN, close, read_frame, write_frame};
use common::*;
use iroh::endpoint::presets;
use iroh::{Endpoint, EndpointAddr, RelayMode, SecretKey};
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

/// Polls until `check` holds; for state that more than one event may change.
fn eventually(timeout: Duration, mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !check() {
        assert!(Instant::now() < deadline, "not true within {timeout:?}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn device_names(n: &mut Node) -> Vec<(String, bool)> {
    let list = n.call("devices.list", json!({}));
    let mut v: Vec<(String, bool)> = list["devices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| (d["name"].as_str().unwrap().to_string(), d["revoked"].is_null()))
        .collect();
    v.sort();
    v
}

#[test]
fn two_devices_enrol_by_code_and_see_each_other() {
    let s = Scratch::new("enrol");
    let mut a = Node::start(&s, "A");
    assert_eq!(a.call("identity.status", json!({}))["state"], json!("new"));
    let created = a.create_person("Jose");
    assert_eq!(created["state"], json!("enrolled"));
    assert_eq!(created["holdsPersonKey"], json!(true));
    let a_id = a.id();
    let qr = a.qr();
    assert!(qr.starts_with(&format!("claudio-mesh:v1:{a_id};a=127.0.0.1:")), "{qr}");
    a.call("devices.enrolOpen", json!({}));

    let mut b = Node::start(&s, "B");
    let t0 = Instant::now();
    let start = b.call("devices.enrolStart", json!({"qr": qr, "deviceName": "B"}));
    b.read_keys();
    let b_id = start["deviceId"].as_str().unwrap().to_string();
    let code = start["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 6);
    let st = b.call("identity.status", json!({}));
    assert_eq!(st["state"], json!("enrolling"));
    assert_eq!(st["enrol"]["code"], json!(code));

    let (req, _) = a.events.wait("enrol.request", 5 * SECOND, |p| p["device"] == json!(b_id));
    assert_eq!(req["name"], json!("B"));
    // The approving side never shows the code: the person types the one the new device shows
    assert!(req.get("code").is_none(), "{req}");
    let pending = a.call("devices.enrolPending", json!({}));
    assert_eq!(pending["requests"].as_array().unwrap().len(), 1);
    assert!(pending["requests"][0].get("code").is_none(), "{pending}");
    // Pressing Approve is not enough: the code typed must be the one B shows
    let wrong = if code == "000000" { "000001" } else { "000000" };
    let e = a.call_err("devices.enrolApprove", json!({"device": b_id, "code": wrong}));
    assert_eq!(reason(&e), "wrong-code");
    // Before approval B is no device of Jose's
    assert!(!online(&mut a, &b_id));

    let approved = a.call("devices.enrolApprove", json!({"device": b_id, "code": code}));
    assert_eq!(approved["name"], json!("B"));
    let (done, done_at) = b.events.wait("enrol.completed", 5 * SECOND, |_| true);
    assert_eq!(done["holdsPersonKey"], json!(false));
    timing("enrol_request_to_certificate", done_at - t0);
    let b_on_a = wait_online(&mut a, &b_id);
    let a_on_b = wait_online(&mut b, &a_id);
    timing("enrol_certificate_to_session", a_on_b.max(b_on_a) - done_at);

    let st = b.call("identity.status", json!({}));
    assert_eq!(st["state"], json!("enrolled"));
    assert_eq!(st["holdsPersonKey"], json!(false));
    assert_eq!(st["personName"], json!("Jose"));
    assert_eq!(device_names(&mut b), vec![("A".into(), true), ("B".into(), true)]);

    // Without the person key B signs nothing
    let e = b.call_err("identity.exportRecoveryFile", json!({"passphrase": "correct horse battery"}));
    assert_eq!(reason(&e), "no-person-key");
    let e = b.call_err("devices.revoke", json!({"device": a_id}));
    assert_eq!(reason(&e), "no-person-key");

    // One connection per pair: nothing flaps once both are up
    a.events.clear();
    let quiet = a.events.drain(3 * SECOND);
    assert!(quiet.iter().all(|v| !v["method"].as_str().unwrap().starts_with("presence.")), "{quiet:?}");
    if let Some(kib) = a.rss_kib() {
        eprintln!("MEMORY rss_kib_two_devices_connected {kib}");
    }
    let rtt = a.call("presence.ping", json!({"device": b_id}));
    assert!(rtt["rttMs"].as_f64().unwrap() < 100.0);
    let p = a.call("presence.list", json!({}));
    assert_eq!(p["devices"][0]["device"], json!(b_id));
    assert_eq!(p["devices"][0]["online"], json!(true));

    // A rename signed on A reaches B over the session
    a.call("devices.rename", json!({"device": b_id, "name": "PC-Rati"}));
    let want = vec![("A".into(), true), ("PC-Rati".into(), true)];
    eventually(5 * SECOND, || device_names(&mut b) == want);

    // No secret key is ever written by the daemon, nor the wrap key of the sealed person key
    let secrets = [
        a.device_key.clone().unwrap(),
        a.wrap_key(),
        a.person_key_from_recovery_file(),
        b.device_key.clone().unwrap(),
    ];
    for dir in [&a.data, &b.data] {
        for f in files_under(dir) {
            let text = std::fs::read_to_string(&f).unwrap_or_default();
            for k in &secrets {
                assert!(!text.contains(k.as_str()), "{} holds a secret key", f.display());
            }
        }
    }
}

#[test]
fn presence_follows_stops_kills_and_restarts() {
    let s = Scratch::new("presence");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let mut b = Node::start(&s, "B");
    enrol(&mut a, &mut b, json!({}));
    let b_id = b.id();
    wait_online(&mut a, &b_id);

    // A graceful stop says goodbye on the connection
    a.events.clear();
    let t = Instant::now();
    b.stop();
    let (off, at) = a.events.wait("presence.offline", 5 * SECOND, |p| p["device"] == json!(b_id));
    timing("offline_after_graceful_stop", at - t);
    assert!(at - t < SECOND, "{off}");

    // A device that is off is answered at once, never waited on
    let t = Instant::now();
    let e = a.call_err("presence.ping", json!({"device": b_id}));
    let answered = t.elapsed();
    assert_eq!(reason(&e), "device-offline");
    timing("device_offline_answer", answered);
    assert!(answered < Duration::from_millis(100));
    let p = a.call("presence.list", json!({}));
    assert_eq!(p["devices"][0]["online"], json!(false));
    assert!(p["devices"][0]["lastSeenMs"].as_u64().is_some());

    // Started again, the daemon waits for its keys; once loaded it is back at once
    a.events.clear();
    let t = Instant::now();
    b.stop();
    let device_key = b.device_key.clone().unwrap();
    b.restart_without_load();
    let st = b.call("identity.status", json!({}));
    assert_eq!(st["state"], json!("locked"));
    assert_eq!(st["deviceId"], json!(b_id));
    let e = b.call_err("identity.load", json!({"deviceKey": hex_key()}));
    assert_eq!(reason(&e), "state-mismatch");
    let loaded = Instant::now();
    b.call("identity.load", json!({"deviceKey": device_key}));
    let back = wait_online(&mut a, &b_id);
    timing("back_online_after_restart_from_load", back - loaded);
    timing("back_online_after_restart_from_spawn", back - t);
    assert!(back - loaded < 2 * SECOND);

    // A killed device is noticed by the heartbeat: no frame for 3 s
    a.events.clear();
    let t = Instant::now();
    b.kill();
    let (off, at) = a.events.wait("presence.offline", 10 * SECOND, |p| p["device"] == json!(b_id));
    timing("offline_after_kill", at - t);
    assert!(at - t >= Duration::from_millis(2500) && at - t < 5 * SECOND, "{off} after {:?}", at - t);
}

fn hex_key() -> String {
    claudio_mesh::keys::sk_hex(&SecretKey::generate())
}

#[test]
fn revocation_closes_live_sessions_and_refuses_the_device_afterwards() {
    let s = Scratch::new("revoke");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let a_id = a.id();
    let mut b = Node::start(&s, "B");
    enrol(&mut a, &mut b, json!({}));
    let b_id = b.id();
    let mut c = Node::start(&s, "C");
    let t = Instant::now();
    enrol(&mut a, &mut c, json!({}));
    let c_id = c.id();
    // B and C never met: they learn each other from A (device list and address hints)
    let bc = wait_online(&mut b, &c_id);
    wait_online(&mut c, &b_id);
    timing("three_devices_full_mesh_after_enrol_start", bc - t);
    wait_online(&mut c, &a_id);

    // B's state before it learns it is revoked, to come back later as a stale device
    let stale = s.0.join("B-stale");
    copy_dir(&b.data, &stale);

    a.events.clear();
    c.events.clear();
    let t = Instant::now();
    a.call("devices.revoke", json!({"device": b_id, "reason": "lost"}));
    let (_, on_a) = a.events.wait("presence.offline", 5 * SECOND, |p| p["device"] == json!(b_id));
    let (_, on_c) = c.events.wait("presence.offline", 5 * SECOND, |p| p["device"] == json!(b_id));
    b.events.wait("identity.revoked", 5 * SECOND, |_| true);
    timing("revoked_session_closed_on_signer", on_a - t);
    timing("revoked_session_closed_on_third_device", on_c - t);
    assert_eq!(b.call("identity.status", json!({}))["state"], json!("revoked"));
    assert_eq!(device_names(&mut c), vec![("A".into(), true), ("B".into(), false), ("C".into(), true)]);
    // A revoked device is not listed for presence and cannot be revoked twice into an error
    let p = c.call("presence.list", json!({}));
    assert!(p["devices"].as_array().unwrap().iter().all(|d| d["device"] != json!(b_id)));
    a.call("devices.revoke", json!({"device": b_id}));
    let e = a.call_err("devices.revoke", json!({"device": a_id}));
    assert_eq!(reason(&e), "bad-params");

    // B comes back with its old state, unaware: both refuse it, and it never shows online
    b.kill();
    std::fs::remove_dir_all(&b.data).unwrap();
    copy_dir(&stale, &b.data);
    a.events.clear();
    c.events.clear();
    b.restart();
    let (r, _) = a.events.wait("presence.refused", 10 * SECOND, |p| p["device"] == json!(b_id));
    assert!(r["reason"].as_str().unwrap().contains("revoked"), "{r}");
    c.events.wait("presence.refused", 10 * SECOND, |p| p["device"] == json!(b_id));
    let later = a.events.drain(2 * SECOND);
    assert!(
        !later
            .iter()
            .any(|v| v["method"] == json!("presence.online") && v["params"]["device"] == json!(b_id)),
        "{later:?}"
    );
    assert!(!online(&mut a, &b_id));
    assert_eq!(b.call("identity.status", json!({}))["state"], json!("enrolled"));
}

fn copy_dir(from: &std::path::Path, to: &std::path::Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let p = e.unwrap().path();
        if p.is_file() {
            std::fs::copy(&p, to.join(p.file_name().unwrap())).unwrap();
        }
    }
}

/// What a dialler shows first, made for its own device key.
type HelloFor = Box<dyn Fn(&SecretKey) -> Ctl>;

/// A device of another person, with a valid certificate of its own person, learns nothing.
#[tokio::test(flavor = "multi_thread")]
async fn admission_comes_before_disclosure() {
    let s = Scratch::new("admit");
    let mut a = tokio::task::block_in_place(|| {
        let mut a = Node::start(&s, "A");
        a.create_person("Jose");
        a
    });
    let st = tokio::task::block_in_place(|| a.call("identity.status", json!({})));
    let a_pk = pk_from_hex(st["deviceId"].as_str().unwrap()).unwrap();
    let a_addr: std::net::SocketAddr = st["addrs"][0].as_str().unwrap().parse().unwrap();
    // A's own certificate is public (it is in its state file); shown by another key it is refused
    let state: Value = serde_json::from_slice(&std::fs::read(a.data.join("state.json")).unwrap()).unwrap();
    let a_cert: DeviceCert = serde_json::from_value(state["cert"].clone()).unwrap();

    let mallory = SecretKey::generate();
    let cases: Vec<(&str, Option<HelloFor>)> = vec![
        (
            "another person",
            Some(Box::new(move |dev: &SecretKey| Ctl::Hello {
                cert: DeviceCert::issue(&mallory, &dev.public(), "Mallory"),
            })),
        ),
        ("a stolen certificate", Some(Box::new(move |_: &SecretKey| Ctl::Hello { cert: a_cert.clone() }))),
        ("no hello", Some(Box::new(|_: &SecretKey| Ctl::Ping { n: 1 }))),
        ("silence", None),
    ];
    for (case, hello) in cases {
        let dev = SecretKey::generate();
        let ep = Endpoint::builder(presets::Minimal)
            .secret_key(dev.clone())
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")
            .unwrap()
            .bind()
            .await
            .unwrap();
        let conn = ep.connect(EndpointAddr::new(a_pk).with_ip_addr(a_addr), DEVICE_ALPN).await.unwrap();
        let (mut send, mut recv) = conn.open_bi().await.unwrap();
        if let Some(h) = hello {
            write_frame(&mut send, &h(&dev)).await.unwrap();
        } else {
            send.write_all(&[]).await.unwrap();
        }
        // Try to slip a frame in on a second stream without waiting for an answer
        if let Ok((mut s2, _)) = conn.open_bi().await {
            let _ = write_frame(&mut s2, &Ctl::Ping { n: 2 }).await;
        }
        let mut buf = [0u8; 64];
        let read = tokio::time::timeout(Duration::from_secs(8), recv.read(&mut buf)).await;
        assert!(matches!(read, Ok(Err(_))), "{case}: read {read:?}");
        match conn.close_reason() {
            Some(iroh::endpoint::ConnectionError::ApplicationClosed(c)) => {
                assert_eq!(c.error_code, close::REFUSED.into(), "{case}")
            }
            other => panic!("{case}: closed with {other:?}"),
        }
        ep.close().await;
    }
    let log = a.log();
    assert!(log.contains("signed by another person"), "{log}");
    assert!(log.contains("for another key"), "{log}");
    tokio::task::block_in_place(|| drop(a));
}

#[test]
fn recovery_from_the_file() {
    let s = Scratch::new("recfile");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let a_id = a.id();
    let mut b = Node::start(&s, "B");
    enrol(&mut a, &mut b, json!({}));
    let b_id = b.id();
    wait_online(&mut a, &b_id);

    let e = a.call_err("identity.exportRecoveryFile", json!({"passphrase": "short"}));
    assert_eq!(reason(&e), "bad-params");
    let t = Instant::now();
    let file = a.call("identity.exportRecoveryFile", json!({"passphrase": "correct horse battery staple"}));
    timing("recovery_file_export_argon2id_64mib", t.elapsed());
    let file = file["file"].as_str().unwrap().to_string();
    assert!(!file.contains(&a.wrap_key()));
    let person = a.call("identity.status", json!({}))["person"].clone();

    // A is lost with its vault
    a.kill();

    let mut d = Node::start(&s, "D");
    let e = d.call_err(
        "identity.recoverFromFile",
        json!({"file": file, "passphrase": "correct horse battery stapler", "deviceName": "D"}),
    );
    assert_eq!(reason(&e), "wrong-passphrase");
    let e = d.call_err(
        "identity.recoverFromFile",
        json!({"file": "{}", "passphrase": "x".repeat(12), "deviceName": "D"}),
    );
    assert_eq!(reason(&e), "bad-file");
    let t = Instant::now();
    let r = d.call(
        "identity.recoverFromFile",
        json!({"file": file, "passphrase": "correct horse battery staple", "deviceName": "D"}),
    );
    timing("recovery_file_open", t.elapsed());
    assert!(r.get("keys").is_none(), "keys travel only through identity.readKeys: {r}");
    d.read_keys();
    assert_eq!(r["person"], person);
    assert_eq!(r["holdsPersonKey"], json!(true));
    let d_id = d.id();
    assert_eq!(device_names(&mut d), vec![("A".into(), true), ("B".into(), true), ("D".into(), true)]);

    // The file carried B's address: D finds B, and B admits D's new certificate
    let on = wait_online(&mut d, &b_id);
    timing("recovered_device_reaches_others", on - t);
    wait_online(&mut b, &d_id);
    d.call("devices.revoke", json!({"device": a_id, "reason": "lost with its vault"}));
    let want = vec![("A".into(), false), ("B".into(), true), ("D".into(), true)];
    eventually(5 * SECOND, || device_names(&mut b) == want);
    // A device that already has an identity does not recover over it
    let e = d.call_err(
        "identity.recoverFromFile",
        json!({"file": file, "passphrase": "correct horse battery staple", "deviceName": "D"}),
    );
    assert_eq!(reason(&e), "bad-state");
}

#[test]
fn recovery_by_another_device_that_holds_the_person_key() {
    let s = Scratch::new("recdev");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let a_id = a.id();
    let mut b = Node::start(&s, "B");
    let done = enrol(&mut a, &mut b, json!({"withPersonKey": true}));
    assert_eq!(done["holdsPersonKey"], json!(true));
    assert_eq!(b.call("identity.status", json!({}))["holdsPersonKey"], json!(true));
    // Each device seals the person key under a wrap key of its own
    assert_ne!(b.wrap_key(), a.wrap_key());
    assert_eq!(b.person_key_from_recovery_file(), a.person_key_from_recovery_file());
    // B now signs: it can export a recovery file
    b.call("identity.exportRecoveryFile", json!({"passphrase": "correct horse battery staple"}));

    // A is lost; its replacement C is enrolled by B, which re-signs it and revokes A in one step
    a.kill();
    let mut c = Node::start(&s, "C");
    let done = enrol(&mut b, &mut c, json!({"withPersonKey": true, "replaces": a_id}));
    assert_eq!(done["holdsPersonKey"], json!(true));
    assert_eq!(device_names(&mut c), vec![("A".into(), false), ("B".into(), true), ("C".into(), true)]);
    assert_eq!(device_names(&mut b), vec![("A".into(), false), ("B".into(), true), ("C".into(), true)]);

    // C holds the person key: it enrols the next device itself
    let mut d = Node::start(&s, "D");
    enrol(&mut c, &mut d, json!({}));
    let d_id = d.id();
    wait_online(&mut b, &d_id);
    assert_eq!(d.call("identity.status", json!({}))["holdsPersonKey"], json!(false));
    // Restarted with the keys its vault would hold, C is still the same signer
    c.restart();
    assert_eq!(c.call("identity.status", json!({}))["holdsPersonKey"], json!(true));
}

#[test]
fn enrolment_is_rate_limited_and_only_signers_answer() {
    let s = Scratch::new("limits");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let qr = a.qr();
    a.call("devices.enrolOpen", json!({}));
    let mut news: Vec<Node> = (1..=4).map(|i| Node::start(&s, &format!("N{i}"))).collect();
    let mut ids = Vec::new();
    let mut codes = Vec::new();
    for n in news.iter_mut().take(3) {
        let r = n.call("devices.enrolStart", json!({"qr": qr, "deviceName": n.name.clone()}));
        codes.push(r["code"].as_str().unwrap().to_string());
        let id = r["deviceId"].clone();
        ids.push(id.as_str().unwrap().to_string());
        a.events.wait("enrol.request", 5 * SECOND, |p| p["device"] == id);
    }
    // Every request here comes from 127.0.0.1: the fourth in a minute is refused
    let n4 = &mut news[3];
    n4.call("devices.enrolStart", json!({"qr": qr, "deviceName": "N4"}));
    let (f, _) = n4.events.wait("enrol.failed", 5 * SECOND, |_| true);
    assert!(f["reason"].as_str().unwrap().contains("rate limited"), "{f}");
    assert_eq!(a.call("devices.enrolPending", json!({}))["requests"].as_array().unwrap().len(), 3);

    // Denied on A, the new device hears it and stays unenrolled
    a.call("devices.enrolDeny", json!({"device": ids[0]}));
    let (f, _) = news[0].events.wait("enrol.failed", 5 * SECOND, |_| true);
    assert!(f["reason"].as_str().unwrap().contains("denied"), "{f}");
    assert_eq!(news[0].call("identity.status", json!({}))["state"], json!("unenrolled"));
    let e = a.call_err("devices.enrolApprove", json!({"device": ids[0], "code": codes[0]}));
    assert_eq!(reason(&e), "no-such-request");

    // A device without the person key does not answer enrolment requests at all
    let mut p = Node::start(&s, "P");
    p.create_person("Ana");
    let mut b = Node::start(&s, "B");
    enrol(&mut p, &mut b, json!({}));
    let b_qr = b.qr();
    let mut lone = Node::start(&s, "L");
    lone.call("devices.enrolStart", json!({"qr": b_qr, "deviceName": "L"}));
    let (f, _) = lone.events.wait("enrol.failed", 5 * SECOND, |_| true);
    assert!(f["reason"].as_str().unwrap().contains("refused"), "{f}");
}

/// The owner's choice (plan §12): every interface from the first start, on a port kept across
/// restarts so the addresses the other devices hold stay good.
#[test]
fn binds_every_interface_on_a_port_kept_across_restarts() {
    let s = Scratch::new("bind");
    let mut a = Node::start_with(&s, "A", &["--relay", "off"]);
    let st = a.create_person("Jose");
    let addrs: Vec<std::net::SocketAddr> =
        st["addrs"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().parse().unwrap()).collect();
    assert!(!addrs.is_empty(), "{st}");
    let port = addrs[0].port();
    assert!(addrs.iter().all(|a| a.port() == port && !a.ip().is_unspecified()), "{addrs:?}");
    assert!(a.qr().contains(&format!(":{port}")));
    a.restart();
    let st = a.call("identity.status", json!({}));
    assert_eq!(st["state"], json!("enrolled"));
    let same_port = |x: &Value| x.as_str().unwrap().ends_with(&format!(":{port}"));
    assert!(st["addrs"].as_array().unwrap().iter().all(same_port), "{st}");
}

/// Security review, findings 4 and 5: a request is taken only while the person is adding a device,
/// and the approving side never shows the code: the person types the one the new device shows.
#[test]
fn enrolment_needs_an_open_window_and_the_code_typed_from_the_new_device() {
    let s = Scratch::new("window");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let qr = a.qr();

    // Nobody is adding a device on A: the request is refused and never reaches A's screen
    let mut b = Node::start(&s, "B");
    b.call("devices.enrolStart", json!({"qr": qr, "deviceName": "B"}));
    let (f, _) = b.events.wait("enrol.failed", 5 * SECOND, |_| true);
    assert!(f["reason"].as_str().unwrap().contains("refused"), "{f}");
    assert!(a.events.drain(Duration::from_millis(300)).iter().all(|v| v["method"] != json!("enrol.request")));
    assert_eq!(a.call("devices.enrolPending", json!({}))["requests"], json!([]));

    // The window is short and bounded
    let e = a.call_err("devices.enrolOpen", json!({"ttlMs": 0}));
    assert_eq!(reason(&e), "bad-params");
    let opened = a.call("devices.enrolOpen", json!({"ttlMs": 24 * 3600 * 1000}));
    let expires = opened["expiresMs"].as_u64().unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    assert!(expires <= now + 10 * 60 * 1000 + 1000, "{opened}");

    let mut c = Node::start(&s, "C");
    let start = c.call("devices.enrolStart", json!({"qr": qr, "deviceName": "C"}));
    let c_id = start["deviceId"].as_str().unwrap().to_string();
    let code = start["code"].as_str().unwrap().to_string();
    let (req, _) = a.events.wait("enrol.request", 5 * SECOND, |p| p["device"] == json!(c_id));
    assert!(req.get("code").is_none(), "{req}");
    let a_id = a.id();
    let e = a.call_err("devices.enrolApprove", json!({"device": a_id, "code": code}));
    assert_eq!(reason(&e), "no-such-request");
    // Three wrong codes end the request: the person is looking at the wrong screen
    let wrong = if code == "000000" { "000001" } else { "000000" };
    for _ in 0..3 {
        let e = a.call_err("devices.enrolApprove", json!({"device": c_id, "code": wrong}));
        assert_eq!(reason(&e), "wrong-code");
    }
    let (f, _) = c.events.wait("enrol.failed", 5 * SECOND, |_| true);
    assert!(f["reason"].as_str().unwrap().contains("denied"), "{f}");
    let e = a.call_err("devices.enrolApprove", json!({"device": c_id, "code": code}));
    assert_eq!(reason(&e), "no-such-request");

    // Closing the window ends the requests that wait and refuses new ones
    let mut d = Node::start(&s, "D");
    let start = d.call("devices.enrolStart", json!({"qr": qr, "deviceName": "D"}));
    let d_id = start["deviceId"].clone();
    a.events.wait("enrol.request", 5 * SECOND, |p| p["device"] == d_id);
    a.call("devices.enrolClose", json!({}));
    let (f, _) = d.events.wait("enrol.failed", 5 * SECOND, |_| true);
    assert!(f["reason"].as_str().unwrap().contains("denied"), "{f}");
    let mut e2 = Node::start(&s, "E");
    e2.call("devices.enrolStart", json!({"qr": qr, "deviceName": "E"}));
    let (f, _) = e2.events.wait("enrol.failed", 5 * SECOND, |_| true);
    assert!(f["reason"].as_str().unwrap().contains("refused"), "{f}");

    // Open again (the helper does), the right code typed: enrolled
    let mut g = Node::start(&s, "G");
    let done = enrol(&mut a, &mut g, json!({}));
    assert_eq!(done["holdsPersonKey"], json!(false));
}

/// Security review, finding 1: a peer that has proved nothing cannot make the daemon set memory
/// aside for a frame it announces, nor hold more than a few connections open.
#[tokio::test(flavor = "multi_thread")]
async fn an_unadmitted_peer_gets_a_small_frame_and_a_bounded_number_of_connections() {
    let s = Scratch::new("unadmitted");
    let mut a = tokio::task::block_in_place(|| {
        let mut a = Node::start(&s, "A");
        a.create_person("Jose");
        a
    });
    let st = tokio::task::block_in_place(|| a.call("identity.status", json!({})));
    let a_pk = pk_from_hex(st["deviceId"].as_str().unwrap()).unwrap();
    let a_addr: std::net::SocketAddr = st["addrs"][0].as_str().unwrap().parse().unwrap();
    let ep = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .unwrap()
        .bind()
        .await
        .unwrap();
    let target = EndpointAddr::new(a_pk).with_ip_addr(a_addr);

    // A hello that announces 1 MiB: refused at once rather than waited for
    let conn = ep.connect(target.clone(), DEVICE_ALPN).await.unwrap();
    let (mut send, mut recv) = conn.open_bi().await.unwrap();
    let t = Instant::now();
    send.write_all(&(1u32 << 20).to_be_bytes()).await.unwrap();
    let mut buf = [0u8; 8];
    let read = tokio::time::timeout(Duration::from_secs(8), recv.read(&mut buf)).await;
    assert!(matches!(read, Ok(Err(_))), "read {read:?}");
    assert!(t.elapsed() < SECOND, "refused after {:?}", t.elapsed());
    match conn.close_reason() {
        Some(iroh::endpoint::ConnectionError::ApplicationClosed(c)) => {
            assert_eq!(c.error_code, close::REFUSED.into())
        }
        other => panic!("closed with {other:?}"),
    }

    // Connections that show nothing: past the cap, the next ones are turned away at once
    let mut held = Vec::new();
    let mut turned_away = 0;
    for _ in 0..MAX_UNADMITTED + 8 {
        match tokio::time::timeout(Duration::from_secs(3), ep.connect(target.clone(), DEVICE_ALPN)).await {
            Ok(Ok(c)) => held.push(c),
            _ => turned_away += 1,
        }
    }
    assert!(held.len() <= MAX_UNADMITTED, "{} connections held", held.len());
    assert!(turned_away >= 8, "{turned_away} turned away");
    // Once they are gone, a connection is taken again
    for c in held.drain(..) {
        c.close(0u32.into(), b"bye");
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    let again = tokio::time::timeout(Duration::from_secs(3), ep.connect(target.clone(), DEVICE_ALPN)).await;
    assert!(matches!(again, Ok(Ok(_))), "{again:?}");
    ep.close().await;
    tokio::task::block_in_place(|| drop(a));
}

/// Security review, finding 6: an admitted peer that sends pings and never reads the pongs is
/// closed once its queue is full, instead of growing it without end.
#[tokio::test(flavor = "multi_thread")]
async fn a_peer_that_never_reads_is_closed_once_its_queue_is_full() {
    let s = Scratch::new("flood");
    let (mut a, person) = tokio::task::block_in_place(|| {
        let mut a = Node::start(&s, "A");
        a.create_person("Jose");
        let person = sk_from_hex(&a.person_key_from_recovery_file()).unwrap();
        (a, person)
    });
    let st = tokio::task::block_in_place(|| a.call("identity.status", json!({})));
    let a_pk = pk_from_hex(st["deviceId"].as_str().unwrap()).unwrap();
    let a_addr: std::net::SocketAddr = st["addrs"][0].as_str().unwrap().parse().unwrap();
    let dev = SecretKey::generate();
    let cert = DeviceCert::issue(&person, &dev.public(), "Flood");
    let ep = Endpoint::builder(presets::Minimal)
        .secret_key(dev)
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .unwrap()
        .bind()
        .await
        .unwrap();
    let conn = ep.connect(EndpointAddr::new(a_pk).with_ip_addr(a_addr), DEVICE_ALPN).await.unwrap();
    let (mut send, mut recv) = conn.open_bi().await.unwrap();
    write_frame(&mut send, &Ctl::Hello { cert }).await.unwrap();
    let hello: Ctl = read_frame(&mut recv).await.unwrap();
    assert!(matches!(hello, Ctl::Hello { .. }));
    // Pings in batches, and never a read
    let mut batch = Vec::new();
    for n in 0..10_000u64 {
        let body = postcard::to_allocvec(&Ctl::Ping { n }).unwrap();
        batch.extend_from_slice(&(body.len() as u32).to_be_bytes());
        batch.extend_from_slice(&body);
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    while conn.close_reason().is_none() && Instant::now() < deadline {
        let wrote = tokio::time::timeout(Duration::from_secs(1), send.write_all(&batch)).await;
        if wrote.is_ok_and(|r| r.is_err()) {
            break;
        }
    }
    let closed = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
    match closed {
        Ok(iroh::endpoint::ConnectionError::ApplicationClosed(c)) => {
            assert_eq!(c.error_code, close::OVERLOADED.into())
        }
        other => panic!("closed with {other:?}"),
    }
    ep.close().await;
    tokio::task::block_in_place(|| drop(a));
}

/// Security review, finding 7: a state file with a certificate but no device list still ties the
/// person key to the certificate's person. The person key comes in the clear here as it did before
/// it was sealed, from a vault of that time, so the sealed file is removed first.
#[test]
fn identity_load_checks_the_person_key_against_the_stored_certificate() {
    let s = Scratch::new("loadcert");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let person_key = a.person_key_from_recovery_file();
    a.stop();
    std::fs::remove_file(a.data.join("person-key.json")).unwrap();
    let path = a.data.join("state.json");
    let mut state: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    state["person"] = Value::Null;
    state["entries"] = json!([]);
    std::fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
    a.restart_without_load();
    let device_key = a.device_key.clone().unwrap();
    let e = a.call_err("identity.load", json!({"deviceKey": device_key, "personKey": hex_key()}));
    assert_eq!(reason(&e), "state-mismatch");
    assert_eq!(a.call("identity.status", json!({}))["holdsPersonKey"], json!(false));
    let st = a.call("identity.load", json!({"deviceKey": device_key, "personKey": person_key}));
    assert_eq!(st["holdsPersonKey"], json!(true));
}
