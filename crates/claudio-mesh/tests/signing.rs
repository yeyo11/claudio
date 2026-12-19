//! The person key sealed at rest and used only to sign what the person confirmed on that device
//! (the owner's decision of 2026-12-19), against real daemons over their sockets.

mod common;

use std::path::Path;
use std::thread::JoinHandle;
use std::time::Duration;

use common::{Client, Node, Scratch, enrol, reason, wait_online};
use serde_json::{Value, json};

const SECOND: Duration = Duration::from_secs(1);

/// A call on a connection of its own, in a thread: a signing request waits for the confirmation.
fn in_background(socket: &Path, method: &str, params: Value) -> JoinHandle<Result<Value, Value>> {
    let socket = socket.to_path_buf();
    let method = method.to_string();
    std::thread::spawn(move || Client::connect(&socket).call(&method, params))
}

fn device_ids(n: &mut Node) -> Vec<String> {
    let list = n.call("devices.list", json!({}));
    list["devices"].as_array().unwrap().iter().map(|d| d["device"].as_str().unwrap().to_string()).collect()
}

/// Two daemons: enrolling B waits on A for the person's confirmation, signs nothing before it, and
/// succeeds once it came.
#[test]
fn enrolling_a_device_waits_for_the_confirmation_then_succeeds() {
    let s = Scratch::new("sign-enrol");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    a.auto_confirm(false);
    let a_id = a.id();
    let qr = a.qr();
    a.call("devices.enrolOpen", json!({}));

    let mut b = Node::start(&s, "B");
    let start = b.call("devices.enrolStart", json!({"qr": qr, "deviceName": "B"}));
    let b_id = start["deviceId"].as_str().unwrap().to_string();
    let code = start["code"].as_str().unwrap().to_string();
    a.events.wait("enrol.request", 5 * SECOND, |p| p["device"] == json!(b_id));

    // The person typed the right code: the certificate now waits for their confirmation
    let approve = in_background(&a.socket, "devices.enrolApprove", json!({"device": b_id, "code": code}));
    let (pending, _) = a.events.wait("signing.pending", 5 * SECOND, |p| p["kind"] == json!("enrol"));
    assert_eq!(pending["data"]["device"], json!(b_id));
    assert_eq!(pending["data"]["name"], json!("B"));
    assert_eq!(pending["data"]["withPersonKey"], json!(false));
    assert!(pending["summary"].as_str().unwrap().contains("Enrol the device"), "{pending}");
    let listed = a.call("signing.list", json!({}));
    assert_eq!(listed["requests"][0]["id"], pending["id"]);
    // Nothing signed yet: A's list holds A alone, B still waits
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(device_ids(&mut a), vec![a_id.clone()]);
    assert_eq!(b.call("identity.status", json!({}))["state"], json!("enrolling"));
    assert!(!approve.is_finished());

    let id = pending["id"].as_str().unwrap();
    a.confirm(id, "approve").unwrap();
    let approved = approve.join().unwrap().unwrap();
    assert_eq!(approved["device"], json!(b_id));
    let (resolved, _) = a.events.wait("signing.resolved", 5 * SECOND, |p| p["id"] == pending["id"]);
    assert_eq!(resolved["outcome"], json!("approved"));
    let (done, _) = b.events.wait("enrol.completed", 5 * SECOND, |_| true);
    assert_eq!(done["holdsPersonKey"], json!(false));
    wait_online(&mut a, &b_id);
    wait_online(&mut b, &a_id);
    assert_eq!(a.call("signing.list", json!({}))["requests"], json!([]));
}

/// A confirmation without the capability is refused, the request still waits, and a refusal by
/// the person signs nothing.
#[test]
fn a_confirmation_without_the_capability_is_refused() {
    let s = Scratch::new("sign-cap");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let mut b = Node::start(&s, "B");
    enrol(&mut a, &mut b, json!({}));
    let b_id = b.id();
    a.auto_confirm(false);

    let revoke = in_background(&a.socket, "devices.revoke", json!({"device": b_id, "reason": "lost"}));
    let (pending, _) = a.events.wait("signing.pending", 5 * SECOND, |p| p["kind"] == json!("revoke"));
    let id = pending["id"].as_str().unwrap().to_string();

    // From this process (the daemon's parent) but without the secret
    let mut bad = a.signer.confirm_params(&id, "approve");
    bad["proof"] = json!("ab".repeat(32));
    assert_eq!(reason(&a.rpc.call("signing.confirm", bad).unwrap_err()), "no-capability");
    let mut other = a.signer.clone();
    other.secret = [1u8; 32];
    let e = a.rpc.call("signing.confirm", other.confirm_params(&id, "approve")).unwrap_err();
    assert_eq!(reason(&e), "no-capability");
    // The capability without the wrap key the vault keeps
    let mut no_wrap = a.signer.confirm_params(&id, "approve");
    no_wrap["wrapKey"] = json!("cd".repeat(32));
    assert_eq!(reason(&a.rpc.call("signing.confirm", no_wrap).unwrap_err()), "wrong-wrap-key");
    // The keys too are the core's alone
    let e = a.rpc.call("identity.readKeys", json!({"seq": 99, "proof": "00"})).unwrap_err();
    assert_eq!(reason(&e), "no-capability");
    assert!(!revoke.is_finished());

    a.confirm(&id, "deny").unwrap();
    assert_eq!(reason(&revoke.join().unwrap().unwrap_err()), "signature-denied");
    let list = a.call("devices.list", json!({}));
    let b_row = list["devices"].as_array().unwrap().iter().find(|d| d["device"] == json!(b_id)).unwrap();
    assert!(b_row["revoked"].is_null(), "{b_row}");
}

