//! The git CLI, as the refs sync drives it (plan §7.3, §7.6b): a bare repository of the daemon's
//! own per project, an explicit URL and refspec on every fetch and push, and nothing written to the
//! person's clones or their remotes' configuration.
//!
//! - **The person's git.** Fetches and pushes go through the `git` on the daemon's `PATH` with the
//!   person's own configuration, so their credential helpers, SSH keys and `insteadOf` rules apply.
//!   What could run code of a repository or a remote is switched off on every call: hooks
//!   (`core.hooksPath=/dev/null`, `--no-verify`), the `ext::` transport, commit signing, and
//!   prompts (`GIT_TERMINAL_PROMPT=0`): a daemon has no terminal to ask on.
//! - **Nothing in clear.** A commit's author, committer, dates and message are fixed, so a reader of
//!   the remote learns no time, name or count from them; what a batch holds is in its sealed blob.

use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

/// A fetch or a push that takes longer than this is given up (a remote that hangs)
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
/// A local git command
const LOCAL_TIMEOUT: Duration = Duration::from_secs(60);
/// The blob a batch commit's tree holds
pub const BATCH_FILE: &str = "batch";
/// The largest sealed batch read back
const MAX_BLOB: usize = 256 << 20;

const FIXED_ENV: [(&str, &str); 7] = [
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GIT_AUTHOR_NAME", "claudio"),
    ("GIT_AUTHOR_EMAIL", "claudio@mesh.invalid"),
    ("GIT_AUTHOR_DATE", "@0 +0000"),
    ("GIT_COMMITTER_NAME", "claudio"),
    ("GIT_COMMITTER_EMAIL", "claudio@mesh.invalid"),
    ("GIT_COMMITTER_DATE", "@0 +0000"),
];

const FIXED_CONFIG: [&str; 10] = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "commit.gpgSign=false",
    "-c",
    "protocol.ext.allow=never",
    "-c",
    "gc.auto=0",
    "-c",
    "maintenance.auto=false",
];

/// A remote as the sync layer accepts it: not an option, not the `ext::` transport.
pub fn check_url(url: &str) -> Result<()> {
    if url.starts_with('-') {
        bail!("a remote does not start with '-'");
    }
    if url.to_ascii_lowercase().starts_with("ext::") {
        bail!("the ext:: transport runs commands; it is not used");
    }
    Ok(())
}

/// The outcome of a push of one ref.
#[derive(Debug, PartialEq, Eq)]
pub enum Pushed {
    Ok,
    /// The remote holds another history for the ref (not a fast-forward)
    Rejected(String),
}

pub struct Git {
    dir: PathBuf,
}

