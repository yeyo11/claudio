//! Shared projects through the daemons' JSON-RPC sockets, as the core drives them: a project
//! created, an invite joined by its person only, ops appended and projected, the change events, and
//! the log back from disk after a restart. Moving ops between the daemons is the sync layer's: here
//! the test carries the ops' files across, as a git ref would.
//!
//! Timings are printed as `TIMING <name> <ms>` (run with `--nocapture`); docs/mesh-projects.md
//! records them.

mod common;

use std::time::{Duration, Instant};

use common::*;
use serde_json::{Value, json};

const SECOND: Duration = Duration::from_secs(1);

fn person_of(n: &mut Node) -> String {
    n.call("identity.status", json!({}))["person"].as_str().unwrap().to_string()
}

fn files_under(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            out.push(p.clone());
            out.extend(files_under(&p));
        } else {
            out.push(p);
        }
    }
    out
}

#[test]
fn a_project_is_created_joined_by_invite_written_and_read_back() {
    let s = Scratch::new("projects");
    let mut jose = Node::start(&s, "J");
    jose.create_person("Jose");
    let mut ana = Node::start(&s, "A");
    ana.create_person("Ana");
    let mut eve = Node::start(&s, "E");
    eve.create_person("Eve");
    let ana_person = person_of(&mut ana);

    let t = Instant::now();
    let created = jose.call("project.create", json!({"name": "Board", "remote": "/srv/board.git"}));
    eprintln!("TIMING project-create {:.1}", ms(t.elapsed()));
    let project = created["project"].as_str().unwrap().to_string();
    assert_eq!(created["role"], json!("owner"));
    assert_eq!(created["ownerName"], json!("Jose"));
    jose.events.wait("project.changed", 5 * SECOND, |p| p["project"] == json!(project));

    // Only the owner invites; the invite is for one person
    let e = ana.call_err("project.invite", json!({"project": project, "person": ana_person, "name": "Ana"}));
    assert_eq!(reason(&e), "no-such-project");
    let inv = jose.call(
        "project.invite",
        json!({"project": project, "person": ana_person, "name": "Ana", "role": "member", "ttlMs": 60_000}),
    );
    let ticket = inv["ticket"].as_str().unwrap().to_string();
    assert!(inv["entry"].is_string());
    let e = eve.call_err("project.join", json!({"ticket": ticket}));
    assert_eq!(reason(&e), "not-invitee");
    let e = ana.call_err(
        "project.join",
        json!({"ticket": ticket.replace("claudio-invite:1:", "claudio-invite:1:00")}),
    );
    assert_eq!(reason(&e), "bad-ticket");
    let joined = ana.call("project.join", json!({"ticket": ticket}));
    assert_eq!(joined["project"], json!(project));
    assert_eq!(joined["role"], json!("member"));
    let members = ana.call("project.members", json!({"project": project}));
    assert_eq!(members["members"].as_array().unwrap().len(), 2);

    // Ana writes; an agent of hers cannot set Done
    ana.events.clear();
    let t = Instant::now();
    let out = ana.call(
        "project.append",
        json!({"project": project, "ops": [
            {"type": "item.create", "fields": {"title": "Ship it", "status": "todo"}},
            {"type": "post", "text": "hello"},
        ]}),
    );
    eprintln!("TIMING project-append-2 {:.1}", ms(t.elapsed()));
    let item = out["ops"][0]["item"].as_str().unwrap().to_string();
    // The append's own change: an earlier one (from the join) can still be in the stream
    let (ev, _) = ana
        .events
        .wait("project.changed", 5 * SECOND, |p| p["project"] == json!(project) && p["hash"] == out["hash"]);
    assert_eq!(ev["items"], json!([item]));
    assert_eq!(ev["hash"], out["hash"]);
    let e = ana.call_err(
        "project.append",
        json!({"project": project, "chat": "c-1", "ops": [{"type": "item.set", "item": item, "field": "status", "value": "done"}]}),
    );
    assert_eq!(reason(&e), "forbidden");
    ana.call(
        "project.append",
        json!({"project": project, "chat": "c-1", "ops": [
            {"type": "claim", "item": item, "branch": "task/ship-it"},
            {"type": "item.set", "item": item, "field": "status", "value": "in_progress"},
        ]}),
    );
    let state = ana.call("project.state", json!({"project": project}));
    assert_eq!(state["role"], json!("member"));
    assert_eq!(state["items"][0]["fields"]["status"], json!("in_progress"));
    assert_eq!(state["items"][0]["claims"][0]["chat"], json!("c-1"));
    assert_eq!(state["channel"][0]["text"], json!("hello"));
    assert_eq!(state["counts"]["ops"], json!(5));
    let log = ana.call("project.log", json!({"project": project, "item": item}));
    let kinds: Vec<&str> =
        log["ops"].as_array().unwrap().iter().map(|o| o["type"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["item.create", "claim", "item.set"]);
    assert!(log["ops"].as_array().unwrap().iter().all(|o| o["status"] == json!("effective")));

    // Nothing secret on disk, directories 0700 and files 0600
    use std::os::unix::fs::PermissionsExt;
    let keys = [ana.device_key.clone().unwrap(), ana.wrap_key()];
    let pdir = ana.data.join("projects");
    for f in files_under(&pdir) {
        let mode = std::fs::metadata(&f).unwrap().permissions().mode() & 0o777;
        if f.is_dir() {
            assert_eq!(mode, 0o700, "{}", f.display());
            continue;
        }
        assert_eq!(mode, 0o600, "{}", f.display());
        let bytes = std::fs::read(&f).unwrap();
        for k in &keys {
            let raw = hex::decode(k).unwrap();
            assert!(!bytes.windows(32).any(|w| w == raw.as_slice()), "a secret key in {}", f.display());
            assert!(!String::from_utf8_lossy(&bytes).contains(k.as_str()), "a secret key in {}", f.display());
        }
    }

    // Ana's ops reach Jose the way a git ref would carry them: her device's log file
    let ana_dev = ana.id();
    let from = ana.data.join("projects").join(&project).join("ops").join(format!("{ana_dev}.log"));
    let to = jose.data.join("projects").join(&project).join("ops").join(format!("{ana_dev}.log"));
    std::fs::copy(&from, &to).unwrap();
    // And Jose's to Ana: his device wrote its certificate when it created the project
    let jose_dev = jose.id();
    let from = jose.data.join("projects").join(&project).join("ops").join(format!("{jose_dev}.log"));
    let to = ana.data.join("projects").join(&project).join("ops").join(format!("{jose_dev}.log"));
    std::fs::copy(&from, &to).unwrap();
    jose.restart();
    ana.restart();
    let list = jose.call("project.list", json!({}));
    assert_eq!(list["projects"][0]["project"], json!(project));
    let js = jose.call("project.state", json!({"project": project}));
    let mine = ana.call("project.state", json!({"project": project}));
    assert_eq!(js["hash"], mine["hash"]);
    assert_eq!(js["heads"], mine["heads"]);

    // Jose removes Ana; her own daemon, told nothing yet, still writes, and those ops will be
    // excluded wherever the removal is known
    let rm = jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "member.remove", "person": ana_person}]}),
    );
    assert!(rm["ops"][0]["entry"].is_string());
    let m = jose.call("project.members", json!({"project": project}));
    let ana_row =
        m["members"].as_array().unwrap().iter().find(|r| r["person"] == json!(ana_person)).unwrap().clone();
    assert_eq!(ana_row["role"], Value::Null);
    assert!(ana_row["removedMs"].is_u64());
    let e = jose.call_err(
        "project.append",
        json!({"project": project, "ops": [{"type": "member.remove", "person": ana_person}]}),
    );
    assert_eq!(reason(&e), "not-a-member");
}

