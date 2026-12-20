//! JSON-RPC 2.0 on a Unix socket, one JSON object per line: the only way the core talks to the
//! daemon. Only the user that runs the daemon reaches it: the socket is made in a directory no one
//! else may write to, set to mode 0600, and every connection's peer credentials are checked, which
//! also covers a client that connected in the instant between `bind` and `chmod`.
//!
//! Each connection's peer pid (`SO_PEERCRED`, `LOCAL_PEEREPID` on macOS) goes with its requests:
//! confirming a signature with the person key and reading the keys are the core's alone
//! ([`crate::signing`]).
//!
//! `events.subscribe` turns a connection into an event stream as well: the daemon then writes a
//! notification (`{"jsonrpc":"2.0","method":"presence.online","params":{...}}`) for each event.

use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{broadcast, mpsc};

use crate::daemon::{Caller, Daemon, RpcError};
use crate::forward;

const MAX_LINE: u64 = 1 << 20;

fn my_uid() -> u32 {
    // SAFETY: geteuid has no preconditions and cannot fail
    unsafe { libc::geteuid() }
}

/// Binds the socket, replacing a stale one left by a daemon that died.
///
/// The directory must be this user's and writable by no one else: in a shared one (`/tmp`) another
/// user could bind the name first, or swap the socket for theirs, and be handed the keys.
pub fn bind(path: &Path) -> Result<UnixListener> {
    let dir = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let dir_meta = std::fs::metadata(dir).with_context(|| format!("reading {}", dir.display()))?;
    if dir_meta.uid() != my_uid() || dir_meta.mode() & 0o022 != 0 {
        bail!(
            "the socket's directory {} must belong to this user and be writable by no one else",
            dir.display()
        );
    }
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if !meta.file_type().is_socket() {
            bail!("{} exists and is not a socket", path.display());
        }
        if std::os::unix::net::UnixStream::connect(path).is_ok() {
            bail!("another daemon listens on {}", path.display());
        }
        std::fs::remove_file(path)?;
    }
    let listener = UnixListener::bind(path).with_context(|| format!("binding {}", path.display()))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

