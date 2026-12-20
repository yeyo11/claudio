//! Phase 4's ephemeral messages between members' daemons (docs/mesh-coordination.md): a claim's
//! renewal or refusal travels as a `project.signal` over the live session, never into the log, and
//! reaches only current members; `project.peer` says when a session opens or closes.

mod common;

use std::time::{Duration, Instant};

use common::*;
use serde_json::json;

const SECOND: Duration = Duration::from_secs(1);
const NO_BACKGROUND: [&str; 6] = ["--bind", "127.0.0.1:0", "--relay", "off", "--git-sync-ms", "off"];

fn node(s: &Scratch, name: &str, person: &str) -> Node {
    let mut n = Node::start_with(s, name, &NO_BACKGROUND);
    n.create_person(person);
    n
}

fn person_of(n: &mut Node) -> String {
    n.call("identity.status", json!({}))["person"].as_str().unwrap().to_string()
}

fn live_peers(n: &mut Node, project: &str) -> usize {
    n.call("project.syncStatus", json!({"project": project}))["live"].as_array().unwrap().len()
}

fn ops_held(n: &mut Node, project: &str) -> u64 {
    n.call("project.state", json!({"project": project}))["counts"]["ops"].as_u64().unwrap()
}

fn until(what: &str, timeout: Duration, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !cond() {
        assert!(Instant::now() < deadline, "{what}: not within {timeout:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn ticket(jose: &mut Node, project: &str, person: &str, name: &str, role: &str) -> String {
    jose.call("project.invite", json!({"project": project, "person": person, "name": name, "role": role}))["ticket"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn a_signal_reaches_current_members_live_and_never_the_log() {
    let s = Scratch::new("signals");
    let mut jose = node(&s, "J", "Jose");
    let mut ana = node(&s, "A", "Ana");
    let mut bea = node(&s, "B", "Bea");
    let (ana_person, bea_person, jose_person) =
        (person_of(&mut ana), person_of(&mut bea), person_of(&mut jose));
    let (jose_dev, ana_dev, bea_dev) = (jose.id(), ana.id(), bea.id());

    let project =
        jose.call("project.create", json!({"name": "Signals"}))["project"].as_str().unwrap().to_string();
    let t = ticket(&mut jose, &project, &ana_person, "Ana", "member");
    ana.call("project.join", json!({"ticket": t}));
    let t = ticket(&mut jose, &project, &bea_person, "Bea", "viewer");
    bea.call("project.join", json!({"ticket": t}));
    until("Jose sees both", 10 * SECOND, || live_peers(&mut jose, &project) == 2);

    // Each side hears the session open, with the peer's person and device name
    let (peer, _) = ana
        .events
        .wait("project.peer", 5 * SECOND, |p| p["device"] == json!(jose_dev) && p["up"] == json!(true));
    assert_eq!(peer["person"], json!(jose_person));
    assert_eq!(peer["name"], json!("J"));

    // A device writes its certificate to the log as it creates or joins, and a live session may open
    // before that op crosses: all three must be here before counting, or one arriving later reads as
    // the signal's
    until("Jose holds the three certificates", 10 * SECOND, || ops_held(&mut jose, &project) == 3);
    let ops_before = ops_held(&mut jose, &project);
    let t = Instant::now();
    let sent = ana.call("project.signal", json!({"project": project, "payload": "{\"type\":\"claim\"}"}));
    assert!(sent["devices"].as_array().unwrap().contains(&json!(jose_dev)), "{sent}");
    let (got, at) = jose.events.wait("project.signal", 5 * SECOND, |p| p["device"] == json!(ana_dev));
    eprintln!("TIMING signal-live {:.1}", ms(at.duration_since(t)));
    assert_eq!(got["project"], json!(project));
    assert_eq!(got["person"], json!(ana_person));
    assert_eq!(got["personName"], json!("Ana"));
    assert_eq!(got["deviceName"], json!("A"));
    assert_eq!(got["payload"], json!("{\"type\":\"claim\"}"));
    // Not an op: the log is where it was
    assert_eq!(ops_held(&mut jose, &project), ops_before);

    // Addressed to one person: only their devices
    let sent = jose.call("project.signal", json!({"project": project, "payload": "x", "to": ana_person}));
    assert_eq!(sent["devices"], json!([ana_dev]));

    // A viewer sends nothing, an unknown project is refused, a payload has a bound
    let e = bea.call_err("project.signal", json!({"project": project, "payload": "x"}));
    assert_eq!(reason(&e), "forbidden");
    let e = jose.call_err("project.signal", json!({"project": "ab".repeat(32), "payload": "x"}));
    assert_eq!(reason(&e), "no-such-project");
    let e =
        jose.call_err("project.signal", json!({"project": project, "payload": "x".repeat(16 * 1024 + 1)}));
    assert_eq!(reason(&e), "bad-params");

    // Bea removed: her session closes, Jose hears it, and signals no longer reach her
    jose.events.clear();
    jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "member.remove", "person": bea_person}]}),
    );
    jose.events
        .wait("project.peer", 5 * SECOND, |p| p["device"] == json!(bea_dev) && p["up"] == json!(false));
    bea.events.clear();
    let sent = jose.call("project.signal", json!({"project": project, "payload": "after"}));
    assert!(!sent["devices"].as_array().unwrap().contains(&json!(bea_dev)), "{sent}");
    let seen = bea.events.drain(SECOND);
    assert!(!seen.iter().any(|v| v["method"] == json!("project.signal")), "{seen:?}");
}