#[test]
fn project_methods_answer_their_errors() {
    let s = Scratch::new("projects-err");
    let mut n = Node::start(&s, "N");
    // Locked: no device key yet
    let e = n.call_err("project.create", json!({"name": "X"}));
    assert_eq!(reason(&e), "locked");
    assert_eq!(n.call("project.list", json!({})), json!({"projects": []}));
    n.create_person("Jose");
    let e = n.call_err("project.state", json!({"project": "ab".repeat(32)}));
    assert_eq!(reason(&e), "no-such-project");
    let e = n.call_err("project.state", json!({"project": "nope"}));
    assert_eq!(reason(&e), "bad-params");
    let e = n.call_err("project.create", json!({"name": ""}));
    assert_eq!(reason(&e), "bad-params");
    let p = n.call("project.create", json!({"name": "X"}))["project"].as_str().unwrap().to_string();
    let e = n.call_err("project.append", json!({"project": p, "ops": [{"type": "nope"}]}));
    assert_eq!(reason(&e), "bad-params");
    let e = n.call_err(
        "project.append",
        json!({"project": p, "ops": [{"type": "item.comment", "item": "cd".repeat(32), "text": "x"}]}),
    );
    assert_eq!(reason(&e), "no-such-item");
    let e = n.call_err(
        "project.invite",
        json!({"project": p, "person": "ab".repeat(32), "name": "Ana", "role": "owner"}),
    );
    assert_eq!(reason(&e), "bad-params");
}

