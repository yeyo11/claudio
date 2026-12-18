//! Real daemons on loopback, relays off, driven over their JSON-RPC sockets as the core will.

#![allow(dead_code)]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

static SEQ: AtomicU64 = AtomicU64::new(0);

/// A scratch directory removed when the test ends.
pub struct Scratch(pub PathBuf);

impl Scratch {
    pub fn new(tag: &str) -> Self {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("cm-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub struct Client {
    stream: BufReader<UnixStream>,
    next: u64,
}

impl Client {
    pub fn connect(socket: &Path) -> Self {
        let stream = UnixStream::connect(socket).expect("connect to the daemon's socket");
        stream.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        Client { stream: BufReader::new(stream), next: 1 }
    }

    /// One request, its answer: `Ok(result)` or `Err(error object)`.
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, Value> {
        let id = self.next;
        self.next += 1;
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string();
        self.stream.get_mut().write_all(format!("{line}\n").as_bytes()).unwrap();
        loop {
            let mut buf = String::new();
            let n = self.stream.read_line(&mut buf).expect("an answer from the daemon");
            assert!(n > 0, "the daemon closed the socket during {method}");
            let v: Value = serde_json::from_str(&buf).unwrap();
            if v["id"] != json!(id) {
                continue;
            }
            return match v.get("error") {
                Some(e) => Err(e.clone()),
                None => Ok(v["result"].clone()),
            };
        }
    }
}

pub fn reason(e: &Value) -> &str {
    e["data"]["reason"].as_str().unwrap_or("")
}

/// The events of one daemon, from `events.subscribe`. Events no wait has taken yet stay in a
/// backlog, with when they arrived; `clear` drops it before an action whose events a test times.
pub struct Events {
    rx: Receiver<(Value, Instant)>,
    backlog: Vec<(Value, Instant)>,
}

impl Events {
    pub fn subscribe(socket: &Path) -> Self {
        let mut stream = UnixStream::connect(socket).unwrap();
        stream.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"events.subscribe\"}\n").unwrap();
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stream).lines() {
                let Ok(line) = line else { break };
                let v: Value = serde_json::from_str(&line).unwrap();
                if v.get("method").is_some() && tx.send((v, Instant::now())).is_err() {
                    break;
                }
            }
        });
        Events { rx, backlog: Vec::new() }
    }

    fn pull(&mut self) {
        while let Ok(v) = self.rx.try_recv() {
            self.backlog.push(v);
        }
    }

    pub fn clear(&mut self) {
        self.pull();
        self.backlog.clear();
    }

    /// Waits for an event of `method` whose params satisfy `pred`; returns its params and when it
    /// arrived.
    pub fn wait(
        &mut self,
        method: &str,
        timeout: Duration,
        pred: impl Fn(&Value) -> bool,
    ) -> (Value, Instant) {
        let matches = |v: &Value| v["method"] == json!(method) && pred(&v["params"]);
        self.pull();
        if let Some(i) = self.backlog.iter().position(|(v, _)| matches(v)) {
            let (v, at) = self.backlog.remove(i);
            return (v["params"].clone(), at);
        }
        let deadline = Instant::now() + timeout;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok((v, at)) => {
                    if matches(&v) {
                        return (v["params"].clone(), at);
                    }
                    self.backlog.push((v, at));
                }
                Err(RecvTimeoutError::Timeout) => {
                    let seen: Vec<&Value> = self.backlog.iter().map(|(v, _)| v).collect();
                    panic!("no {method} event within {timeout:?}; saw {seen:?}")
                }
                Err(RecvTimeoutError::Disconnected) => panic!("event stream closed waiting for {method}"),
            }
        }
    }

    /// Everything that arrives during `d`, besides the backlog.
    pub fn drain(&mut self, d: Duration) -> Vec<Value> {
        let deadline = Instant::now() + d;
        let mut out = Vec::new();
        while let Ok((v, at)) = self.rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            self.backlog.push((v.clone(), at));
            out.push(v);
        }
        out
    }
}

/// One daemon process.
pub struct Node {
    pub name: String,
    pub dir: PathBuf,
    pub socket: PathBuf,
    pub data: PathBuf,
    child: Option<Child>,
    pub rpc: Client,
    pub events: Events,
    pub device_key: Option<String>,
    pub person_key: Option<String>,
    /// Kept like the other keys: a device without the person key gets it from another device
    pub profile_key: Option<String>,
    /// Network flags; loopback only unless a test asks otherwise
    pub net_args: Vec<String>,
}

impl Node {
    pub fn start(scratch: &Scratch, name: &str) -> Node {
        Node::start_with(scratch, name, &["--bind", "127.0.0.1:0", "--relay", "off"])
    }

    pub fn start_with(scratch: &Scratch, name: &str, net_args: &[&str]) -> Node {
        let dir = scratch.0.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        // The daemon refuses a socket directory others can write to; a umask of 002 would leave it so
        std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        let mut n = Node {
            name: name.into(),
            socket: dir.join("s"),
            data: dir.join("data"),
            dir,
            child: None,
            rpc: Client { stream: BufReader::new(UnixStream::pair().unwrap().0), next: 0 },
            events: Events { rx: channel().1, backlog: Vec::new() },
            device_key: None,
            person_key: None,
            profile_key: None,
            net_args: net_args.iter().map(|a| a.to_string()).collect(),
        };
        n.spawn();
        n
    }

