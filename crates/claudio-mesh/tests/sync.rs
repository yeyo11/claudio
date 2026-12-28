//! Shared projects moving between daemons: through per-device git refs sealed with age, against a
//! local bare repository, with the devices offline in turn; live over iroh on loopback; and a removed
//! member who is cut off from both.
//!
//! Timings are printed as `TIMING <name> <ms>` (run with `--nocapture`); docs/mesh-projects.md
//! records them.

mod common;

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use common::*;
use serde_json::{Value, json};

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

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap()
}

fn bare_remote(s: &Scratch) -> String {
    let remote = s.0.join("remote.git");
    git(&s.0, &["init", "--bare", "--quiet", remote.to_str().unwrap()]);
    remote.to_str().unwrap().to_string()
}

fn sync(n: &mut Node, project: &str) -> Value {
    let t = Instant::now();
    let r = n.call("project.sync", json!({"project": project}));
    eprintln!("TIMING sync-round-{} {:.1}", n.name, ms(t.elapsed()));
    r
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

/// Polls until `cond` holds, or fails after `timeout`.
fn until(what: &str, timeout: Duration, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !cond() {
        assert!(Instant::now() < deadline, "{what}: not within {timeout:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_device_offline_catches_up_through_the_refs() {
    let s = Scratch::new("sync-refs");
    let remote = bare_remote(&s);
    let mut jose = node(&s, "J", "Jose");
    let mut ana = node(&s, "A", "Ana");
    let ana_person = person_of(&mut ana);
    let jose_dev = jose.id();
    let ana_dev = ana.id();

    let project = jose.call("project.create", json!({"name": "Board", "remote": remote}))["project"]
        .as_str()
        .unwrap()
        .to_string();
    let ticket = jose.call(
        "project.invite",
        json!({"project": project, "person": ana_person, "name": "Ana", "ttlMs": 600_000}),
    )["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    jose.call(
        "project.append",
        json!({"project": project, "ops": [
            {"type": "item.create", "fields": {"title": "Plan", "status": "todo"}},
            {"type": "post", "text": "kick-off"},
        ]}),
    );
    // Jose's first round: a root batch sealed to his one device, since he knows no device of Ana's
    let r = sync(&mut jose, &project);
    assert_eq!(r["pushed"], json!(true), "{r}");
    assert_eq!(r["rerooted"], json!(true), "{r}");
    assert_eq!(r["sealedTo"], json!(1), "{r}");
    let e = jose.call_err("project.sync", json!({"project": "ab".repeat(32)}));
    assert_eq!(reason(&e), "no-such-project");
    jose.stop();

    // Ana joins while Jose is off; his batch was not sealed to her, hers is sealed to both: her
    // device and his, which the invite named
    ana.call("project.join", json!({"ticket": ticket}));
    let out = ana.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "Draft", "status": "backlog"}}]}),
    );
    let draft = out["ops"][0]["item"].as_str().unwrap().to_string();
    let r = sync(&mut ana, &project);
    assert_eq!(r["refs"], json!(1), "{r}");
    assert_eq!(r["unreadable"], json!(1), "{r}");
    assert_eq!(r["ops"], json!(0), "{r}");
    assert_eq!(r["sealedTo"], json!(2), "{r}");
    assert_eq!(r["pushed"], json!(true), "{r}");
    ana.stop();

    // Jose back: he reads Ana's ref, learns her device, and starts his own over for her
    jose.restart();
    let r = sync(&mut jose, &project);
    assert_eq!(r["unreadable"], json!(0), "{r}");
    assert_eq!(r["ops"], json!(2), "her device op and her item: {r}");
    assert_eq!(r["rerooted"], json!(true), "{r}");
    assert_eq!(r["sealedTo"], json!(2), "{r}");
    assert_eq!(titles(&mut jose, &project), ["Draft", "Plan"]);
    jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.comment", "item": draft, "text": "looks good"}]}),
    );
    let r = sync(&mut jose, &project);
    assert_eq!(r["rerooted"], json!(false), "a new batch on top: {r}");
    assert_eq!(r["pushed"], json!(true), "{r}");
    // Nothing new: no batch
    let r = sync(&mut jose, &project);
    assert_eq!(r["pushed"], json!(false), "{r}");
    let jose_hash = hash(&mut jose, &project);
    jose.stop();

    // Ana back: she reads Jose's ref from its new root, and both show the same
    ana.restart();
    let r = sync(&mut ana, &project);
    assert_eq!(r["unreadable"], json!(0), "{r}");
    assert_eq!(r["ops"], json!(4), "device, item, post, comment: {r}");
    assert_eq!(hash(&mut ana, &project), jose_hash);
    let st = ana.call("project.state", json!({"project": project}));
    let item = st["items"].as_array().unwrap().iter().find(|i| i["id"] == json!(draft)).unwrap().clone();
    assert_eq!(item["comments"][0]["text"], json!("looks good"), "{item}");

    // The remote: one ref per device, opaque names, and nothing a plain clone sees
    let refs = git(&s.0, &["ls-remote", &remote, "refs/claudio/*"]);
    let names: Vec<&str> = refs.lines().map(|l| l.split('\t').nth(1).unwrap()).collect();
    assert_eq!(names.len(), 2, "{refs}");
    for n in &names {
        assert!(!n.contains(&project) && !n.contains(&jose_dev) && !n.contains(&ana_dev), "{n}");
    }
    git(&s.0, &["clone", "--quiet", &remote, "clone"]);
    assert_eq!(git(&s.0.join("clone"), &["for-each-ref", "refs/claudio"]), "");
    let meta = git(&s.0, &["--git-dir", &remote, "log", "--format=%an %ae %at %s", "--all"]);
    assert!(meta.lines().all(|l| l == "claudio claudio@mesh.invalid 0 claudio"), "{meta}");

    // The daemon's own repository and its state stay this user's
    use std::os::unix::fs::PermissionsExt;
    let pdir = ana.data.join("projects").join(&project);
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&pdir.join("git")), 0o700);
    assert_eq!(mode(&pdir.join("sync.json")), 0o600);
}

