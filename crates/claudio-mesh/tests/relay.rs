//! The access token of the person's own relay (`--relay-token-file`, plan §12 question 6): read once
//! at start, a clear error when it cannot be, and never printed, in an argument or in the
//! environment. Relays here are on loopback only: nothing leaves the machine.

mod common;

use std::process::{Command, Stdio};

use common::*;
use serde_json::json;

const SECRET: &str = "relay-token-never-shown-6b1f0c";

fn run(scratch: &Scratch, args: &[&str]) -> (bool, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_claudio-mesh"))
        .arg("--socket")
        .arg(scratch.0.join("s"))
        .arg("--data-dir")
        .arg(scratch.0.join("data"))
        .args(args)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    (out.status.success(), text)
}

#[test]
fn a_missing_or_unreadable_token_file_stops_the_start_with_a_clear_error() {
    let scratch = Scratch::new("relay-missing");
    let missing = scratch.0.join("no-such-token");
    let (ok, text) = run(&scratch, &["--relay-token-file", missing.to_str().unwrap()]);
    assert!(!ok);
    assert!(text.contains("--relay-token-file") && text.contains("cannot open"), "{text}");

    // A directory opens, but holds no token
    let (ok, text) = run(&scratch, &["--relay-token-file", scratch.0.to_str().unwrap()]);
    assert!(!ok);
    assert!(text.contains("--relay-token-file") && text.contains("cannot read"), "{text}");

    let empty = scratch.0.join("empty");
    std::fs::write(&empty, "\n").unwrap();
    let (ok, text) = run(&scratch, &["--relay-token-file", empty.to_str().unwrap()]);
    assert!(!ok);
    assert!(text.contains("empty"), "{text}");
}

#[test]
fn the_token_is_refused_with_n0_or_relays_off_and_never_printed() {
    let scratch = Scratch::new("relay-n0");
    let file = scratch.0.join("token");
    std::fs::write(&file, format!("{SECRET}\n")).unwrap();
    for relay in ["n0", "off"] {
        let (ok, text) = run(&scratch, &["--relay", relay, "--relay-token-file", file.to_str().unwrap()]);
        assert!(!ok, "{relay}");
        assert!(text.contains("--relay-token-file"), "{text}");
        assert!(!text.contains(SECRET), "the token was printed: {text}");
    }
    // A malformed token is refused without its content either
    std::fs::write(&file, format!("{SECRET} {SECRET}\n")).unwrap();
    let (ok, text) = run(&scratch, &["--relay-token-file", file.to_str().unwrap()]);
    assert!(!ok);
    assert!(!text.contains(SECRET), "the token was printed: {text}");
}

#[test]
fn a_daemon_with_a_token_never_shows_it_in_its_log_arguments_environment_or_answers() {
    let scratch = Scratch::new("relay-token");
    let file = scratch.0.join("token");
    std::fs::write(&file, format!("{SECRET}\n")).unwrap();
    // A relay on loopback that nothing serves: the daemon keeps trying it, and nothing leaves the machine
    let mut a = Node::start_with(
        &scratch,
        "a",
        &[
            "--bind",
            "127.0.0.1:0",
            "--relay",
            "http://127.0.0.1:9",
            "--relay-token-file",
            file.to_str().unwrap(),
        ],
    );
    let status = a.call("identity.status", json!({}));
    assert!(!status.to_string().contains(SECRET));
    let pid = a.pid().unwrap();
    for what in ["cmdline", "environ"] {
        let raw = std::fs::read(format!("/proc/{pid}/{what}")).unwrap_or_default();
        assert!(!String::from_utf8_lossy(&raw).contains(SECRET), "the token is in the daemon's {what}");
    }
    a.stop();
    let log = a.log();
    assert!(log.contains("ready"), "{log}");
    assert!(!log.contains(SECRET), "the token was logged: {log}");
}