#[test]
fn an_invite_is_read_before_joining_and_a_member_leaves_on_this_device() {
    let s = Scratch::new("projects-leave");
    let mut jose = Node::start(&s, "J");
    jose.create_person("Jose");
    let mut ana = Node::start(&s, "A");
    ana.create_person("Ana");
    let ana_person = person_of(&mut ana);
    let created = jose
        .call("project.create", json!({"name": "Board", "remote": "https://tok@example.com/acme/board.git"}));
    let project = created["project"].as_str().unwrap().to_string();
    let ticket = jose.call(
        "project.invite",
        json!({"project": project, "person": ana_person, "name": "Ana", "role": "viewer"}),
    )["ticket"]
        .as_str()
        .unwrap()
        .to_string();

    // Read on both sides without joining: the core finds the checkout before it joins
    let read = ana.call("project.ticket", json!({"ticket": ticket}));
    assert_eq!(read["project"], json!(project));
    assert_eq!(read["name"], json!("Board"));
    assert_eq!(read["ownerName"], json!("Jose"));
    assert_eq!(read["invitee"], json!(ana_person));
    assert_eq!(read["inviteeName"], json!("Ana"));
    assert_eq!(read["role"], json!("viewer"));
    assert_eq!(read["remote"], json!("https://example.com/acme/board.git"));
    assert_eq!(read["forMe"], json!(true));
    assert_eq!(read["joined"], json!(false));
    assert_eq!(read["expired"], json!(false));
    assert_eq!(jose.call("project.ticket", json!({"ticket": ticket}))["forMe"], json!(false));
    assert_eq!(ana.call("project.list", json!({}))["projects"], json!([]), "reading an invite joins nothing");
    let e = ana.call_err("project.ticket", json!({"ticket": "claudio-invite:1:00"}));
    assert_eq!(reason(&e), "bad-ticket");

    ana.call("project.join", json!({"ticket": ticket}));
    assert_eq!(ana.call("project.ticket", json!({"ticket": ticket}))["joined"], json!(true));
    let dir = ana.data.join("projects").join(&project);
    assert!(dir.is_dir());

    // The owner does not leave; a member forgets the project on this device
    let e = jose.call_err("project.leave", json!({"project": project}));
    assert_eq!(reason(&e), "forbidden");
    assert_eq!(ana.call("project.leave", json!({"project": project})), json!({"project": project}));
    assert!(!dir.exists(), "the replica's files are gone");
    assert_eq!(ana.call("project.list", json!({}))["projects"], json!([]));
    let e = ana.call_err("project.leave", json!({"project": project}));
    assert_eq!(reason(&e), "no-such-project");
    // Still a member in the owner's chain until the owner removes her, so the ticket joins again
    assert_eq!(ana.call("project.join", json!({"ticket": ticket}))["role"], json!("viewer"));
    ana.restart();
    assert_eq!(ana.call("project.list", json!({}))["projects"].as_array().unwrap().len(), 1);
}

