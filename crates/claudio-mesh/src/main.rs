//! `claudio-mesh --socket <path> --data-dir <dir> [options]`
//!
//! Started by Claudio's core as a child process; see `docs/mesh-daemon.md`.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use claudio_mesh::daemon::{Config, Daemon, RelayChoice};
use claudio_mesh::relay::{self, RelayToken};
use claudio_mesh::rpc;
use claudio_mesh::signing::Capability;

const USAGE: &str = "usage: claudio-mesh --socket <path> --data-dir <dir>
  [--bind <ip:port>]...       bind these addresses instead of every interface
  [--port <port>]             the UDP port on every interface (default: last one, else any)
  [--relay n0|off|<url,...>]  relays for devices on other networks (default: n0, or the
                              person's own relay with --relay-token-file)
  [--relay-token-file <path>] the access token of the person's own relay, read once at start;
                              sent only to relays named by URL, never logged
  [--heartbeat-ms <ms>]       default 1000
  [--offline-ms <ms>]         default 3000
  [--forward-max-body <bytes>] the largest request body forwarded (default 64 MiB)
  [--relay-forward-rate <bytes/s>] forwarded bodies on a relay path are paced to this, so
                              presence still passes (default 65536 through n0's relays, 4194304
                              through a relay named by URL; 0: not paced)
  [--relay-max-body <bytes>]  the largest body forwarded on a relay path (default 4 MiB)
  [--assume-relayed]          treat every path as a relay path (to try the relay rules on a LAN)
  [--git-sync-ms <ms>|off]    how often shared projects' git refs sync (default 60000)
  [--exit-with-stdin]         stop when stdin closes (the parent is gone)
  [--confirm-key-stdin]       read the confirmation capability, 64 hex characters, as stdin's
                              first line; only the parent process may then confirm signatures
                              with the person key (without it, nothing is ever signed with it)
  [--signature-ttl-ms <ms>]   how long a signature waits for confirmation (default 90000)
  [--version]";

struct Args {
    socket: PathBuf,
    exit_with_stdin: bool,
    confirm_key_stdin: bool,
    cfg: Config,
}

fn parse_args(args: &[String]) -> Result<Option<Args>> {
    let mut socket = None;
    let mut data_dir = None;
    let mut binds: Vec<SocketAddr> = Vec::new();
    let mut port = None;
    let mut relay = None;
    let mut relay_token = None;
    let mut heartbeat = None;
    let mut offline = None;
    let mut exit_with_stdin = false;
    let mut forward_max_body = None;
    let mut git_sync = None;
    let mut confirm_key_stdin = false;
    let mut signature_ttl = None;
    let mut assume_relayed = false;
    let mut relay_rate = None;
    let mut relay_max_body = None;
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
            "--confirm-key-stdin" => {
                confirm_key_stdin = true;
                i += 1;
                continue;
            }
            "--assume-relayed" => {
                assume_relayed = true;
                i += 1;
                continue;
            }
            "--relay-forward-rate" => {
                relay_rate = Some(value()?.parse::<u64>().context("--relay-forward-rate")?)
            }
            "--relay-max-body" => relay_max_body = Some(value()?.parse::<u64>().context("--relay-max-body")?),
            "--signature-ttl-ms" => {
                signature_ttl = Some(Duration::from_millis(value()?.parse().context("--signature-ttl-ms")?))
            }
            "--socket" => socket = Some(PathBuf::from(value()?)),
            "--data-dir" => data_dir = Some(PathBuf::from(value()?)),
            "--bind" => binds.push(value()?.parse().context("--bind")?),
            "--port" => port = Some(value()?.parse::<u16>().context("--port")?),
            "--relay" => {
                relay = Some(match value()?.as_str() {
                    "n0" => RelayChoice::N0,
                    "off" => RelayChoice::Off,
                    urls => RelayChoice::Custom(urls.split(',').map(str::to_string).collect()),
                })
            }
            // Read at once, so a missing or unreadable file stops the start with its own error
            "--relay-token-file" => relay_token = Some(RelayToken::read(std::path::Path::new(&value()?))?),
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
    let relays = relay::setup(relay, relay_token, relay_rate)?;
    cfg.relay = relays.relay;
    cfg.relay_token = relays.token;
    cfg.relay_forward_rate = relays.forward_rate;
    if let Some(h) = heartbeat {
        cfg.heartbeat = h;
    }
    if let Some(o) = offline {
        cfg.offline_after = o;
    }
    if let Some(m) = forward_max_body {
        cfg.forward_max_body = m;
    }
    cfg.assume_relayed = assume_relayed;
    if let Some(m) = relay_max_body {
        cfg.relay_max_body = m;
    }
    if let Some(g) = git_sync {
        cfg.git_sync = g;
    }
    if let Some(t) = signature_ttl {
        cfg.signature_ttl = t;
    }
    if cfg.offline_after <= cfg.heartbeat {
        bail!("--offline-ms must be longer than the heartbeat");
    }
    Ok(Some(Args { socket, exit_with_stdin, confirm_key_stdin, cfg }))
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

/// The capability, from stdin's first line: a pipe only the parent holds, read before anything
/// else, so the secret is never in an argument, the environment or a file. The parent is the core:
/// a confirmation from any other process is refused, whatever proof it carries.
fn read_capability() -> Result<Capability> {
    let mut line = zeroize::Zeroizing::new(String::new());
    std::io::stdin().read_line(&mut line).context("reading the capability from stdin")?;
    let secret = Capability::parse_secret(&line).context("the capability on stdin")?;
    // SAFETY: getppid has no preconditions and cannot fail
    let parent = unsafe { libc::getppid() };
    Ok(Capability::new(secret, u32::try_from(parent).ok()))
}

fn main() -> Result<()> {
    claudio_mesh::panic_line::install();
    let args: Vec<String> = std::env::args().collect();
    let Some(mut a) = parse_args(&args)? else { return Ok(()) };
    if a.confirm_key_stdin {
        a.cfg.capability = Some(Arc::new(read_capability()?));
    }
    // Two workers were too few: one task that blocked (a slow fsync under a lock, on a user's
    // machine) parked both, and every RPC stalled. One per core, and at least four, so a blocked
    // worker leaves others to answer; the threads are idle when there is nothing to do
    let workers = std::thread::available_parallelism().map_or(4, |n| n.get()).max(4);
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(workers).enable_all().build()?;
    rt.block_on(run(a))
}