impl Git {
    /// The bare repository at `dir`, made on first use (0700, like the rest of the project's files).
    pub async fn open(dir: &Path) -> Result<Git> {
        let g = Git { dir: dir.to_path_buf() };
        if !dir.join("HEAD").exists() {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)
                .with_context(|| format!("creating {}", dir.display()))?;
            g.run(&["init", "--bare", "--quiet"], None, LOCAL_TIMEOUT).await?;
        }
        Ok(g)
    }

    async fn run(&self, args: &[&str], stdin: Option<&[u8]>, timeout: Duration) -> Result<Vec<u8>> {
        let (code, out, err) = self.run_status(args, stdin, timeout).await?;
        if code != 0 {
            bail!("git {} failed ({code}): {}", args[0], tail(&err));
        }
        Ok(out)
    }

    async fn run_status(
        &self,
        args: &[&str],
        stdin: Option<&[u8]>,
        timeout: Duration,
    ) -> Result<(i32, Vec<u8>, Vec<u8>)> {
        let mut cmd = Command::new("git");
        cmd.args(FIXED_CONFIG)
            .args(args)
            .env("GIT_DIR", &self.dir)
            .envs(FIXED_ENV)
            .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn().context("running git (is it installed?)")?;
        let input = stdin.map(<[u8]>::to_vec);
        let mut sin = child.stdin.take();
        let mut sout = child.stdout.take().expect("piped");
        let mut serr = child.stderr.take().expect("piped");
        let work = async {
            let feed = async {
                if let (Some(s), Some(b)) = (sin.as_mut(), input.as_ref()) {
                    s.write_all(b).await?;
                }
                drop(sin.take());
                Ok::<_, std::io::Error>(())
            };
            let mut out = Vec::new();
            let mut err = Vec::new();
            let mut serr = (&mut serr).take(64 << 10);
            let (f, o, e) = tokio::join!(feed, sout.read_to_end(&mut out), serr.read_to_end(&mut err));
            f?;
            o?;
            e?;
            let status = child.wait().await?;
            Ok::<_, std::io::Error>((status.code().unwrap_or(-1), out, err))
        };
        match tokio::time::timeout(timeout, work).await {
            Ok(r) => Ok(r?),
            Err(_) => bail!("git {} took over {} s", args[0], timeout.as_secs()),
        }
    }

    /// Fetches every ref under `remote_dir` of `url` into `local_dir` here, pruning the ones gone.
    pub async fn fetch(&self, url: &str, remote_dir: &str, local_dir: &str) -> Result<()> {
        check_url(url)?;
        let spec = format!("+{remote_dir}/*:{local_dir}/*");
        self.run(
            &["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--prune", url, &spec],
            None,
            NETWORK_TIMEOUT,
        )
        .await?;
        Ok(())
    }

    /// Pushes one local ref to the same name on `url`; `force` replaces the remote's history of it.
    pub async fn push(&self, url: &str, name: &str, force: bool) -> Result<Pushed> {
        check_url(url)?;
        let spec = format!("{}{name}:{name}", if force { "+" } else { "" });
        let (code, out, err) = self
            .run_status(&["push", "--porcelain", "--no-verify", "--quiet", url, &spec], None, NETWORK_TIMEOUT)
            .await?;
        let out = String::from_utf8_lossy(&out);
        if let Some(line) = out.lines().find(|l| l.starts_with('!')) {
            return Ok(Pushed::Rejected(line.to_string()));
        }
        if code != 0 {
            bail!("git push failed ({code}): {}", tail(&err));
        }
        Ok(Pushed::Ok)
    }

    /// Every ref under `dir`, with the commit it points at.
    pub async fn refs(&self, dir: &str) -> Result<Vec<(String, String)>> {
        let out = self
            .run(&["for-each-ref", "--format=%(refname) %(objectname)", dir], None, LOCAL_TIMEOUT)
            .await?;
        Ok(String::from_utf8_lossy(&out)
            .lines()
            .filter_map(|l| l.split_once(' ').map(|(r, c)| (r.to_string(), c.to_string())))
            .collect())
    }

    pub async fn resolve(&self, name: &str) -> Result<Option<String>> {
        let (code, out, _) =
            self.run_status(&["rev-parse", "--verify", "--quiet", name], None, LOCAL_TIMEOUT).await?;
        Ok((code == 0).then(|| String::from_utf8_lossy(&out).trim().to_string()))
    }

    /// The commits from `since` (excluded) to `tip`, oldest first, and whether `since` was not an
    /// ancestor of `tip` (the writer replaced its history): then every commit of `tip`.
    pub async fn commits(&self, tip: &str, since: Option<&str>) -> Result<(Vec<String>, bool)> {
        let mut rerooted = false;
        let mut args = vec!["rev-list", "--reverse", tip];
        let exclude;
        if let Some(old) = since {
            let (code, _, _) =
                self.run_status(&["merge-base", "--is-ancestor", old, tip], None, LOCAL_TIMEOUT).await?;
            if code == 0 {
                exclude = format!("^{old}");
                args.push(&exclude);
            } else {
                rerooted = true;
            }
        }
        let out = self.run(&args, None, LOCAL_TIMEOUT).await?;
        Ok((String::from_utf8_lossy(&out).lines().map(str::to_string).collect(), rerooted))
    }

    /// Each commit's batch blob, in one `git cat-file --batch` (plan §7.6b: no process per batch).
    /// A commit without one gives an empty vector.
    pub async fn batches(&self, commits: &[String]) -> Result<Vec<Vec<u8>>> {
        if commits.is_empty() {
            return Ok(Vec::new());
        }
        let input: String = commits.iter().map(|c| format!("{c}:{BATCH_FILE}\n")).collect();
        let out = self.run(&["cat-file", "--batch"], Some(input.as_bytes()), LOCAL_TIMEOUT).await?;
        let mut blobs = Vec::with_capacity(commits.len());
        let mut at = 0;
        for _ in commits {
            let nl =
                out[at..].iter().position(|b| *b == b'\n').ok_or_else(|| anyhow!("cat-file: cut short"))?;
            let head = String::from_utf8_lossy(&out[at..at + nl]).to_string();
            at += nl + 1;
            let parts: Vec<&str> = head.split(' ').collect();
            if parts.len() != 3 || parts[1] != "blob" {
                // "<name> missing", or not a blob: no batch in that commit
                blobs.push(Vec::new());
                continue;
            }
            let size: usize = parts[2].parse().context("cat-file: a size")?;
            if size > MAX_BLOB || at + size > out.len() {
                bail!("cat-file: a blob of {size} bytes");
            }
            blobs.push(out[at..at + size].to_vec());
            at += size + 1;
        }
        Ok(blobs)
    }

    /// A commit holding `sealed` as its batch, on top of `parent` (none: a new root), set as `name`.
    pub async fn write_batch(&self, name: &str, parent: Option<&str>, sealed: &[u8]) -> Result<String> {
        let blob = self.run(&["hash-object", "-w", "--stdin"], Some(sealed), LOCAL_TIMEOUT).await?;
        let blob = String::from_utf8_lossy(&blob).trim().to_string();
        let tree_in = format!("100644 blob {blob}\t{BATCH_FILE}\n");
        let tree = self.run(&["mktree"], Some(tree_in.as_bytes()), LOCAL_TIMEOUT).await?;
        let tree = String::from_utf8_lossy(&tree).trim().to_string();
        let mut args = vec!["commit-tree", "--no-gpg-sign", tree.as_str(), "-m", "claudio"];
        if let Some(p) = parent {
            args.push("-p");
            args.push(p);
        }
        let commit = self.run(&args, None, LOCAL_TIMEOUT).await?;
        let commit = String::from_utf8_lossy(&commit).trim().to_string();
        self.run(&["update-ref", name, &commit], None, LOCAL_TIMEOUT).await?;
        Ok(commit)
    }
}

fn tail(err: &[u8]) -> String {
    let s = String::from_utf8_lossy(err);
    let s = s.trim();
    let start = s.len().saturating_sub(400);
    let start = (start..=s.len()).find(|i| s.is_char_boundary(*i)).unwrap_or(s.len());
    s[start..].to_string()
}
