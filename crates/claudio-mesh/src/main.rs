//! `claudio-mesh --socket <path> --data-dir <dir> [options]`
//!
//! Started by Claudio's core as a child process; see `docs/mesh-daemon.md`.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use claudio_mesh::daemon::{Config, Daemon, RelayChoice};
use claudio_mesh::rpc;

const USAGE: &str = "usage: claudio-mesh --socket <path> --data-dir <dir>
  [--bind <ip:port>]...       bind these addresses instead of every interface
  [--port <port>]             the UDP port on every interface (default: last one, else any)
  [--relay n0|off|<url,...>]  relays for devices on other networks (default: n0)
  [--heartbeat-ms <ms>]       default 1000
  [--offline-ms <ms>]         default 3000
  [--forward-max-body <bytes>] the largest request body forwarded (default 64 MiB)
  [--git-sync-ms <ms>|off]    how often shared projects' git refs sync (default 60000)
  [--exit-with-stdin]         stop when stdin closes (the parent is gone)
  [--version]";

struct Args {
    socket: PathBuf,
    exit_with_stdin: bool,
    cfg: Config,
}

fn parse_args(args: &[String]) -> Result<Option<Args>> {
    let mut socket = None;
    let mut data_dir = None;
    let mut binds: Vec<SocketAddr> = Vec::new();
    let mut port = None;
    let mut relay = RelayChoice::N0;
    let mut heartbeat = None;
    let mut offline = None;
    let mut exit_with_stdin = false;
    let mut forward_max_body = None;
    let mut git_sync = None;
    let mut i = 1;
    while i < args.len() {
        let flag = args[i].as_str();
        let value = || args.get(i + 1).cloned().ok_or_else(|| anyhow!("{flag} needs a value"));
        match flag {
            "--help" | "-h" => {
                println!("{USAGE}");
                return Ok(None);
            }
            "--version" => {
                println!("claudio-mesh {}", env!("CARGO_PKG_VERSION"));
                return Ok(None);
            }
            "--exit-with-stdin" => {
                exit_with_stdin = true;
                i += 1;
                continue;
            }
            "--socket" => socket = Some(PathBuf::from(value()?)),
            "--data-dir" => data_dir = Some(PathBuf::from(value()?)),
            "--bind" => binds.push(value()?.parse().context("--bind")?),
            "--port" => port = Some(value()?.parse::<u16>().context("--port")?),
            "--relay" => {
                relay = match value()?.as_str() {
                    "n0" => RelayChoice::N0,
                    "off" => RelayChoice::Off,
                    urls => RelayChoice::Custom(urls.split(',').map(str::to_string).collect()),
                }
            }
            "--heartbeat-ms" => {
                heartbeat = Some(Duration::from_millis(value()?.parse().context("--heartbeat-ms")?))
            }
            "--forward-max-body" => {
                forward_max_body = Some(value()?.parse::<u64>().context("--forward-max-body")?)
            }
            "--git-sync-ms" => {
                git_sync = Some(match value()?.as_str() {
                    "off" => None,
                    ms => Some(Duration::from_millis(ms.parse().context("--git-sync-ms")?)),
                })
            }
            "--offline-ms" => {
                offline = Some(Duration::from_millis(value()?.parse().context("--offline-ms")?))
            }
            other => bail!("unknown flag {other}\n{USAGE}"),
        }
        i += 2;
    }
    let socket = socket.ok_or_else(|| anyhow!("--socket is required\n{USAGE}"))?;
    let data_dir = data_dir.ok_or_else(|| anyhow!("--data-dir is required\n{USAGE}"))?;
    let mut cfg = Config::new(data_dir);
    cfg.binds = binds;
    cfg.port = port;
    cfg.relay = relay;
    if let Some(h) = heartbeat {
        cfg.heartbeat = h;
    }
    if let Some(o) = offline {
        cfg.offline_after = o;
    }
    if let Some(m) = forward_max_body {
        cfg.forward_max_body = m;
    }
    if let Some(g) = git_sync {
        cfg.git_sync = g;
    }
    if cfg.offline_after <= cfg.heartbeat {
        bail!("--offline-ms must be longer than the heartbeat");
    }
    Ok(Some(Args { socket, exit_with_stdin, cfg }))
}

async fn run(a: Args) -> Result<()> {
    let d = Daemon::new(a.cfg)?;
    let listener = rpc::bind(&a.socket)?;
    let _guard = rpc::SocketGuard(a.socket.clone());
    eprintln!("claudio-mesh: {} ready on {}", env!("CARGO_PKG_VERSION"), a.socket.display());
    let serve = tokio::spawn(rpc::serve(d.clone(), listener));
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let stdin_closed = async {
        if !a.exit_with_stdin {
            return std::future::pending::<()>().await;
        }
        use tokio::io::AsyncReadExt;
        let mut stdin = tokio::io::stdin();
        let mut buf = [0u8; 64];
        while let Ok(n) = stdin.read(&mut buf).await {
            if n == 0 {
                break;
            }
        }
    };
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {},
        _ = term.recv() => {},
        _ = stdin_closed => {},
    }
    serve.abort();
    d.shutdown().await;
    eprintln!("claudio-mesh: stopped");
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let Some(a) = parse_args(&args)? else { return Ok(()) };
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build()?;
    rt.block_on(run(a))
}