#[test]
fn three_members_sync_live_and_a_removed_member_reads_nothing_new() {
    let s = Scratch::new("sync-live");
    let remote = bare_remote(&s);
    let mut jose = node(&s, "J", "Jose");
    let mut ana = node(&s, "A", "Ana");
    let mut bea = node(&s, "B", "Bea");
    let (ana_person, bea_person) = (person_of(&mut ana), person_of(&mut bea));
    let (ana_dev, bea_dev) = (ana.id(), bea.id());

    let project = jose.call("project.create", json!({"name": "Live", "remote": remote}))["project"]
        .as_str()
        .unwrap()
        .to_string();
    for (n, person, name) in [(&mut ana, &ana_person, "Ana"), (&mut bea, &bea_person, "Bea")] {
        let ticket = jose.call("project.invite", json!({"project": project, "person": person, "name": name}))
            ["ticket"]
            .as_str()
            .unwrap()
            .to_string();
        let t = Instant::now();
        n.call("project.join", json!({"ticket": ticket}));
        // The new member dials the owner's device the invite named
        until("a live session with the owner", 10 * SECOND, || live_peers(n, &project).len() == 1);
        eprintln!("TIMING live-join-to-session {:.1}", ms(t.elapsed()));
    }
    until("Jose sees both", 10 * SECOND, || live_peers(&mut jose, &project).len() == 2);

    // A write reaches the others at once, relayed by Jose to whoever is not connected to Ana
    ana.events.clear();
    bea.events.clear();
    let t = Instant::now();
    let out = jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "Live", "status": "todo"}}]}),
    );
    let item = out["ops"][0]["item"].as_str().unwrap().to_string();
    let has_item =
        |p: &Value| p["project"] == json!(project) && p["items"].as_array().unwrap().contains(&json!(item));
    let (_, at) = ana.events.wait("project.changed", 5 * SECOND, has_item);
    eprintln!("TIMING live-op-to-member {:.1}", ms(at.duration_since(t)));
    bea.events.wait("project.changed", 5 * SECOND, has_item);
    let out = ana.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.comment", "item": item, "text": "on it"}]}),
    );
    let comment_hash = out["hash"].clone();
    let h = comment_hash.as_str().unwrap().to_string();
    until("all three converge", 5 * SECOND, || {
        hash(&mut jose, &project) == h && hash(&mut bea, &project) == h
    });

    // Every member's ref, each sealed to the three of them
    for n in [&mut jose, &mut ana, &mut bea] {
        let r = sync(n, &project);
        assert_eq!(r["unreadable"], json!(0), "{}: {r}", n.name);
        assert_eq!(r["sealedTo"], json!(3), "{}: {r}", n.name);
        assert_eq!(r["pushed"], json!(true), "{}: {r}", n.name);
    }

    // Jose removes Bea: her session is closed at once, Ana's daemon closes hers too, and Jose refuses
    // her daemon's dials from then on
    let t = Instant::now();
    jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "member.remove", "person": bea_person}]}),
    );
    until("Bea is cut off", 10 * SECOND, || live_peers(&mut bea, &project).is_empty());
    eprintln!("TIMING removal-to-session-closed {:.1}", ms(t.elapsed()));
    assert_eq!(live_peers(&mut jose, &project), vec![ana_dev.clone()]);
    let st = jose.call("project.syncStatus", json!({"project": project}));
    assert!(!st.to_string().contains(&bea_dev), "{st}");

    ana.events.clear();
    let out = jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "Secret", "status": "todo"}}]}),
    );
    let secret = out["ops"][0]["item"].as_str().unwrap().to_string();
    ana.events
        .wait("project.changed", 5 * SECOND, |p| p["items"].as_array().unwrap().contains(&json!(secret)));
    std::thread::sleep(3 * SECOND);
    assert!(live_peers(&mut bea, &project).is_empty(), "Bea redialled and was let in");
    assert_eq!(titles(&mut bea, &project), ["Live"]);

    // Jose's next batch is sealed to Ana and himself; Bea fetches it and cannot open it, nor Ana's
    let r = sync(&mut jose, &project);
    assert_eq!(r["sealedTo"], json!(2), "{r}");
    assert_eq!(r["rerooted"], json!(false), "removal re-keys from here on: {r}");
    let r = sync(&mut ana, &project);
    assert_eq!(r["sealedTo"], json!(2), "{r}");
    let r = sync(&mut bea, &project);
    assert!(r["unreadable"].as_u64().unwrap() >= 2, "{r}");
    assert_eq!(r["ops"], json!(0), "{r}");
    // What she had stays hers
    assert_eq!(titles(&mut bea, &project), ["Live"]);
    assert_eq!(titles(&mut ana, &project), ["Live", "Secret"]);
    assert_eq!(hash(&mut ana, &project), hash(&mut jose, &project));
}

