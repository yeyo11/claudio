//! Forwarding between real daemons on loopback, relays off: a page, a large body, an event stream
//! and a WebSocket from A's core to B's, the claim B's core receives, the version range and the
//! capacity that ride the heartbeat, a revoked device refused, and a target that restarts.
//!
//! Each core is played by the test, over the daemon's socket the way `packages/core/src/mesh/forward.ts`
//! does it. Timings are printed as `TIMING <name> <ms>` (run with `--nocapture`); the report
//! docs/reports/mesh-forwarding.md records them.

mod common;

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::channel;
use std::thread;
use std::time::{Duration, Instant};

use claudio_mesh::forward::{FORWARD_ALPN, kind};
use claudio_mesh::keys::{DeviceCert, pk_from_hex, sk_from_hex};
use claudio_mesh::wire::{Ctl, DEVICE_ALPN, close, read_frame as read_ctl, write_frame};
use common::*;
use iroh::endpoint::presets;
use iroh::{Endpoint, EndpointAddr, RelayMode};
use serde_json::{Value, json};

const SECOND: Duration = Duration::from_secs(1);

fn timing(name: &str, d: Duration) {
    eprintln!("TIMING {name} {:.3}", ms(d));
}

fn eventually(timeout: Duration, mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !check() {
        assert!(Instant::now() < deadline, "not true within {timeout:?}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn percentile(samples: &mut [Duration], p: f64) -> Duration {
    samples.sort();
    samples[((samples.len() as f64 - 1.0) * p).round() as usize]
}

// ---- the core's side of a tunnel ---------------------------------------------------------

struct Tunnel {
    r: BufReader<UnixStream>,
    w: UnixStream,
}

impl Tunnel {
    /// `forward.open` or `forward.accept`, on a connection of its own: the answer, then frames.
    fn start(socket: &Path, method: &str, params: Value) -> Result<(Value, Tunnel), Value> {
        let s = UnixStream::connect(socket).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        let mut w = s.try_clone().unwrap();
        let line = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).to_string();
        w.write_all(format!("{line}\n").as_bytes()).unwrap();
        let mut r = BufReader::new(s);
        let mut buf = String::new();
        r.read_line(&mut buf).unwrap();
        let v: Value = serde_json::from_str(&buf).unwrap_or_else(|e| panic!("{method}: {e}: {buf:?}"));
        match v.get("error") {
            Some(e) => Err(e.clone()),
            None => Ok((v["result"].clone(), Tunnel { r, w })),
        }
    }

    fn send(&mut self, k: u8, body: &[u8]) -> std::io::Result<()> {
        let mut b = Vec::with_capacity(body.len() + 5);
        b.push(k);
        b.extend_from_slice(&(body.len() as u32).to_be_bytes());
        b.extend_from_slice(body);
        self.w.write_all(&b)
    }

    fn send_json(&mut self, k: u8, v: &Value) -> std::io::Result<()> {
        self.send(k, v.to_string().as_bytes())
    }

    fn recv(&mut self) -> Option<(u8, Vec<u8>)> {
        let mut head = [0u8; 5];
        self.r.read_exact(&mut head).ok()?;
        let len = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
        let mut body = vec![0u8; len];
        self.r.read_exact(&mut body).ok()?;
        Some((head[0], body))
    }
}

#[derive(Debug)]
struct Answer {
    status: u16,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

/// The reason of an error frame or of a refused `forward.open`.
fn reason_of(v: &Value) -> String {
    v["reason"].as_str().or_else(|| v["data"]["reason"].as_str()).unwrap_or("").to_string()
}

fn open(socket: &Path, device: &str, method: &str, path: &str, headers: Value) -> Result<Tunnel, String> {
    let p = json!({"device": device, "kind": "http", "method": method, "path": path, "headers": headers, "apiVersion": 1});
    Tunnel::start(socket, "forward.open", p).map(|(_, t)| t).map_err(|e| reason_of(&e))
}

/// Reads an answer to its end; an error frame is `Err(reason)`.
fn read_answer(t: &mut Tunnel) -> Result<Answer, String> {
    let (k, b) = t.recv().ok_or("the tunnel closed before the head")?;
    if k == kind::ERROR {
        return Err(reason_of(&serde_json::from_slice(&b).unwrap()));
    }
    assert_eq!(k, kind::HEAD);
    let head: Value = serde_json::from_slice(&b).unwrap();
    let mut body = Vec::new();
    loop {
        match t.recv().ok_or("the tunnel closed inside the body")? {
            (kind::DATA, d) => body.extend_from_slice(&d),
            (kind::END, _) => break,
            (kind::ERROR, e) => return Err(reason_of(&serde_json::from_slice(&e).unwrap())),
            (k, _) => panic!("frame {k} in a body"),
        }
    }
    Ok(Answer {
        status: head["status"].as_u64().unwrap() as u16,
        headers: serde_json::from_value(head["headers"].clone()).unwrap(),
        body,
    })
}

fn request(
    socket: &Path,
    device: &str,
    method: &str,
    path: &str,
    headers: Value,
    body: &[u8],
) -> Result<Answer, String> {
    let mut t = open(socket, device, method, path, headers)?;
    for chunk in body.chunks(256 << 10) {
        if t.send(kind::DATA, chunk).is_err() {
            break;
        }
    }
    let _ = t.send(kind::END, &[]);
    read_answer(&mut t)
}

fn get(socket: &Path, device: &str, path: &str) -> Result<Answer, String> {
    request(socket, device, "GET", path, json!({}), &[])
}

// ---- a core serving forwarded requests ---------------------------------------------------

/// What the test core saw: requests taken, and event streams still open.
#[derive(Default)]
struct Seen {
    taken: AtomicUsize,
    streams: AtomicUsize,
}

/// Serves forwarded requests on `socket` until the daemon goes, answering by path.
fn serve(socket: PathBuf, current: u32, min: u32) -> Arc<Seen> {
    let seen = Arc::new(Seen::default());
    let s = UnixStream::connect(&socket).unwrap();
    let mut w = s.try_clone().unwrap();
    let line = json!({"jsonrpc": "2.0", "id": 1, "method": "forward.serve", "params": {"apiVersion": {"current": current, "min": min}}});
    w.write_all(format!("{line}\n").as_bytes()).unwrap();
    let (ready, is_ready) = channel();
    let seen2 = seen.clone();
    thread::spawn(move || {
        let _keep = w;
        for line in BufReader::new(s).lines() {
            let Ok(line) = line else { break };
            let v: Value = serde_json::from_str(&line).unwrap();
            if v["id"] == json!(1) {
                assert!(v.get("error").is_none(), "forward.serve: {v}");
                let _ = ready.send(());
            }
            if v["method"] == json!("forward.incoming") {
                let id = v["params"]["id"].as_str().unwrap().to_string();
                let (socket, seen) = (socket.clone(), seen2.clone());
                thread::spawn(move || answer(&socket, &id, &seen));
            }
        }
    });
    is_ready.recv_timeout(10 * SECOND).expect("forward.serve answered");
    seen
}

fn answer(socket: &Path, id: &str, seen: &Seen) {
    let Ok((req, mut t)) = Tunnel::start(socket, "forward.accept", json!({"id": id})) else { return };
    seen.taken.fetch_add(1, Ordering::Relaxed);
    let path = req["path"].as_str().unwrap().to_string();
    let head = |t: &mut Tunnel, status: u16, ct: &str| {
        t.send_json(
            kind::HEAD,
            &json!({"status": status, "headers": {"content-type": ct, "set-cookie": "s=1"}}),
        )
    };
    match path.split('?').next().unwrap() {
        "/api/meta" => {
            let _ = head(&mut t, 200, "application/json");
            let _ = t.send(kind::DATA, br#"{"version":"test"}"#);
            let _ = t.send(kind::END, &[]);
        }
        "/api/whoami" => {
            let _ = head(&mut t, 200, "application/json");
            let _ = t.send_json(
                kind::DATA,
                &json!({"from": req["from"], "headers": req["headers"], "method": req["method"]}),
            );
            let _ = t.send(kind::END, &[]);
        }
        "/api/echo" => {
            let mut body = Vec::new();
            loop {
                match t.recv() {
                    Some((kind::DATA, d)) => body.extend_from_slice(&d),
                    Some((kind::END, _)) => break,
                    _ => return,
                }
            }
            let _ = head(&mut t, 200, "application/octet-stream");
            for c in body.chunks(64 << 10) {
                let _ = t.send(kind::DATA, c);
            }
            let _ = t.send(kind::END, &[]);
        }
        "/api/blob" => {
            // `?kb=N` bytes in pieces of 64 KiB; `&len=1` says the length in the head
            let kb: usize =
                path.split("kb=").nth(1).and_then(|n| n.split('&').next()?.parse().ok()).unwrap_or(1);
            let mut headers = json!({"content-type": "application/octet-stream"});
            if path.contains("len=1") {
                headers["content-length"] = json!((kb << 10).to_string());
            }
            let _ = t.send_json(kind::HEAD, &json!({"status": 200, "headers": headers}));
            let body = vec![7u8; kb << 10];
            for c in body.chunks(64 << 10) {
                if t.send(kind::DATA, c).is_err() {
                    return;
                }
            }
            let _ = t.send(kind::END, &[]);
        }
        "/api/events" => {
            // `?n=5` ends after five events; otherwise it streams until the asker is gone
            let n: Option<u64> = path.split_once("?n=").and_then(|(_, n)| n.parse().ok());
            let _ = head(&mut t, 200, "text/event-stream");
            seen.streams.fetch_add(1, Ordering::Relaxed);
            let mut i = 0u64;
            loop {
                if n.is_some_and(|n| i >= n) {
                    let _ = t.send(kind::END, &[]);
                    break;
                }
                if t.send(kind::DATA, format!("id: {i}\ndata: {i}\n\n").as_bytes()).is_err() {
                    break;
                }
                i += 1;
                thread::sleep(Duration::from_millis(20));
            }
            seen.streams.fetch_sub(1, Ordering::Relaxed);
        }
        "/api/terminal" => {
            let _ = t.send_json(kind::HEAD, &json!({"status": 101, "headers": {}}));
            while let Some((k, b)) = t.recv() {
                match k {
                    kind::WS_TEXT | kind::WS_BINARY => {
                        let _ = t.send(k, &b);
                    }
                    kind::WS_CLOSE => {
                        let _ = t.send(kind::WS_CLOSE, &b);
                        break;
                    }
                    _ => break,
                }
            }
        }
        _ => {
            let _ = head(&mut t, 404, "text/plain");
            let _ = t.send(kind::END, &[]);
        }
    }
}

/// A local HTTP/1.1 server on loopback answering every request with `page`, connections kept alive:
/// the baseline a forwarded page is measured against.
fn direct_http_server(page: &'static [u8]) -> std::net::SocketAddr {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut conn) = conn else { break };
            conn.set_nodelay(true).unwrap();
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let mut got = Vec::new();
                while let Ok(n) = conn.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    got.extend_from_slice(&buf[..n]);
                    while let Some(end) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                        got.drain(..end + 4);
                        let head = format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n",
                            page.len()
                        );
                        if conn.write_all(&[head.as_bytes(), page].concat()).is_err() {
                            return;
                        }
                    }
                }
            });
        }
    });
    addr
}