    fn spawn(&mut self) {
        let log = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.join("log")).unwrap();
        let child = Command::new(env!("CARGO_BIN_EXE_claudio-mesh"))
            .arg("--socket")
            .arg(&self.socket)
            .arg("--data-dir")
            .arg(&self.data)
            .args(&self.net_args)
            // Shared projects run git: the person's own configuration stays out of the tests
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log)
            .spawn()
            .unwrap();
        self.child = Some(child);
        let deadline = Instant::now() + Duration::from_secs(10);
        while UnixStream::connect(&self.socket).is_err() {
            assert!(Instant::now() < deadline, "{} did not open its socket", self.name);
            std::thread::sleep(Duration::from_millis(10));
        }
        self.rpc = Client::connect(&self.socket);
        self.events = Events::subscribe(&self.socket);
        // The subscription is answered before any event we wait for is emitted
        self.rpc.call("identity.status", json!({})).unwrap();
    }

    pub fn call(&mut self, method: &str, params: Value) -> Value {
        match self.rpc.call(method, params) {
            Ok(v) => v,
            Err(e) => panic!("{}: {method} failed: {e}", self.name),
        }
    }

    pub fn call_err(&mut self, method: &str, params: Value) -> Value {
        match self.rpc.call(method, params) {
            Ok(v) => panic!("{}: {method} should fail, returned {v}", self.name),
            Err(e) => e,
        }
    }

    pub fn keep_keys(&mut self, keys: &Value) {
        if let Some(k) = keys["deviceKey"].as_str() {
            self.device_key = Some(k.into());
        }
        if let Some(k) = keys["personKey"].as_str() {
            self.person_key = Some(k.into());
        }
        if let Some(k) = keys["profileKey"].as_str() {
            self.profile_key = Some(k.into());
        }
    }

    pub fn id(&mut self) -> String {
        self.call("identity.status", json!({}))["deviceId"].as_str().unwrap().to_string()
    }

    pub fn qr(&mut self) -> String {
        self.call("identity.status", json!({}))["qr"].as_str().expect("a QR payload").to_string()
    }

    pub fn create_person(&mut self, person: &str) -> Value {
        let name = self.name.clone();
        let r = self.call("identity.createPerson", json!({"personName": person, "deviceName": name}));
        self.keep_keys(&r["keys"]);
        r
    }

    /// Kill -9: the peers learn it from the heartbeat.
    pub fn kill(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    /// SIGTERM: the daemon closes its connections.
    pub fn stop(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = Command::new("kill").arg("-TERM").arg(c.id().to_string()).status();
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                if c.try_wait().unwrap().is_some() {
                    break;
                }
                if Instant::now() > deadline {
                    let _ = c.kill();
                    let _ = c.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }

    /// Starts again from the same data directory, without handing the keys over yet.
    pub fn restart_without_load(&mut self) {
        self.stop();
        self.spawn();
    }

    /// Starts again from the same data directory and hands the keys over, as the core does.
    pub fn restart(&mut self) {
        self.restart_without_load();
        let mut p = json!({"deviceKey": self.device_key.clone().expect("a device key")});
        if let Some(k) = &self.person_key {
            p["personKey"] = json!(k);
        }
        if let Some(k) = &self.profile_key {
            p["profileKey"] = json!(k);
        }
        self.call("identity.load", p);
    }

    /// Resident memory of the daemon process, from /proc.
    pub fn rss_kib(&self) -> Option<u64> {
        let pid = self.child.as_ref()?.id();
        let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
        let line = status.lines().find(|l| l.starts_with("VmRSS:"))?;
        line.split_whitespace().nth(1)?.parse().ok()
    }

    pub fn log(&self) -> String {
        std::fs::read_to_string(self.dir.join("log")).unwrap_or_default()
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Enrols `new` through `approver`, the way a person does it: the new device reads the
/// approver's QR code, both show a code, the person confirms it on the approver.
pub fn enrol(approver: &mut Node, new: &mut Node, approve: Value) -> Value {
    let qr = approver.qr();
    // The person starts "add a device" on the approver, which opens its enrolment window
    approver.call("devices.enrolOpen", json!({}));
    let name = new.name.clone();
    let start = new.call("devices.enrolStart", json!({"qr": qr, "deviceName": name}));
    new.keep_keys(&start["keys"]);
    let code = start["code"].as_str().unwrap().to_string();
    let new_id = start["deviceId"].as_str().unwrap().to_string();
    let (req, _) =
        approver.events.wait("enrol.request", Duration::from_secs(10), |p| p["device"] == json!(new_id));
    assert!(req.get("code").is_none(), "the approver does not show the code: {req}");
    // The person types the code the new device shows
    let mut params = approve;
    params["device"] = json!(new_id);
    params["code"] = json!(code);
    let approved = approver.call("devices.enrolApprove", params);
    assert_eq!(approved["device"], json!(new_id));
    let (done, _) = new.events.wait("enrol.completed", Duration::from_secs(10), |_| true);
    if done["holdsPersonKey"] == json!(true) {
        let (keys, _) =
            new.events.wait("identity.keys", Duration::from_secs(5), |k| k["personKey"].is_string());
        new.keep_keys(&keys);
    }
    done
}

pub fn wait_online(n: &mut Node, device: &str) -> Instant {
    n.events.wait("presence.online", Duration::from_secs(10), |p| p["device"] == json!(device)).1
}

pub fn online(n: &mut Node, device: &str) -> bool {
    let list = n.call("presence.list", json!({}));
    list["devices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["device"] == json!(device) && d["online"] == json!(true))
}

pub fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}