#[test]
fn the_background_round_pushes_a_local_write() {
    let s = Scratch::new("sync-bg");
    let remote = bare_remote(&s);
    let mut jose =
        Node::start_with(&s, "J", &["--bind", "127.0.0.1:0", "--relay", "off", "--git-sync-ms", "60000"]);
    jose.create_person("Jose");
    let project = jose.call("project.create", json!({"name": "Bg", "remote": remote}))["project"]
        .as_str()
        .unwrap()
        .to_string();
    let t = Instant::now();
    jose.call("project.append", json!({"project": project, "ops": [{"type": "post", "text": "hello"}]}));
    until("a ref on the remote", 10 * SECOND, || {
        !git(&s.0, &["ls-remote", &remote, "refs/claudio/*"]).is_empty()
    });
    eprintln!("TIMING background-first-push {:.1}", ms(t.elapsed()));
    let st = jose.call("project.syncStatus", json!({"project": project}));
    until("the round recorded", 5 * SECOND, || {
        jose.call("project.syncStatus", json!({"project": project}))["git"]["last"]["ok"] == json!(true)
    });
    assert_eq!(st["remote"], json!(remote));
    // A project without a remote has nothing to sync
    let p2 = jose.call("project.create", json!({"name": "Local"}))["project"].as_str().unwrap().to_string();
    let e = jose.call_err("project.sync", json!({"project": p2}));
    assert_eq!(reason(&e), "no-remote");
}