/// A process other than the one that started the daemon reaches its socket: it neither asks for
/// a signature nor confirms one nor reads the keys, even holding the secret.
#[test]
fn only_the_process_that_started_the_daemon_confirms() {
    let s = Scratch::new("sign-parent");
    let mut a = Node::start_under_shell(&s, "A");
    let created = a.call("identity.createPerson", json!({"personName": "Jose", "deviceName": "A"}));
    assert_eq!(created["holdsPersonKey"], json!(true));
    let read = json!({"seq": 1, "proof": claudio_mesh::signing::proof(&a.signer.secret, &claudio_mesh::signing::read_keys_msg(1))});
    assert_eq!(reason(&a.rpc.call("identity.readKeys", read).unwrap_err()), "no-capability");
    let e = a.rpc.call("identity.exportRecoveryFile", json!({"passphrase": "correct horse battery staple"}));
    assert_eq!(reason(&e.unwrap_err()), "not-the-core");
    let e = a.rpc.call("project.create", json!({"name": "Board"})).unwrap_err();
    assert_eq!(reason(&e), "not-the-core");
    let e = a.rpc.call("signing.confirm", a.signer.confirm_params("00", "approve")).unwrap_err();
    assert_eq!(reason(&e), "no-capability");
    assert_eq!(a.call("project.list", json!({}))["projects"], json!([]));
}

/// Nobody confirms: the request is refused when it expires, and nothing was signed.
#[test]
fn a_pending_signature_expires() {
    let s = Scratch::new("sign-ttl");
    let mut a =
        Node::start_with(&s, "A", &["--bind", "127.0.0.1:0", "--relay", "off", "--signature-ttl-ms", "400"]);
    a.create_person("Jose");
    a.auto_confirm(false);
    let created = in_background(&a.socket, "project.create", json!({"name": "Board"}));
    let (pending, _) = a.events.wait("signing.pending", 5 * SECOND, |p| p["kind"] == json!("project-create"));
    assert_eq!(pending["data"]["name"], json!("Board"));
    assert_eq!(reason(&created.join().unwrap().unwrap_err()), "signature-expired");
    let (resolved, _) = a.events.wait("signing.resolved", 5 * SECOND, |p| p["id"] == pending["id"]);
    assert_eq!(resolved["outcome"], json!("expired"));
    assert_eq!(a.call("project.list", json!({}))["projects"], json!([]));
    let e = a.confirm(pending["id"].as_str().unwrap(), "approve").unwrap_err();
    assert_eq!(reason(&e), "no-such-signature");
    // Confirmed in time, the same request signs
    a.auto_confirm(true);
    let p = a.call("project.create", json!({"name": "Board"}));
    assert!(p["project"].is_string(), "{p}");
}

/// A device of before the sealing: its vault handed the person key over in the clear. At its first
/// start it is sealed under a new wrap key the vault keeps instead, the clear key is no longer
/// needed, and the recovery file keeps working.
#[test]
fn a_person_key_in_the_clear_is_sealed_at_the_first_start() {
    let s = Scratch::new("sign-migrate");
    let mut a = Node::start(&s, "A");
    a.create_person("Jose");
    let person = a.call("identity.status", json!({}))["person"].clone();
    let person_key = a.person_key_from_recovery_file();
    let device_key = a.device_key.clone().unwrap();
    let profile_key = a.profile_key.clone().unwrap();
    // What such a device held: a state file and the keys in its vault, nothing sealed
    a.stop();
    std::fs::remove_file(a.data.join("person-key.json")).unwrap();
    *a.signer.wrap_key.lock().unwrap() = None;
    a.restart_without_load();
    assert_eq!(a.call("identity.status", json!({}))["holdsPersonKey"], json!(false));

    let st = a.call(
        "identity.load",
        json!({"deviceKey": device_key, "personKey": person_key, "profileKey": profile_key}),
    );
    assert_eq!(st["holdsPersonKey"], json!(true));
    assert!(st.get("keys").is_none(), "{st}");
    let sealed = std::fs::read_to_string(a.data.join("person-key.json")).unwrap();
    assert!(!sealed.contains(&person_key), "the person key is sealed");
    assert!(sealed.contains(person.as_str().unwrap()));
    a.events.wait("identity.keys", 5 * SECOND, |_| true);
    let keys = a.read_keys();
    let wrap = keys["personWrapKey"].as_str().expect("the wrap key for the vault").to_string();
    assert!(!sealed.contains(&wrap));
    assert_eq!(keys["profileKey"], json!(profile_key));

    // From now on the vault hands over no person key: the sealed one signs, once confirmed
    a.restart();
    assert_eq!(a.call("identity.status", json!({}))["holdsPersonKey"], json!(true));
    assert_eq!(a.person_key_from_recovery_file(), person_key);
    let file = a.call("identity.exportRecoveryFile", json!({"passphrase": "correct horse battery staple"}));

    // A vault that missed the new wrap key hands the clear key again: sealed again, a new wrap key
    a.restart_without_load();
    a.call("identity.load", json!({"deviceKey": device_key, "personKey": person_key}));
    let keys = a.read_keys();
    assert_ne!(keys["personWrapKey"].as_str().unwrap(), wrap);

    // The recovery file still restores the person on a new device
    let mut c = Node::start(&s, "C");
    let r = c.call(
        "identity.recoverFromFile",
        json!({"file": file["file"], "passphrase": "correct horse battery staple", "deviceName": "C"}),
    );
    assert_eq!(r["person"], person);
    assert_eq!(r["holdsPersonKey"], json!(true));
    c.read_keys();
    assert_eq!(c.person_key_from_recovery_file(), person_key);
}
