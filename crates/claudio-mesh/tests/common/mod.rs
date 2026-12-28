//! Real daemons on loopback, relays off, driven over their JSON-RPC sockets as the core will.

#![allow(dead_code)]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use claudio_mesh::signing::{confirm_msg, proof, read_keys_msg};
use serde_json::{Value, json};

static SEQ: AtomicU64 = AtomicU64::new(0);

/// A scratch directory removed when the test ends.
pub struct Scratch(pub PathBuf);

/// Where scratch directories go: `/tmp`, not `TMPDIR`. The daemons' sockets live in them, and a Unix
/// socket's path holds at most 107 bytes (`sun_path`): under a long TMPDIR, such as an agent
/// session's, binding failed and so did every test that starts a daemon. `TMPDIR` only where there
/// is no `/tmp`.
pub fn scratch_root() -> PathBuf {
    let tmp = Path::new("/tmp");
    if tmp.is_dir() { tmp.to_path_buf() } else { std::env::temp_dir() }
}

impl Scratch {
    pub fn new(tag: &str) -> Self {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = scratch_root().join(format!("cm-{tag}-{}-{n}", std::process::id()));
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

/// A UDP port on loopback for a daemon that must come back where its peers last reached it.
///
/// The daemon binds it only once it has an identity, long after the port was chosen, so a port
/// handed out by `bind(":0")` and released again was free only for a moment: the kernel gave it to
/// the next socket anyone on the host bound to port 0, and the daemon then failed with "Address
/// already in use". These ports come from below the kernel's ephemeral range, which port 0 never
/// reaches; each process starts at its own offset, and a port another socket holds now is skipped.
pub fn free_port() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let ephemeral_low = std::fs::read_to_string("/proc/sys/net/ipv4/ip_local_port_range")
        .ok()
        .and_then(|r| r.split_whitespace().next()?.parse::<u64>().ok())
        .unwrap_or(32768);
    let high = ephemeral_low.min(32768);
    let low = high.saturating_sub(12000).max(1024);
    let span = high - low;
    let start = u64::from(std::process::id()) * 97;
    for _ in 0..span {
        let port = low + (start + NEXT.fetch_add(1, Ordering::Relaxed)) % span;
        let addr = format!("127.0.0.1:{port}");
        if std::net::UdpSocket::bind(&addr).is_ok() {
            return addr;
        }
    }
    panic!("no free UDP port on loopback between {low} and {high}");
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

    /// How long a call may wait for its answer; 30 s unless a test asks for more
    pub fn stream_timeout(&mut self, d: Duration) {
        self.stream.get_ref().set_read_timeout(Some(d)).unwrap();
    }

    /// One request, its answer: `Ok(result)` or `Err(error object)`.
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, Value> {
        self.try_call(method, params)
    }

    /// The same, for a caller that would rather see a closed socket as an error than panic.
    pub fn try_call(&mut self, method: &str, params: Value) -> Result<Value, Value> {
        let id = self.next;
        self.next += 1;
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string();
        self.stream.get_mut().write_all(format!("{line}\n").as_bytes()).unwrap();
        loop {
            let mut buf = String::new();
            let n = self.stream.read_line(&mut buf).map_err(|e| json!({"message": e.to_string()}))?;
            if n == 0 {
                return Err(json!({"message": format!("the daemon closed the socket during {method}")}));
            }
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

/// What a test holds of the core's part in signing: the capability it handed the daemon on stdin,
/// and the wrap key its vault would keep.
#[derive(Clone)]
pub struct Signer {
    pub secret: [u8; 32],
    pub wrap_key: Arc<Mutex<Option<String>>>,
    /// Confirm every pending signature at once, as a person who always says yes would
    pub auto: Arc<AtomicBool>,
}

impl Signer {
    pub fn confirm_params(&self, id: &str, decision: &str) -> Value {
        let mut p =
            json!({"id": id, "decision": decision, "proof": proof(&self.secret, &confirm_msg(id, decision))});
        if decision == "approve"
            && let Some(k) = self.wrap_key.lock().unwrap().clone()
        {
            p["wrapKey"] = json!(k);
        }
        p
    }
}

/// Confirms each `signing.pending` while `auto` is on: from this process, the daemon's parent,
/// with the capability, so the daemon takes it as the core's.
fn auto_confirm(socket: PathBuf, signer: Signer) {
    let events = Events::subscribe(&socket);
    std::thread::spawn(move || {
        let mut rpc = Client::connect(&socket);
        while let Ok((v, _)) = events.rx.recv() {
            if v["method"] != json!("signing.pending") || !signer.auto.load(Ordering::SeqCst) {
                continue;
            }
            let id = v["params"]["id"].as_str().unwrap_or_default().to_string();
            // A failed confirmation fails the request it was for, which the test sees
            let _ = rpc.try_call("signing.confirm", signer.confirm_params(&id, "approve"));
        }
    });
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
    /// The capability and the wrap key, as the core holds them
    pub signer: Signer,
    read_seq: u64,
    /// The daemon's stdin, held open as the core holds it
    stdin: Option<ChildStdin>,
    /// Run the daemon under `sh` instead of as this process's child: its parent is then another
    /// process, as for a daemon that some other program started
    pub under_shell: bool,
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
            signer: Signer {
                secret: [0; 32],
                wrap_key: Arc::new(Mutex::new(None)),
                auto: Arc::new(AtomicBool::new(true)),
            },
            read_seq: 0,
            stdin: None,
            under_shell: false,
            net_args: net_args.iter().map(|a| a.to_string()).collect(),
        };
        n.spawn();
        n
    }

    /// The same, but the daemon is started by `sh`, so this process is not its parent.
    pub fn start_under_shell(scratch: &Scratch, name: &str) -> Node {
        let mut n = Node::start(scratch, name);
        n.stop();
        n.under_shell = true;
        n.spawn();
        n
    }

    fn spawn(&mut self) {
        let log = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.join("log")).unwrap();
        let bin = env!("CARGO_BIN_EXE_claudio-mesh");
        let mut cmd = if self.under_shell {
            // Not `exec`: sh stays the daemon's parent
            let mut c = Command::new("sh");
            c.arg("-c").arg("\"$0\" \"$@\"; :").arg(bin);
            c
        } else {
            Command::new(bin)
        };
        let mut child = cmd
            .arg("--socket")
            .arg(&self.socket)
            .arg("--data-dir")
            .arg(&self.data)
            .arg("--confirm-key-stdin")
            // As the core runs it: a daemon whose stdin closes stops, so none outlives its test
            .arg("--exit-with-stdin")
            .args(&self.net_args)
            // Shared projects run git: the person's own configuration stays out of the tests
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(log)
            .spawn()
            .unwrap();
        // A new capability at every start, as the core makes one for each daemon it starts
        self.signer.secret = claudio_mesh::keys::random_bytes::<32>();
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(format!("{}\n", hex::encode(self.signer.secret)).as_bytes()).unwrap();
        stdin.flush().unwrap();
        self.stdin = Some(stdin);
        self.read_seq = 0;
        self.child = Some(child);
        let deadline = Instant::now() + Duration::from_secs(10);
        while UnixStream::connect(&self.socket).is_err() {
            assert!(Instant::now() < deadline, "{} did not open its socket", self.name);
            std::thread::sleep(Duration::from_millis(10));
        }
        self.rpc = Client::connect(&self.socket);
        self.events = Events::subscribe(&self.socket);
        auto_confirm(self.socket.clone(), self.signer.clone());
        // The subscription is answered before any event we wait for is emitted
        self.rpc.call("identity.status", json!({})).unwrap();
    }

    /// `identity.readKeys` with the capability, as the core reads its keys after `identity.keys`.
    pub fn read_keys(&mut self) -> Value {
        self.read_seq += 1;
        let seq = self.read_seq;
        let keys = self.call(
            "identity.readKeys",
            json!({"seq": seq, "proof": proof(&self.signer.secret, &read_keys_msg(seq))}),
        );
        self.keep_keys(&keys);
        keys
    }

    /// `signing.confirm` for one pending signature, with the capability and the kept wrap key.
    pub fn confirm(&mut self, id: &str, decision: &str) -> Result<Value, Value> {
        let p = self.signer.confirm_params(id, decision);
        self.rpc.try_call("signing.confirm", p)
    }

    /// The wrap key this node's vault would keep.
    pub fn wrap_key(&self) -> String {
        self.signer.wrap_key.lock().unwrap().clone().expect("a wrap key")
    }

    /// The person key in hex, read the only way it leaves a daemon: a recovery file exported with
    /// the person's confirmation, opened here with its passphrase.
    pub fn person_key_from_recovery_file(&mut self) -> String {
        let pass = "correct horse battery staple";
        let file = self.call("identity.exportRecoveryFile", json!({"passphrase": pass}));
        let rec = claudio_mesh::recovery::open(file["file"].as_str().unwrap(), pass).unwrap();
        claudio_mesh::keys::sk_hex(&rec.person_key)
    }

    /// Whether pending signatures are confirmed at once (the default) or left to the test.
    pub fn auto_confirm(&self, on: bool) {
        self.signer.auto.store(on, Ordering::SeqCst);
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
        if let Some(k) = keys["personWrapKey"].as_str() {
            *self.signer.wrap_key.lock().unwrap() = Some(k.into());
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
        self.read_keys();
        r
    }

    /// Sends a signal (`STOP`, `CONT`, …) to the daemon.
    pub fn signal(&self, sig: &str) {
        let pid = self.child.as_ref().expect("running").id();
        let ok = Command::new("kill").arg(format!("-{sig}")).arg(pid.to_string()).status().unwrap();
        assert!(ok.success(), "kill -{sig}");
    }

    /// Kill -9: the peers learn it from the heartbeat.
    pub fn kill(&mut self) {
        // Killed before its stdin closes: the daemon takes that as a stop, and would say goodbye
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            // Under `sh` the kill reaches the shell; the daemon then stops when its stdin closes
            self.stdin = None;
            let _ = c.wait();
        }
    }

    /// SIGTERM: the daemon closes its connections.
    pub fn stop(&mut self) {
        self.stdin = None;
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

    /// Starts again from the same data directory and hands the keys over, as the core does: the
    /// device and profile keys. The person key stays sealed; its wrap key comes only with a
    /// confirmation.
    pub fn restart(&mut self) {
        self.restart_without_load();
        let mut p = json!({"deviceKey": self.device_key.clone().expect("a device key")});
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

    /// The daemon's process id, while it runs
    pub fn pid(&self) -> Option<u32> {
        self.child.as_ref().map(Child::id)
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
    new.read_keys();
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
        // Sealed before `enrol.completed`: the wrap key waits for the vault
        let keys = new.read_keys();
        assert!(keys["personWrapKey"].is_string(), "the person key was sealed for its vault: {keys}");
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