/// `git` with `input` on its standard input.
fn git_in(dir: &Path, args: &[&str], input: &[u8]) -> String {
    use std::io::Write as _;
    let mut child = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .envs([("GIT_AUTHOR_NAME", "x"), ("GIT_AUTHOR_EMAIL", "x@x.invalid")])
        .envs([("GIT_COMMITTER_NAME", "x"), ("GIT_COMMITTER_EMAIL", "x@x.invalid")])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "git {args:?}");
    String::from_utf8(out.stdout).unwrap().trim().to_string()
}

#[test]
fn a_ref_whose_ops_never_join_is_not_read_every_round() {
    use claudio_mesh::keys::{DeviceCert, FORMAT_VERSION, pk_from_hex, pk_hex};
    use claudio_mesh::project::hlc::Hlc;
    use claudio_mesh::project::op::{Body, H, Op};
    use claudio_mesh::project::refs::{Batch, MAX_REREADS, remote_dir};
    use claudio_mesh::project::seal;

    let s = Scratch::new("sync-hostile");
    let remote = bare_remote(&s);
    let mut jose = node(&s, "J", "Jose");
    let jose_dev = jose.id();
    let project = jose.call("project.create", json!({"name": "Board", "remote": remote}))["project"]
        .as_str()
        .unwrap()
        .to_string();
    jose.call("project.append", json!({"project": project, "ops": [{"type": "post", "text": "hi"}]}));
    sync(&mut jose, &project);

    // Someone who can push to the remote writes a ref of ops sealed to Jose's device that can never
    // be taken: a stranger's, whom no `add` names
    let person = iroh::SecretKey::generate();
    let device = iroh::SecretKey::generate();
    let cert = DeviceCert::issue(&person, &device.public(), "Eve");
    let (p, members) = (pk_hex(&person.public()), "ab".repeat(32));
    let first =
        Op::signed(&device, &project, &p, 1, None, Hlc::new(1, 0), &members, None, Body::Device { cert });
    let post = Op::signed(
        &device,
        &project,
        &p,
        2,
        Some(first.id()),
        Hlc::new(2, 0),
        &members,
        None,
        Body::Post { text: "let me in".into() },
    );
    let batch = Batch {
        v: FORMAT_VERSION,
        project: H::new(project.clone()),
        device: H::new(pk_hex(&device.public())),
        root: true,
        after_seq: 0,
        ops: vec![first, post],
        entries: Vec::new(),
        roster: Vec::new(),
    };
    let to = seal::recipient(&pk_from_hex(&jose_dev).unwrap()).unwrap();
    let sealed = seal::seal(&[to], &batch.encode()).unwrap();
    let blob = git_in(&s.0, &["--git-dir", &remote, "hash-object", "-w", "--stdin"], &sealed);
    let tree =
        git_in(&s.0, &["--git-dir", &remote, "mktree"], format!("100644 blob {blob}\tbatch\n").as_bytes());
    let commit = git_in(&s.0, &["--git-dir", &remote, "commit-tree", tree.as_str(), "-m", "x"], b"");
    let name = format!("{}/{}", remote_dir(&project), "0".repeat(32));
    git(&s.0, &["--git-dir", &remote, "update-ref", &name, &commit]);

    // Read a few rounds in a row, its ops waiting, then left alone until it moves
    for round in 0..MAX_REREADS {
        let r = sync(&mut jose, &project);
        assert_eq!(r["refs"], json!(1), "round {round}: {r}");
        assert_eq!(r["ops"], json!(0), "round {round}: {r}");
    }
    let r = sync(&mut jose, &project);
    assert_eq!(r["refs"], json!(0), "{r}");
    assert_eq!(r["batches"], json!(0), "{r}");
    let st = jose.call("project.state", json!({"project": project}));
    assert_eq!(st["counts"]["pending"], json!(2), "{st}");
}

fn project_of(n: &mut Node, remote: &str) -> String {
    n.call("project.create", json!({"name": "Board", "remote": remote}))["project"]
        .as_str()
        .unwrap()
        .to_string()
}

fn post(n: &mut Node, project: &str, text: &str) {
    n.call("project.append", json!({"project": project, "ops": [{"type": "post", "text": text}]}));
}