// ---- devices -----------------------------------------------------------------------------

/// A created the person, B enrolled by its code; both online.
fn pair(s: &Scratch, a_args: &[&str]) -> (Node, Node, String, String) {
    let mut a = Node::start_with(s, "A", a_args);
    a.create_person("Jose");
    let mut b = Node::start(s, "B");
    enrol(&mut a, &mut b, json!({}));
    let (a_id, b_id) = (a.id(), b.id());
    wait_online(&mut a, &b_id);
    (a, b, a_id, b_id)
}

fn presence_of(n: &mut Node, device: &str) -> Value {
    n.call("presence.list", json!({}))["devices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["device"] == json!(device))
        .cloned()
        .unwrap_or(Value::Null)
}

const LOOPBACK: &[&str] = &["--bind", "127.0.0.1:0", "--relay", "off"];

#[test]
fn a_page_a_large_body_an_event_stream_and_a_websocket_reach_the_other_device() {
    let s = Scratch::new("fwd");
    let mut args = LOOPBACK.to_vec();
    args.extend(["--forward-max-body", "12582912"]);
    let (mut a, b, a_id, b_id) = pair(&s, &args);
    let seen = serve(b.socket.clone(), 1, 1);
    eventually(5 * SECOND, || presence_of(&mut a, &b_id)["apiVersion"] == json!({"current": 1, "min": 1}));
    assert_eq!(presence_of(&mut a, &b_id)["via"], json!("direct"));

    // A page; the head keeps only the headers that may travel
    let t0 = Instant::now();
    let page = get(&a.socket, &b_id, "/api/meta").unwrap();
    timing("first forwarded page (dials the forwarding connection)", t0.elapsed());
    assert_eq!(page.status, 200);
    assert_eq!(page.body, br#"{"version":"test"}"#);
    assert_eq!(page.headers.keys().collect::<Vec<_>>(), vec!["content-type"], "no cookie travels back");

    // The claim B's core receives, and the headers that reach it: none that could pass for it
    let who = request(
        &a.socket,
        &b_id,
        "GET",
        "/api/whoami",
        json!({"authorization": "Bearer owner", "x-claudio-device": "forged", "cookie": "s=1", "accept": "application/json"}),
        &[],
    )
    .unwrap();
    let who: Value = serde_json::from_slice(&who.body).unwrap();
    assert_eq!(who["from"]["device"], json!(a_id));
    assert_eq!(who["from"]["deviceName"], json!("A"));
    assert!(who["from"]["person"].is_string());
    assert_eq!(who["headers"], json!({"accept": "application/json"}));

    // Latency of a small page, kept-alive forwarding connection, against the same page asked
    // directly of a local HTTP server on a kept-alive connection (what the entry core does for
    // its own pages)
    let direct = direct_http_server(br#"{"version":"test"}"#);
    let mut conn = std::net::TcpStream::connect(direct).unwrap();
    conn.set_nodelay(true).unwrap();
    let mut direct_get = || {
        conn.write_all(b"GET /api/meta HTTP/1.1\r\nhost: localhost\r\n\r\n").unwrap();
        let mut buf = [0u8; 512];
        let mut got = Vec::new();
        while !got.ends_with(br#"{"version":"test"}"#) {
            let n = conn.read(&mut buf).unwrap();
            assert!(n > 0);
            got.extend_from_slice(&buf[..n]);
        }
    };
    for _ in 0..20 {
        direct_get();
        get(&a.socket, &b_id, "/api/meta").unwrap();
    }
    let mut direct_ms: Vec<Duration> = (0..300)
        .map(|_| {
            let t = Instant::now();
            direct_get();
            t.elapsed()
        })
        .collect();
    let mut samples: Vec<Duration> = (0..300)
        .map(|_| {
            let t = Instant::now();
            get(&a.socket, &b_id, "/api/meta").unwrap();
            t.elapsed()
        })
        .collect();
    timing("direct local HTTP page p50", percentile(&mut direct_ms, 0.5));
    timing("direct local HTTP page p90", percentile(&mut direct_ms, 0.9));
    timing("forwarded page p50", percentile(&mut samples, 0.5));
    timing("forwarded page p90", percentile(&mut samples, 0.9));

    // A large body both ways (8 MiB up, echoed back)
    let big: Vec<u8> = (0..8 << 20).map(|i: u32| (i % 251) as u8).collect();
    let t = Instant::now();
    let echoed = request(
        &a.socket,
        &b_id,
        "POST",
        "/api/echo",
        json!({"content-type": "application/octet-stream"}),
        &big,
    )
    .unwrap();
    timing("8 MiB up and back", t.elapsed());
    assert_eq!(echoed.status, 200);
    assert!(echoed.body == big, "the body came back whole");
    // Over the limit (12 MiB here): refused, and the device's core is not left waiting
    let huge = vec![1u8; 13 << 20];
    assert_eq!(request(&a.socket, &b_id, "POST", "/api/echo", json!({}), &huge).unwrap_err(), "too-large");

    // An event stream: each event arrives as the core writes it
    let mut t =
        open(&a.socket, &b_id, "GET", "/api/events?n=5", json!({"accept": "text/event-stream"})).unwrap();
    let opened = Instant::now();
    t.send(kind::END, &[]).unwrap();
    let (k, head) = t.recv().unwrap();
    assert_eq!(k, kind::HEAD);
    assert_eq!(
        serde_json::from_slice::<Value>(&head).unwrap()["headers"]["content-type"],
        json!("text/event-stream")
    );
    let mut events = Vec::new();
    let mut first = None;
    loop {
        match t.recv().unwrap() {
            (kind::DATA, d) => {
                first.get_or_insert(opened.elapsed());
                events.push(String::from_utf8(d).unwrap());
            }
            (kind::END, _) => break,
            other => panic!("{other:?}"),
        }
    }
    timing("event stream: open to first event", first.unwrap());
    assert_eq!(events.len(), 5);
    assert_eq!(events[4], "id: 4\ndata: 4\n\n");

    // A WebSocket: upgraded by the target's core, then messages both ways
    let p = json!({"device": b_id, "kind": "ws", "method": "GET", "path": "/api/terminal", "headers": {"sec-websocket-protocol": "claudio"}, "apiVersion": 1});
    let (_, mut ws) = Tunnel::start(&a.socket, "forward.open", p).unwrap();
    let (k, head) = ws.recv().unwrap();
    assert_eq!(
        (k, serde_json::from_slice::<Value>(&head).unwrap()["status"].clone()),
        (kind::HEAD, json!(101))
    );
    let mut rtts: Vec<Duration> = (0..100)
        .map(|i| {
            let t = Instant::now();
            ws.send(kind::WS_TEXT, format!("ls {i}").as_bytes()).unwrap();
            assert_eq!(ws.recv().unwrap(), (kind::WS_TEXT, format!("ls {i}").into_bytes()));
            t.elapsed()
        })
        .collect();
    timing("websocket echo p50", percentile(&mut rtts, 0.5));
    ws.send(kind::WS_BINARY, &[0, 159, 146, 150]).unwrap();
    assert_eq!(ws.recv().unwrap(), (kind::WS_BINARY, vec![0, 159, 146, 150]));
    ws.send_json(kind::WS_CLOSE, &json!({"code": 1000, "reason": "bye"})).unwrap();
    let (k, b) = ws.recv().unwrap();
    assert_eq!(
        (k, serde_json::from_slice::<Value>(&b).unwrap()["code"].clone()),
        (kind::WS_CLOSE, json!(1000))
    );
    assert!(ws.recv().is_none(), "the tunnel ends after the close both ways");

    // A path the gateway's rules refuse is answered before any device is reached
    assert_eq!(get(&a.socket, &b_id, "/api/../secrets").unwrap_err(), "bad-path");
    assert_eq!(get(&a.socket, &b_id, "/api/servers/x/api/meta").unwrap_err(), "bad-path");
    assert!(seen.taken.load(Ordering::Relaxed) >= 205);
    drop(b);
}

#[test]
fn the_version_range_and_the_capacity_ride_the_heartbeat() {
    let s = Scratch::new("fwd-status");
    let (mut a, mut b, a_id, b_id) = pair(&s, LOOPBACK);
    // B's core does not serve yet: its device answers so, at once
    assert!(presence_of(&mut a, &b_id)["apiVersion"].is_null());
    assert_eq!(get(&a.socket, &b_id, "/api/meta").unwrap_err(), "not-serving");

    // B's core serves API versions 2 to 3: a web that speaks 1 is refused before any stream, and
    // by the target too when the entry did not know the range yet
    let _seen = serve(b.socket.clone(), 3, 2);
    eventually(5 * SECOND, || presence_of(&mut a, &b_id)["apiVersion"] == json!({"current": 3, "min": 2}));
    let e = open(&a.socket, &b_id, "GET", "/api/meta", json!({})).err();
    assert_eq!(e.as_deref(), Some("version-mismatch"));
    let p = json!({"device": b_id, "kind": "http", "method": "GET", "path": "/api/meta", "apiVersion": 3});
    let (_, mut t) = Tunnel::start(&a.socket, "forward.open", p).unwrap();
    t.send(kind::END, &[]).unwrap();
    assert_eq!(read_answer(&mut t).unwrap().status, 200);

    // A's capacity reaches B within a heartbeat or two; a reading of the wrong shape is refused
    let bad = a.call_err("capacity.report", json!({"cpus": 0, "load1": 0.1, "memTotalBytes": 1, "memAvailableBytes": 1, "runSlots": 1, "runsActive": 0}));
    assert_eq!(reason(&bad), "bad-params");
    let t0 = Instant::now();
    a.call(
        "capacity.report",
        json!({"cpus": 8, "load1": 0.75, "memTotalBytes": 16u64 << 30, "memAvailableBytes": 6u64 << 30, "runSlots": 4, "runsActive": 1}),
    );
    eventually(5 * SECOND, || presence_of(&mut b, &a_id)["capacity"]["runSlotsFree"] == json!(3));
    timing("capacity seen on the other device", t0.elapsed());
    let cap = presence_of(&mut b, &a_id)["capacity"].clone();
    assert_eq!(cap["cpus"], json!(8));
    assert_eq!(cap["memAvailableBytes"], json!(6u64 << 30));
    assert!(cap["atMs"].as_u64().unwrap() > 0);
    // B never reported one: A shows none
    assert!(presence_of(&mut a, &b_id)["capacity"].is_null());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_revoked_device_is_refused_and_its_forwarded_streams_end() {
    let s = Scratch::new("fwd-revoke");
    let (mut a, mut b, mut c, a_id, b_id, c_id, seen_c) = tokio::task::block_in_place(|| {
        let (mut a, mut b, a_id, b_id) = pair(&s, LOOPBACK);
        let mut c = Node::start(&s, "C");
        enrol(&mut a, &mut c, json!({}));
        let c_id = c.id();
        wait_online(&mut b, &c_id);
        let seen_c = serve(c.socket.clone(), 1, 1);
        let _ = serve(a.socket.clone(), 1, 1);
        eventually(5 * SECOND, || !presence_of(&mut b, &c_id)["apiVersion"].is_null());
        (a, b, c, a_id, b_id, c_id, seen_c)
    });

    // B streams from C, then the person revokes B on A
    let mut stream = tokio::task::block_in_place(|| {
        let mut t = open(&b.socket, &c_id, "GET", "/api/events", json!({})).unwrap();
        t.send(kind::END, &[]).unwrap();
        assert_eq!(t.recv().unwrap().0, kind::HEAD);
        assert_eq!(t.recv().unwrap().0, kind::DATA);
        t
    });
    let revoked_at = Instant::now();
    tokio::task::block_in_place(|| a.call("devices.revoke", json!({"device": b_id, "reason": "lost"})));
    let ended = tokio::task::block_in_place(|| {
        loop {
            match stream.recv() {
                Some((kind::DATA, _)) => continue,
                other => break other,
            }
        }
    });
    timing("a revoked device's forwarded stream ended", revoked_at.elapsed());
    assert!(matches!(ended, None | Some((kind::ERROR, _))), "{ended:?}");
    tokio::task::block_in_place(|| {
        // C's core is no longer streaming to it
        eventually(5 * SECOND, || seen_c.streams.load(Ordering::Relaxed) == 0);
        // Nobody forwards to B, and B forwards to nobody
        assert_eq!(
            open(&c.socket, &b_id, "GET", "/api/meta", json!({})).err().as_deref(),
            Some("device-revoked")
        );
        assert_eq!(
            open(&a.socket, &b_id, "GET", "/api/meta", json!({})).err().as_deref(),
            Some("device-revoked")
        );
        eventually(5 * SECOND, || b.call("identity.status", json!({}))["state"] == json!("revoked"));
        assert_eq!(
            open(&b.socket, &a_id, "GET", "/api/meta", json!({})).err().as_deref(),
            Some("not-enrolled")
        );
    });

    // B's key with B's own certificate, which a stale B could still show, dials C's forwarding ALPN:
    // admission refuses it before any byte
    let (b_key, c_addr, b_cert) = tokio::task::block_in_place(|| {
        let st = c.call("identity.status", json!({}));
        let state: Value =
            serde_json::from_slice(&std::fs::read(b.data.join("state.json")).unwrap()).unwrap();
        let cert: DeviceCert = serde_json::from_value(state["cert"].clone()).unwrap();
        (
            b.device_key.clone().unwrap(),
            st["addrs"][0].as_str().unwrap().parse::<std::net::SocketAddr>().unwrap(),
            cert,
        )
    });
    let ep = Endpoint::builder(presets::Minimal)
        .secret_key(sk_from_hex(&b_key).unwrap())
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .unwrap()
        .bind()
        .await
        .unwrap();
    let conn = ep
        .connect(EndpointAddr::new(pk_from_hex(&c_id).unwrap()).with_ip_addr(c_addr), FORWARD_ALPN)
        .await
        .unwrap();
    let (mut send, mut recv) = conn.open_bi().await.unwrap();
    write_frame(&mut send, &Ctl::Hello { cert: b_cert }).await.unwrap();
    // A request slipped onto a second stream without waiting gets nothing either
    if let Ok((mut s2, _)) = conn.open_bi().await {
        let _ = s2.write_all(&[kind::REQ, 0, 0, 0, 2, b'{', b'}']).await;
    }
    let mut buf = [0u8; 64];
    let read = tokio::time::timeout(Duration::from_secs(8), recv.read(&mut buf)).await;
    // Not one byte either way: the refusal drops the stream, which ends it empty, and closes the
    // connection, and whichever of the two arrives first is what the read sees
    assert!(matches!(read, Ok(Err(_) | Ok(None))), "read {read:?}");
    match tokio::time::timeout(Duration::from_secs(5), conn.closed()).await {
        Ok(iroh::endpoint::ConnectionError::ApplicationClosed(c)) => {
            assert_eq!(c.error_code, close::REFUSED.into())
        }
        other => panic!("closed with {other:?}"),
    }
    ep.close().await;
    assert_eq!(
        seen_c.taken.load(Ordering::Relaxed),
        1,
        "C's core took only the stream from before the revocation"
    );
    tokio::task::block_in_place(|| {
        assert!(c.log().contains("refused forwarding"), "{}", c.log());
        drop((a, b, c));
    });
}

#[test]
fn a_target_that_restarts_is_reached_again_and_one_that_is_off_is_answered_at_once() {
    let s = Scratch::new("fwd-restart");
    let (mut a, mut b, _a_id, b_id) = pair(&s, LOOPBACK);
    let _ = serve(b.socket.clone(), 1, 1);
    eventually(5 * SECOND, || !presence_of(&mut a, &b_id)["apiVersion"].is_null());
    assert_eq!(get(&a.socket, &b_id, "/api/meta").unwrap().status, 200);

    // A stream open when B's daemon dies: it ends once the heartbeat says B is gone, with the reason
    // that tells the core the connection was lost (a GET it may ask again, or a device not reached)
    let mut t = open(&a.socket, &b_id, "GET", "/api/events", json!({})).unwrap();
    t.send(kind::END, &[]).unwrap();
    assert_eq!(t.recv().unwrap().0, kind::HEAD);
    let killed = Instant::now();
    b.kill();
    let ended = loop {
        match t.recv() {
            Some((kind::DATA, _)) => continue,
            other => break other,
        }
    };
    timing("a forwarded stream ended after its target was killed", killed.elapsed());
    match ended {
        Some((kind::ERROR, e)) => {
            assert_eq!(reason_of(&serde_json::from_slice(&e).unwrap()), "connection-lost")
        }
        None => {}
        other => panic!("{other:?}"),
    }

    // While B is off a request is answered at once, never waited on
    eventually(10 * SECOND, || !online(&mut a, &b_id));
    let t0 = Instant::now();
    assert_eq!(get(&a.socket, &b_id, "/api/meta").unwrap_err(), "device-offline");
    let off = t0.elapsed();
    timing("device-offline answered", off);
    assert!(off < Duration::from_millis(200), "{off:?}");

    // B comes back (its core serves again) and is reached on a new forwarding connection
    let back = Instant::now();
    b.restart();
    let _ = serve(b.socket.clone(), 1, 1);
    wait_online(&mut a, &b_id);
    eventually(10 * SECOND, || get(&a.socket, &b_id, "/api/meta").is_ok_and(|p| p.status == 200));
    timing("restarted target answering a forwarded page", back.elapsed());
}

/// Both daemons treat every path as a relay path, the way two devices on different networks
/// reach each other; the rules are the same whatever carries the bytes.
fn relayed_pair(s: &Scratch, extra: &[&str]) -> (Node, Node, String) {
    let mut args = LOOPBACK.to_vec();
    args.push("--assume-relayed");
    args.extend(extra);
    let mut a = Node::start_with(s, "A", &args);
    a.create_person("Jose");
    let mut b = Node::start_with(s, "B", &args);
    enrol(&mut a, &mut b, json!({}));
    let b_id = b.id();
    wait_online(&mut a, &b_id);
    (a, b, b_id)
}

/// Spike S1 remote (plan §7.6d): n0's public relays carried about 120 KiB/s per pair, a forwarded
/// transfer of 1 MiB or more starved the heartbeat and cut itself off, and a 16 MiB body took two
/// minutes. On a relay path a body is now paced below the relay's rate, one over the relay's limit
/// is refused with a clear reason, and the entry core is told the device is reached through a relay.
#[test]
fn over_a_relay_bodies_are_paced_large_ones_refused_and_the_core_told() {
    let s = Scratch::new("fwd-relay");
    // 1 MiB/s and 256 KiB, so the test runs in a few seconds; the defaults are 64 KiB/s and 4 MiB
    let (mut a, b, b_id) =
        relayed_pair(&s, &["--relay-forward-rate", "1048576", "--relay-max-body", "262144"]);
    let _ = serve(b.socket.clone(), 1, 1);
    eventually(5 * SECOND, || !presence_of(&mut a, &b_id)["apiVersion"].is_null());
    assert_eq!(presence_of(&mut a, &b_id)["via"], json!("relay"));

    // `forward.open` says how the request travels
    let p = json!({"device": b_id, "kind": "http", "method": "GET", "path": "/api/meta", "headers": {}, "apiVersion": 1});
    let (opened, mut t) = Tunnel::start(&a.socket, "forward.open", p).unwrap();
    assert_eq!((opened["via"].clone(), opened["slow"].clone()), (json!("relay"), json!(true)), "{opened}");
    t.send(kind::END, &[]).unwrap();
    assert_eq!(read_answer(&mut t).unwrap().status, 200);

    // Paced: 240 KiB at 1 MiB/s takes a fifth of a second or more, where loopback takes a millisecond
    let t0 = Instant::now();
    let blob = get(&a.socket, &b_id, "/api/blob?kb=240").unwrap();
    let took = t0.elapsed();
    timing("240 KiB paced at 1 MiB/s", took);
    assert_eq!(blob.body.len(), 240 << 10);
    assert!(took >= Duration::from_millis(180), "{took:?}");

    // Over the relay's limit: refused before the head when the length says so, else when it gets there
    let t0 = Instant::now();
    assert_eq!(get(&a.socket, &b_id, "/api/blob?kb=512&len=1").unwrap_err(), "too-large-for-relay");
    assert!(t0.elapsed() < Duration::from_millis(500), "{:?}", t0.elapsed());
    assert_eq!(get(&a.socket, &b_id, "/api/blob?kb=512").unwrap_err(), "too-large-for-relay");
    let body = vec![1u8; 300 << 10];
    let e = request(&a.socket, &b_id, "POST", "/api/echo", json!({}), &body).unwrap_err();
    assert_eq!(e, "too-large-for-relay");
    // Under it, a body goes both ways; an event stream is never cut
    let echo = request(&a.socket, &b_id, "POST", "/api/echo", json!({}), &body[..100 << 10]).unwrap();
    assert_eq!(echo.body.len(), 100 << 10);
    let events = get(&a.socket, &b_id, "/api/events?n=5").unwrap();
    assert_eq!(events.status, 200);
    // Presence held through all of it
    assert!(online(&mut a, &b_id));
}

/// Spike S1 remote (plan §7.6d): on a relay path the heartbeat waited up to 9 s behind a forwarded
/// transfer, and the 3 s window took the device offline. There the window is now at least 15 s: a
/// device that says nothing for 5 s stays online.
#[test]
fn on_a_relay_path_a_device_silent_for_5_s_stays_online() {
    let s = Scratch::new("fwd-relay-presence");
    let (mut a, b, b_id) = relayed_pair(&s, &[]);
    a.events.clear();
    b.signal("STOP");
    std::thread::sleep(5 * SECOND);
    let still = online(&mut a, &b_id);
    b.signal("CONT");
    assert!(still, "offline after 5 s of silence on a relay path");
    std::thread::sleep(SECOND);
    assert!(online(&mut a, &b_id));
    let seen = a.events.drain(Duration::from_millis(100));
    assert!(
        seen.iter().all(|e| e["method"] != json!("presence.offline")),
        "{seen:?}\nA: {}\nB: {}",
        a.log(),
        b.log()
    );
    assert!(a.call("presence.ping", json!({"device": b_id}))["rttMs"].is_number());
}

/// A daemon's socket is `<scratch>/<name>/s`, and a Unix socket's path holds at most 107 bytes: the
/// longest of this file's must fit whatever TMPDIR the tests run under.
#[test]
fn a_daemon_socket_in_a_scratch_directory_fits_whatever_the_tmpdir() {
    let s = Scratch::new("fwd-relay-presence");
    let socket = s.0.join("A").join("s");
    let len = socket.as_os_str().len();
    assert!(len <= 107, "{} is {len} bytes", socket.display());
}

// ---- one connection per pair, and what it carries ---------------------------------------

/// The key, the certificate and the first address of a daemon, read the way the test's own
/// endpoint needs them to dial as that device.
fn identity_of(n: &mut Node) -> (String, DeviceCert, std::net::SocketAddr) {
    let st = n.call("identity.status", json!({}));
    let state: Value = serde_json::from_slice(&std::fs::read(n.data.join("state.json")).unwrap()).unwrap();
    let cert: DeviceCert = serde_json::from_value(state["cert"].clone()).unwrap();
    let addr = st["addrs"][0].as_str().unwrap().parse().unwrap();
    (n.device_key.clone().unwrap(), cert, addr)
}

/// Dials `to` on the device ALPN as the device whose key is `as_key`, shows its certificate and
/// reads the answer: from `to`'s side, that device dialling again, which is what two devices
/// dialling each other at once look like. Closed once `to` replaced it, or after 10 s.
fn dial_again_as(
    as_key: &str,
    cert: DeviceCert,
    to: &str,
    to_addr: std::net::SocketAddr,
) -> thread::JoinHandle<()> {
    let key = as_key.to_string();
    let to = pk_from_hex(to).unwrap();
    thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async move {
            let ep = Endpoint::builder(presets::Minimal)
                .secret_key(sk_from_hex(&key).unwrap())
                .relay_mode(RelayMode::Disabled)
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")
                .unwrap()
                .bind()
                .await
                .unwrap();
            let conn = ep.connect(EndpointAddr::new(to).with_ip_addr(to_addr), DEVICE_ALPN).await.unwrap();
            let (mut send, mut recv) = conn.open_bi().await.unwrap();
            write_frame(&mut send, &Ctl::Hello { cert }).await.unwrap();
            let hello = read_ctl::<Ctl, _>(&mut recv).await.unwrap();
            assert!(matches!(hello, Ctl::Hello { .. }), "{hello:?}");
            let _ = tokio::time::timeout(Duration::from_secs(10), conn.closed()).await;
            ep.close().await;
        });
    })
}

/// Reads an event stream for `d`: whether it went on the whole time.
fn keeps_streaming(t: &mut Tunnel, d: Duration) -> Result<(), String> {
    let until = Instant::now() + d;
    while Instant::now() < until {
        match t.recv() {
            Some((kind::DATA, _)) => {}
            Some((kind::ERROR, e)) => return Err(String::from_utf8_lossy(&e).into_owned()),
            other => return Err(format!("{other:?}")),
        }
    }
    Ok(())
}

/// Two devices dialling each other at once (the owner's three machines on 0.27.0): one side's
/// device connection is closed as a duplicate before the connection that wins is registered there.
/// That took the device offline for an instant, and going offline closed the forwarding connection
/// with every forwarded request on it, so a 67 KB page broke off mid-body. Now the pair converges
/// on one device connection without a word of "offline", and the forwarded streams and bodies in
/// flight both ways go on, on a direct path and on a relay path.
#[test]
fn a_device_connection_replaced_by_a_simultaneous_dial_cuts_no_forwarded_stream() {
    for relayed in [false, true] {
        let s = Scratch::new(if relayed { "fwd-dup-relay" } else { "fwd-dup" });
        let mut args = LOOPBACK.to_vec();
        if relayed {
            args.push("--assume-relayed");
        }
        let mut a = Node::start_with(&s, "A", &args);
        a.create_person("Jose");
        let mut b = Node::start_with(&s, "B", &args);
        enrol(&mut a, &mut b, json!({}));
        let (a_id, b_id) = (a.id(), b.id());
        wait_online(&mut a, &b_id);
        let _ = serve(a.socket.clone(), 1, 1);
        let _ = serve(b.socket.clone(), 1, 1);
        eventually(5 * SECOND, || !presence_of(&mut a, &b_id)["apiVersion"].is_null());
        eventually(5 * SECOND, || !presence_of(&mut b, &a_id)["apiVersion"].is_null());

        // The lower id wins a tie: its second dial replaces whatever device connection the pair had
        let (low, high, low_id, high_id) =
            if a_id < b_id { (&mut a, &mut b, a_id, b_id) } else { (&mut b, &mut a, b_id, a_id) };
        // Forwarded streams in flight both ways, and a body of tens of KB on its way
        let mut low_to_high = open(&low.socket, &high_id, "GET", "/api/events", json!({})).unwrap();
        low_to_high.send(kind::END, &[]).unwrap();
        assert_eq!(low_to_high.recv().unwrap().0, kind::HEAD);
        let mut high_to_low = open(&high.socket, &low_id, "GET", "/api/events", json!({})).unwrap();
        high_to_low.send(kind::END, &[]).unwrap();
        assert_eq!(high_to_low.recv().unwrap().0, kind::HEAD);
        // Paced at 64 KiB/s on a relay path, 160 KiB are still on their way when the dial comes
        let (blob_from, blob_to) = (low.socket.clone(), high_id.clone());
        let blob = thread::spawn(move || get(&blob_from, &blob_to, "/api/blob?kb=160"));
        thread::sleep(Duration::from_millis(300));

        low.events.clear();
        high.events.clear();
        let (key, cert, _) = identity_of(low);
        let (_, _, high_addr) = identity_of(high);
        let dialler = dial_again_as(&key, cert, &high_id, high_addr);

        let low_kept = keeps_streaming(&mut low_to_high, 3 * SECOND);
        let high_kept = keeps_streaming(&mut high_to_low, SECOND);
        let blob = blob.join().unwrap();
        dialler.join().unwrap();
        let path = if relayed { "relay" } else { "direct" };
        let logs = format!("low: {}\nhigh: {}", low.log(), high.log());
        assert_eq!(low_kept, Ok(()), "{path}: the stream to the other device broke off\n{logs}");
        assert_eq!(high_kept, Ok(()), "{path}: the stream from the other device broke off\n{logs}");
        let blob = blob.unwrap_or_else(|e| panic!("{path}: the body broke off: {e}\n{logs}"));
        assert_eq!(blob.body.len(), 160 << 10, "{path}");

        // One device connection again, both online, and nobody was told a device went offline
        assert!(online(low, &high_id) && online(high, &low_id), "{path}");
        for (who, n) in [("low", &mut *low), ("high", &mut *high)] {
            let events = n.events.drain(Duration::from_millis(200));
            assert!(
                events.iter().all(|e| e["method"] != json!("presence.offline")),
                "{path}: {who} said a device went offline: {events:?}"
            );
        }
        assert_eq!(get(&low.socket, &high_id, "/api/meta").unwrap().status, 200, "{path}");
    }
}