pub async fn serve(d: Arc<Daemon>, listener: UnixListener) {
    let me = my_uid();
    loop {
        match listener.accept().await {
            Ok((stream, _)) => match stream.peer_cred() {
                Ok(cred) if cred.uid() == me => {
                    let caller = Caller { pid: cred.pid().and_then(|p| u32::try_from(p).ok()) };
                    tokio::spawn(handle(d.clone(), stream, caller));
                }
                other => {
                    let who = other.map(|c| c.uid().to_string()).unwrap_or_else(|e| e.to_string());
                    eprintln!("claudio-mesh: refused a socket connection from another user ({who})");
                }
            },
            Err(e) => {
                eprintln!("claudio-mesh: socket accept failed: {e}");
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
        }
    }
}

pub struct SocketGuard(pub PathBuf);

impl Drop for SocketGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Connections, numbered so a serving connection that closes withdraws only itself.
static CONN: AtomicU64 = AtomicU64::new(1);

/// One line, at most [`MAX_LINE`] bytes; `None` at the end of the stream.
async fn read_line(reader: &mut BufReader<OwnedReadHalf>) -> Option<Result<Vec<u8>, ()>> {
    let mut buf = Vec::new();
    match reader.take(MAX_LINE + 1).read_until(b'\n', &mut buf).await {
        Ok(0) | Err(_) => None,
        Ok(_) if buf.len() as u64 > MAX_LINE => Some(Err(())),
        Ok(_) => Some(Ok(buf)),
    }
}

async fn handle(d: Arc<Daemon>, stream: UnixStream, caller: Caller) {
    let conn = CONN.fetch_add(1, Ordering::Relaxed);
    let (r, mut w) = stream.into_split();
    let mut reader = BufReader::new(r);
    // A forwarded request takes a connection of its own: after its first line, the connection
    // carries tunnel frames instead of lines (crate::forward)
    let first = read_line(&mut reader).await;
    if let Some(Ok(line)) = &first
        && let Ok(req) = serde_json::from_slice::<Value>(line)
        && let Some(m @ ("forward.open" | "forward.accept")) = req.get("method").and_then(Value::as_str)
    {
        let m = m.to_string();
        return tunnel(d, &m, req, reader, w).await;
    }
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        while let Some(mut line) = rx.recv().await {
            line.push('\n');
            if w.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    let mut subscribed = false;
    let mut first = Some(first);
    loop {
        let next = match first.take() {
            Some(f) => f,
            None => read_line(&mut reader).await,
        };
        let buf = match next {
            None => break,
            Some(Err(())) => {
                let _ = tx.send(error_line(
                    Value::Null,
                    &RpcError { code: -32600, message: "request too large".into(), reason: None },
                ));
                break;
            }
            Some(Ok(buf)) => buf,
        };
        let line = String::from_utf8_lossy(&buf);
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => {
                let _ = tx.send(error_line(
                    Value::Null,
                    &RpcError { code: -32700, message: e.to_string(), reason: None },
                ));
                continue;
            }
        };
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(Value::as_str).map(str::to_string);
        let (Some(method), true) = (method, req.get("jsonrpc") == Some(&json!("2.0"))) else {
            let _ = tx.send(error_line(
                id.unwrap_or(Value::Null),
                &RpcError { code: -32600, message: "not a JSON-RPC 2.0 request".into(), reason: None },
            ));
            continue;
        };
        let params = req.get("params").cloned().unwrap_or(Value::Null);
        if method == "events.subscribe" {
            if !subscribed {
                subscribed = true;
                tokio::spawn(forward_events(d.subscribe(), tx.clone()));
            }
            if let Some(id) = id {
                let _ = tx.send(json!({"jsonrpc": "2.0", "id": id, "result": {}}).to_string());
            }
            continue;
        }
        if method == "forward.serve" {
            // The core serves forwarded requests from my devices: each arrives on this connection
            // as a `forward.incoming {id}` notification, and the core takes it with `forward.accept`
            let r = serde_json::from_value::<forward::ServeParams>(params)
                .map(|p| {
                    d.fwd.serve(conn, p.api_version, tx.clone());
                    json!({})
                })
                .map_err(|e| RpcError::params(e.to_string()));
            if let Some(id) = id {
                let _ = tx.send(match r {
                    Ok(v) => json!({"jsonrpc": "2.0", "id": id, "result": v}).to_string(),
                    Err(e) => error_line(id, &e),
                });
            }
            continue;
        }
        let d = d.clone();
        let tx = tx.clone();
        tokio::spawn(async move {
            let result = d.call_as(&method, params, &caller).await;
            // A request without an id is a notification: run it, answer nothing
            let Some(id) = id else { return };
            let line = match result {
                Ok(v) => json!({"jsonrpc": "2.0", "id": id, "result": v}).to_string(),
                Err(e) => error_line(id, &e),
            };
            let _ = tx.send(line);
        });
    }
    d.fwd.unserve(conn);
    drop(tx);
    let _ = writer.await;
}

/// `forward.open` (the entry side) or `forward.accept` (the target side): the answer line, then the
/// tunnel's frames until the request is over.
async fn tunnel(
    d: Arc<Daemon>,
    method: &str,
    req: Value,
    mut reader: BufReader<OwnedReadHalf>,
    mut w: OwnedWriteHalf,
) {
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let params = req.get("params").cloned().unwrap_or(Value::Null);
    let answer = |v: Value| json!({"jsonrpc": "2.0", "id": id, "result": v}).to_string() + "\n";
    if method == "forward.open" {
        let p = match serde_json::from_value::<forward::OpenParams>(params) {
            Ok(p) => p,
            Err(e) => return refuse_line(&mut w, &id, RpcError::params(e.to_string())).await,
        };
        let device = p.device.clone();
        let mut opened = match forward::open(&d, p).await {
            Ok(o) => o,
            Err(e) => return refuse_line(&mut w, &id, e).await,
        };
        // Through a relay the device is slow to reach, and the core tells the person (plan §7.6d)
        let path = opened.path.clone();
        let line = answer(json!({
            "device": device,
            "name": opened.name,
            "via": forward::via(&path),
            "slow": path.relayed,
        }));
        if w.write_all(line.as_bytes()).await.is_err() {
            let _ = opened.send.reset(1u32.into());
            return;
        }
        let k = opened.kind;
        forward::relay(
            true,
            k,
            d.fwd.body_limit(&path),
            path.relayed.then_some(d.fwd.relay_max_body),
            &mut reader,
            forward::quic_sink(opened.send, path.pacer.clone()),
            &mut opened.recv,
            forward::unix_sink(w),
        )
        .await;
    } else {
        let p = match serde_json::from_value::<forward::AcceptParams>(params) {
            Ok(p) => p,
            Err(e) => return refuse_line(&mut w, &id, RpcError::params(e.to_string())).await,
        };
        let Some(mut inc) = d.fwd.take(&p.id) else {
            let e = RpcError::app("no-such-request", "no forwarded request waits with this id");
            return refuse_line(&mut w, &id, e).await;
        };
        if w.write_all(answer(forward::accepted_json(&inc)).as_bytes()).await.is_err() {
            let _ = inc.send.reset(1u32.into());
            return;
        }
        let k = inc.req.kind;
        let path = inc.path.clone();
        forward::relay(
            false,
            k,
            d.fwd.body_limit(&path),
            path.relayed.then_some(d.fwd.relay_max_body),
            &mut inc.recv,
            forward::unix_sink(w),
            &mut reader,
            forward::quic_sink(inc.send, path.pacer.clone()),
        )
        .await;
    }
}

async fn refuse_line(w: &mut OwnedWriteHalf, id: &Value, e: RpcError) {
    let mut line = error_line(id.clone(), &e);
    line.push('\n');
    let _ = w.write_all(line.as_bytes()).await;
    let _ = w.shutdown().await;
}

fn error_line(id: Value, e: &RpcError) -> String {
    json!({"jsonrpc": "2.0", "id": id, "error": e.to_json()}).to_string()
}

async fn forward_events(mut rx: broadcast::Receiver<(String, Value)>, tx: mpsc::UnboundedSender<String>) {
    loop {
        let line = match rx.recv().await {
            Ok((method, params)) => json!({"jsonrpc": "2.0", "method": method, "params": params}).to_string(),
            // The core missed events: it re-reads the lists it shows
            Err(broadcast::error::RecvError::Lagged(n)) => {
                json!({"jsonrpc": "2.0", "method": "events.lagged", "params": {"missed": n}}).to_string()
            }
            Err(broadcast::error::RecvError::Closed) => break,
        };
        if tx.send(line).is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Security review, finding 2: a socket in a directory others may write to (a shared `/tmp`)
    /// is refused; in a private one it is made mode 0600.
    #[tokio::test]
    async fn the_socket_is_made_only_in_a_private_directory() {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-rpc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        let e = bind(&dir.join("s")).unwrap_err();
        assert!(e.to_string().contains("writable by no one else"), "{e}");
        assert!(!dir.join("s").exists());
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        let listener = bind(&dir.join("s")).unwrap();
        let mode = std::fs::metadata(dir.join("s")).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        drop(listener);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