/// The commit a ref points at on the remote, if it is there.
fn remote_tip(s: &Scratch, remote: &str, name: &str) -> Option<String> {
    let out = git(&s.0, &["ls-remote", remote, name]);
    out.lines().next().map(|l| l.split('\t').next().unwrap().to_string())
}

/// Spike S2 (plan §7.6d): a host refused a push of a blob over its limit, and the daemon took the
/// refusal for another history, started its ref over and pushed again, refused again, every round.
/// A refusal is now `push-refused` with the host's words, and the same push is not tried again until
/// something new is written.
#[test]
fn a_push_the_host_refuses_is_reported_and_not_retried() {
    let s = Scratch::new("sync-refused");
    let remote = bare_remote(&s);
    // The host's rule: no pack over 100 bytes
    let config = Path::new(&remote).join("config");
    let mut c = std::fs::read_to_string(&config).unwrap();
    c.push_str("[receive]\n\tmaxInputSize = 100\n");
    std::fs::write(&config, &c).unwrap();
    let mut jose = node(&s, "J", "Jose");
    let project = project_of(&mut jose, &remote);
    post(&mut jose, &project, "hello");

    let e = jose.call_err("project.sync", json!({"project": project}));
    assert_eq!(reason(&e), "push-refused", "{e}");
    let message = e["message"].as_str().unwrap().to_string();
    assert!(message.contains("the host refused the push"), "{message}");
    let st = jose.call("project.syncStatus", json!({"project": project}));
    assert_eq!(st["git"]["refused"]["message"], json!(message), "{st}");
    assert_eq!(st["git"]["last"]["report"]["reason"], json!("push-refused"), "{st}");
    // Not started over: this device's own ref was put back where the last push left it (nowhere)
    let local = jose.data.join("projects").join(&project).join("git");
    let mine = git(&local, &["--git-dir", local.to_str().unwrap(), "for-each-ref", "refs/claudio"]);
    assert_eq!(mine, "", "{mine}");
    // The same push is not tried again: the answer comes without asking the host
    let e = jose.call_err("project.sync", json!({"project": project}));
    assert_eq!(reason(&e), "push-refused");
    assert_eq!(e["message"], json!(message));
    assert_eq!(remote_tip(&s, &remote, "refs/claudio/*"), None);

    // The host lifts its rule and something new is written: pushed, the refusal forgotten
    std::fs::write(&config, c.replace("maxInputSize = 100", "maxInputSize = 0")).unwrap();
    post(&mut jose, &project, "again");
    let r = sync(&mut jose, &project);
    assert_eq!(r["pushed"], json!(true), "{r}");
    let st = jose.call("project.syncStatus", json!({"project": project}));
    assert_eq!(st["git"]["refused"], Value::Null, "{st}");
}

/// Spike S2 (plan §7.6d): hosts protect none of these refs, so a member with push rights can delete
/// or rewind another device's. The device puts its own back at its next round, not at its next write.
#[test]
fn a_device_pushes_its_ref_again_when_it_is_missing_or_behind() {
    use claudio_mesh::project::refs::own_ref;

    let s = Scratch::new("sync-repair");
    let remote = bare_remote(&s);
    let mut jose = node(&s, "J", "Jose");
    let dev = jose.id();
    let project = project_of(&mut jose, &remote);
    let name = own_ref(&project, &dev);
    post(&mut jose, &project, "one");
    sync(&mut jose, &project);
    let first = remote_tip(&s, &remote, &name).unwrap();
    post(&mut jose, &project, "two");
    let r = sync(&mut jose, &project);
    assert_eq!(r["rerooted"], json!(false), "{r}");
    let tip = remote_tip(&s, &remote, &name).unwrap();
    let r = sync(&mut jose, &project);
    assert_eq!((r["pushed"].clone(), r["repaired"].clone()), (json!(false), json!(false)), "{r}");

    // Deleted on the remote: back, the same commit, with nothing new written
    git(&s.0, &["--git-dir", &remote, "update-ref", "-d", &name]);
    let r = sync(&mut jose, &project);
    assert_eq!(r["repaired"], json!(true), "{r}");
    assert_eq!(r["rerooted"], json!(false), "{r}");
    assert_eq!(remote_tip(&s, &remote, &name).as_deref(), Some(tip.as_str()));

    // Rewound to an older commit of its own: forward again
    git(&s.0, &["--git-dir", &remote, "update-ref", &name, &first]);
    let r = sync(&mut jose, &project);
    assert_eq!(r["repaired"], json!(true), "{r}");
    assert_eq!(remote_tip(&s, &remote, &name).as_deref(), Some(tip.as_str()));
    let r = sync(&mut jose, &project);
    assert_eq!(r["repaired"], json!(false), "{r}");
}