/// Polls until `cond` holds, or fails after `timeout`.
fn until(what: &str, timeout: Duration, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !cond() {
        assert!(Instant::now() < deadline, "{what}: not within {timeout:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn state(n: &mut Node, project: &str) -> Value {
    n.call("project.state", json!({"project": project}))
}

#[test]
fn the_owners_intake_policy_holds_on_both_sides_and_intakes_and_milestones_travel() {
    let s = Scratch::new("projects-policy");
    let mut jose = Node::start(&s, "J");
    jose.create_person("Jose");
    let mut ana = Node::start(&s, "A");
    ana.create_person("Ana");
    let (jose_person, ana_person) = (person_of(&mut jose), person_of(&mut ana));
    let ana_dev = ana.id();
    let project =
        jose.call("project.create", json!({"name": "Board"}))["project"].as_str().unwrap().to_string();
    let ticket = jose
        .call("project.invite", json!({"project": project, "person": ana_person, "name": "Ana"}))["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    ana.call("project.join", json!({"ticket": ticket}));
    until("a live session with the owner", 10 * SECOND, || {
        let st = ana.call("project.syncStatus", json!({"project": project}));
        st["live"].as_array().unwrap().len() == 1
    });

    // Only the owner creates items, and a new item without assignees is the owner's
    let e = ana.call_err(
        "project.append",
        json!({"project": project, "ops": [{"type": "project.policy", "create": "members"}]}),
    );
    assert_eq!(reason(&e), "not-owner");
    let out = jose.call(
        "project.append",
        json!({"project": project, "ops": [{
            "type": "project.policy", "create": "owner", "arrival": "people", "arrivalPeople": [jose_person],
        }]}),
    );
    assert_eq!(out["ops"][0]["type"], json!("project.policy"));
    assert!(out["ops"][0]["entry"].is_string());
    let policy = json!({
        "create": "owner", "creators": [], "agents": true, "arrival": "people", "arrivalPeople": [jose_person],
    });
    assert_eq!(state(&mut jose, &project)["policy"], policy);
    until("Ana holds the policy", 5 * SECOND, || state(&mut ana, &project)["policy"] == policy);

    let e = ana.call_err(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "Mine", "status": "todo"}}]}),
    );
    assert_eq!(reason(&e), "forbidden");
    let out = jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "Plan", "status": "todo"}}]}),
    );
    let item = out["ops"][0]["item"].as_str().unwrap().to_string();
    let h = out["hash"].as_str().unwrap().to_string();
    until("Ana shows the item", 5 * SECOND, || state(&mut ana, &project)["hash"] == json!(h));
    for n in [&mut jose, &mut ana] {
        let st = state(n, &project);
        assert_eq!(st["items"][0]["id"], json!(item), "{}", n.name);
        assert_eq!(st["items"][0]["fields"]["assignees"], json!([jose_person]), "{}", n.name);
    }

    // Ana's intake: her own, never her agent's; the owner sees it
    let e = ana.call_err(
        "project.append",
        json!({"project": project, "chat": "c-1", "ops": [{"type": "intake", "mode": "flow"}]}),
    );
    assert_eq!(reason(&e), "forbidden");
    let out = ana.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "intake", "mode": "agent", "agent": "backend"}]}),
    );
    assert_eq!(out["ops"][0]["type"], json!("intake"));
    // A milestone, from her side
    let out = ana.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "milestone.create", "fields": {"name": "v1", "state": "open"}}]}),
    );
    let milestone = out["ops"][0]["milestone"].as_str().unwrap().to_string();
    let h = out["hash"].as_str().unwrap().to_string();
    until("Jose shows Ana's intake and milestone", 5 * SECOND, || {
        state(&mut jose, &project)["hash"] == json!(h)
    });
    let st = state(&mut jose, &project);
    let intake = &st["intake"][&ana_person];
    assert_eq!(intake["mode"], json!("agent"), "{st}");
    assert_eq!(intake["agent"], json!("backend"));
    assert_eq!(intake["device"], json!(ana_dev));
    assert_eq!(st["milestones"][0]["id"], json!(milestone));
    assert_eq!(st["milestones"][0]["fields"], json!({"name": "v1", "state": "open"}));
    assert_eq!(st["milestones"][0]["createdBy"]["person"], json!(ana_person));
    // Jose closes it; Ana sees it closed
    let out = jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "milestone.set", "milestone": milestone, "field": "state", "value": "closed"}]}),
    );
    let h = out["hash"].as_str().unwrap().to_string();
    until("Ana shows the milestone closed", 5 * SECOND, || state(&mut ana, &project)["hash"] == json!(h));
    assert_eq!(state(&mut ana, &project)["milestones"][0]["fields"]["state"], json!("closed"));
    let e = jose.call_err(
        "project.append",
        json!({"project": project, "ops": [{"type": "milestone.set", "milestone": "ab".repeat(32), "field": "state", "value": "open"}]}),
    );
    assert_eq!(reason(&e), "no-such-milestone");
}

