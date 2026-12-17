//! JSON-RPC 2.0 on a Unix socket, one JSON object per line: the only way the core talks to the
//! daemon. The socket is created mode 0600, so only the user that runs the core reaches it.
//!
//! `events.subscribe` turns a connection into an event stream as well: the daemon then writes a
//! notification (`{"jsonrpc":"2.0","method":"presence.online","params":{...}}`) for each event.

use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{broadcast, mpsc};

use crate::daemon::{Daemon, RpcError};

const MAX_LINE: u64 = 1 << 20;

/// Binds the socket, replacing a stale one left by a daemon that died.
pub fn bind(path: &Path) -> Result<UnixListener> {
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
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                tokio::spawn(handle(d.clone(), stream));
            }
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

async fn handle(d: Arc<Daemon>, stream: UnixStream) {
    let (r, mut w) = stream.into_split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        while let Some(mut line) = rx.recv().await {
            line.push('\n');
            if w.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    let mut reader = BufReader::new(r);
    let mut subscribed = false;
    loop {
        let mut buf = Vec::new();
        match (&mut reader).take(MAX_LINE + 1).read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if buf.len() as u64 > MAX_LINE {
            let _ = tx.send(error_line(
                Value::Null,
                &RpcError { code: -32600, message: "request too large".into(), reason: None },
            ));
            break;
        }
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
        let d = d.clone();
        let tx = tx.clone();
        tokio::spawn(async move {
            let result = d.call(&method, params).await;
            // A request without an id is a notification: run it, answer nothing
            let Some(id) = id else { return };
            let line = match result {
                Ok(v) => json!({"jsonrpc": "2.0", "id": id, "result": v}).to_string(),
                Err(e) => error_line(id, &e),
            };
            let _ = tx.send(line);
        });
    }
    drop(tx);
    let _ = writer.await;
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