/// Spike S2 (plan §7.6d): both forges refuse a blob over 100 MiB, and a ref that starts over held the
/// device's whole log in one. A sealed batch now stays within 32 MiB: a log larger than that is
/// written as several commits, on the first push and when the ref starts over for a new reader.
#[test]
fn a_log_over_32_mib_is_written_as_several_commits_and_read_back_whole() {
    use claudio_mesh::project::refs::{MAX_BATCH, own_ref};

    let s = Scratch::new("sync-split");
    let remote = bare_remote(&s);
    let mut jose = node(&s, "J", "Jose");
    let mut ana = node(&s, "A", "Ana");
    let ana_person = person_of(&mut ana);
    let jose_dev = jose.id();
    let project = project_of(&mut jose, &remote);
    let ticket = jose.call(
        "project.invite",
        json!({"project": project, "person": ana_person, "name": "Ana", "ttlMs": 600_000}),
    )["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    let out = jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "Big", "status": "todo"}}]}),
    );
    let item = out["ops"][0]["item"].as_str().unwrap().to_string();
    // 150 values of 240 KB: about 36 MB of ops, three to a call (a request line is at most 1 MiB)
    for i in 0..50 {
        let ops: Vec<Value> = (0..3)
            .map(|j| {
                let v = format!("{i:03}{j}").repeat(60_000);
                json!({"type": "item.set", "item": item, "field": format!("f{j}"), "value": v})
            })
            .collect();
        jose.call("project.append", json!({"project": project, "ops": ops}));
    }
    let blobs = |s: &Scratch| -> Vec<usize> {
        let tip = remote_tip(s, &remote, &own_ref(&project, &jose_dev)).unwrap();
        git(&s.0, &["--git-dir", &remote, "rev-list", &tip])
            .lines()
            .map(|c| {
                git(&s.0, &["--git-dir", &remote, "cat-file", "-s", &format!("{c}:batch")])
                    .trim()
                    .parse()
                    .unwrap()
            })
            .collect()
    };
    let t = Instant::now();
    let r = sync(&mut jose, &project);
    eprintln!("TIMING split-first-push {:.1}", ms(t.elapsed()));
    assert_eq!(r["pushed"], json!(true), "{r}");
    let sizes = blobs(&s);
    assert!(sizes.len() >= 2, "{sizes:?}");
    assert!(sizes.iter().all(|n| *n <= MAX_BATCH), "{sizes:?}");
    assert!(sizes.iter().sum::<usize>() > MAX_BATCH, "{sizes:?}");
    let jose_hash = hash(&mut jose, &project);
    jose.stop();

    // Ana joins; Jose starts his ref over for her, split again; she reads it whole
    ana.call("project.join", json!({"ticket": ticket}));
    sync(&mut ana, &project);
    ana.stop();
    jose.restart();
    let r = sync(&mut jose, &project);
    assert_eq!(r["rerooted"], json!(true), "{r}");
    let sizes = blobs(&s);
    assert!(sizes.len() >= 2 && sizes.iter().all(|n| *n <= MAX_BATCH), "{sizes:?}");
    jose.stop();
    ana.restart();
    let r = sync(&mut ana, &project);
    assert_eq!(r["unreadable"], json!(0), "{r}");
    assert_eq!(r["ops"], json!(152), "his device op, the item and 150 values: {r}");
    assert_eq!(hash(&mut ana, &project), jose_hash);
}