/// Spike S2 measured `project.append` of 1,000 ops at 3.4–5.2 s inside the daemon (plan §7.6d): one
/// write and sync to disk, one signature check and one pass of the projection per op. A call is now
/// one write and one check of the run, so even a debug build stays well within the loose bound below.
#[test]
fn a_thousand_ops_append_fast() {
    let s = Scratch::new("append-speed");
    // The data on a real disk, where a sync to disk costs what it costs the person: the scratch
    // directory may be a tmpfs, which makes one free. The socket stays in the scratch directory,
    // whose path is short enough for one.
    let disk = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(s.0.file_name().unwrap());
    let _ = std::fs::remove_dir_all(&disk);
    std::fs::create_dir_all(disk.join("data")).unwrap();
    std::fs::create_dir_all(s.0.join("J")).unwrap();
    std::os::unix::fs::symlink(disk.join("data"), s.0.join("J").join("data")).unwrap();
    struct Gone(std::path::PathBuf);
    impl Drop for Gone {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _gone = Gone(disk);
    let mut jose = Node::start(&s, "J");
    jose.create_person("Jose");
    let project =
        jose.call("project.create", json!({"name": "Bulk"}))["project"].as_str().unwrap().to_string();
    let creates: Vec<Value> = (0..100)
        .map(|i| json!({"type": "item.create", "fields": {"title": format!("item {i}"), "status": "todo"}}))
        .collect();
    let t = Instant::now();
    let out = jose.call("project.append", json!({"project": project, "ops": creates}));
    let first = t.elapsed();
    let items: Vec<String> =
        out["ops"].as_array().unwrap().iter().map(|o| o["item"].as_str().unwrap().to_string()).collect();
    let sets: Vec<Value> = (0..900)
        .map(|i| {
            json!({"type": "item.set", "item": items[i % items.len()], "field": "note", "value": format!("note {i}")})
        })
        .collect();
    let t = Instant::now();
    jose.call("project.append", json!({"project": project, "ops": sets}));
    let second = t.elapsed();
    eprintln!("TIMING append-100-creates {:.1}", ms(first));
    eprintln!("TIMING append-900-sets {:.1}", ms(second));
    let st = jose.call("project.state", json!({"project": project}));
    assert_eq!(st["items"].as_array().unwrap().len(), 100);
    assert!(first + second < SECOND, "1,000 ops took {:?}", first + second);
    // Back from disk after a restart: the one write per call kept every op
    let hash = st["hash"].clone();
    jose.restart();
    assert_eq!(jose.call("project.state", json!({"project": project}))["hash"], hash);
}