/// CLAUDIO-3: a daemon killed for not answering the core's liveness probe, again at every start. A
/// device reading a large log in one refs round must keep answering: the probe (an unknown method)
/// needs only a free runtime worker, and the core's own `project.*` calls keep arriving meanwhile.
/// `taskset -c 0-3` gives it the four workers of a small machine.
#[test]
fn a_large_refs_round_leaves_the_daemon_answering() {
    let s = Scratch::new("sync-large-round");
    let remote = bare_remote(&s);
    let mut jose = node(&s, "J", "Jose");
    let mut ana = node(&s, "A", "Ana");
    let ana_person = person_of(&mut ana);
    let project = project_of(&mut jose, &remote);
    let ticket = jose.call(
        "project.invite",
        json!({"project": project, "person": ana_person, "name": "Ana", "ttlMs": 600_000}),
    )["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    let out = jose.call(
        "project.append",
        json!({"project": project, "ops": [{"type": "item.create", "fields": {"title": "Big", "status": "todo"}}]}),
    );
    let item = out["ops"][0]["item"].as_str().unwrap().to_string();
    sync(&mut jose, &project);
    jose.stop();
    // Ana joins, and Jose starts his ref over for her while his log is still small: no daemon here
    // starts with the large log, which a debug build takes longer to load than a start may take
    ana.call("project.join", json!({"ticket": ticket}));
    sync(&mut ana, &project);
    ana.stop();
    jose.restart();
    let r = sync(&mut jose, &project);
    assert_eq!(r["rerooted"], json!(true), "{r}");
    // 200,000 small ops: before the fix the round's decoding (2 s) and its ingest under the projects'
    // lock (4 s) held the runtime, and a probe waited over 5 s, the core's limit
    let (calls, per) = (2_000, 100);
    for i in 0..calls {
        let ops: Vec<Value> = (0..per)
            .map(|j| json!({"type": "item.set", "item": item, "field": format!("f{}", j % 3), "value": format!("{i:03}{j}").repeat(10)}))
            .collect();
        jose.call("project.append", json!({"project": project, "ops": ops}));
    }
    // Sealing the whole log takes a debug build longer than a call's usual 30 s
    jose.rpc.stream_timeout(Duration::from_secs(600));
    let r = sync(&mut jose, &project);
    assert_eq!(r["pushed"], json!(true), "{r}");
    jose.stop();
    ana.restart();

    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    // The core's calls on the projects, as they keep coming while the round runs
    let callers: Vec<_> = (0..2)
        .map(|_| {
            let (socket, project, done) = (ana.socket.clone(), project.clone(), done.clone());
            std::thread::spawn(move || {
                let mut c = Client::connect(&socket);
                while !done.load(std::sync::atomic::Ordering::Relaxed) {
                    let _ = c.call("project.state", json!({"project": project}));
                    std::thread::sleep(Duration::from_millis(50));
                }
            })
        })
        .collect();
    let round = {
        let (socket, project) = (ana.socket.clone(), project.clone());
        std::thread::spawn(move || {
            let mut c = Client::connect(&socket);
            c.stream_timeout(Duration::from_secs(600));
            let t = Instant::now();
            let r = c.call("project.sync", json!({"project": project}));
            (r, t.elapsed())
        })
    };
    let mut probe = Client::connect(&ana.socket);
    let mut worst = Duration::ZERO;
    let mut probes = 0;
    while !round.is_finished() {
        let t = Instant::now();
        let _ = probe.call("core.liveness", json!({}));
        worst = worst.max(t.elapsed());
        probes += 1;
        std::thread::sleep(Duration::from_millis(100));
    }
    done.store(true, std::sync::atomic::Ordering::Relaxed);
    for c in callers {
        c.join().unwrap();
    }
    let (r, took) = round.join().unwrap();
    let r = r.unwrap();
    eprintln!("TIMING large-round {:.1} worst-probe {:.1} probes {probes}", ms(took), ms(worst));
    assert_eq!(r["unreadable"], json!(0), "{r}");
    assert!(r["ops"].as_u64().unwrap() as usize > calls * per, "{r}");
    assert!(
        worst < SECOND,
        "the liveness probe waited {:.1} ms during a {:.1} ms round",
        ms(worst),
        ms(took)
    );
}
