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
/// The largest sealed batch read back; a larger one is skipped unread, as unreadable
pub const MAX_BLOB: usize = 256 << 20;
/// What one round reads of the refs' blobs at most, all refs together; the rest waits for the next
/// round. Anyone who can push to the remote decides what the refs hold: without it, one commit of a
/// few GiB would be read whole into memory before any check.
pub const MAX_ROUND_READ: usize = 512 << 20;

const FIXED_ENV: [(&str, &str); 9] = [
    ("GIT_TERMINAL_PROMPT", "0"),
    // git's messages in the daemon's language whatever the machine's locale: they reach the log and
    // the errors the core shows, beside the daemon's own English
    ("LC_ALL", "C"),
    // The transports git may use: a remote comes from an invite, which another person wrote, and a
    // `<helper>::` URL would run whatever `git-remote-<helper>` is on the PATH (`fd::` and `ext::`
    // among them). `insteadOf` rewrites still apply first.
    ("GIT_ALLOW_PROTOCOL", "file:git:http:https:ssh"),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_remote_that_runs_a_helper_or_an_option_is_refused() {
        assert!(check_url("-uevil").is_err());
        assert!(check_url("EXT::sh -c id").is_err());
        check_url("/tmp/remote.git").unwrap();
        check_url("git@example.org:team/board.git").unwrap();
    }

    #[test]
    fn a_push_the_host_refuses_is_not_taken_for_another_history() {
        let nff = "To /r.git\n!\trefs/claudio/x:refs/claudio/x\t[rejected] (non-fast-forward)\nDone\n";
        assert!(matches!(classify_push(nff, ""), Some(Pushed::Rejected(_))));
        let first = "!\trefs/claudio/x:refs/claudio/x\t[rejected] (fetch first)\n";
        assert!(matches!(classify_push(first, ""), Some(Pushed::Rejected(_))));
        // GitHub's answer to a blob over 100 MiB, as spike S2 recorded it
        let out = "To github.com:o/r.git\n!\trefs/claudio/x:refs/claudio/x\t[remote rejected] (pre-receive hook declined)\nDone\n";
        let err = "remote: error: Trace: 0123\nremote: error: File batch is 101.00 MB; this exceeds GitHub's file size limit of 100.00 MB\nerror: failed to push some refs\n";
        let Some(Pushed::Refused(m)) = classify_push(out, err) else { panic!("not a refusal") };
        assert!(
            m.contains("exceeds GitHub's file size limit") && m.contains("pre-receive hook declined"),
            "{m}"
        );
        let fail = "!\trefs/claudio/x:refs/claudio/x\t[remote failure] (remote failed to report status)\n";
        assert!(matches!(classify_push(fail, ""), Some(Pushed::Refused(_))));
        assert_eq!(classify_push("=\trefs/claudio/x:refs/claudio/x\t[up to date]\n", ""), None);
        // A host's long text is cut
        let Some(Pushed::Refused(m)) = classify_push(out, &"remote: é".repeat(1000)) else { panic!() };
        assert!(m.len() <= 600);
    }

    #[tokio::test]
    async fn git_refuses_a_transport_outside_the_list() {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-git-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let g = Git::open(&dir.join("repo")).await.unwrap();
        // `fd::` runs git-remote-fd; ext:: is refused before git, so ask git with fd::
        let e = g.fetch("fd::7", "refs/claudio/v1/x", "refs/claudio-remote/v1/x").await.unwrap_err();
        assert!(format!("{e:#}").contains("transport 'fd' not allowed"), "{e:#}");
        // A local bare repository is a file transport, allowed
        let remote = dir.join("remote.git");
        let out = std::process::Command::new("git")
            .args(["init", "--bare", "--quiet"])
            .arg(&remote)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap();
        assert!(out.status.success());
        g.fetch(remote.to_str().unwrap(), "refs/claudio/v1/x", "refs/claudio-remote/v1/x").await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// The outcome of a push of one ref.
#[derive(Debug, PartialEq, Eq)]
pub enum Pushed {
    Ok,
    /// The remote holds another history for the ref (not a fast-forward)
    Rejected(String),
    /// The host refused the push for a reason of its own: a size limit, a rule, a hook (`pre-receive
    /// hook declined`), anything but another history. Spike S2 met it on both forges for a blob over
    /// 100 MiB (plan §7.6d); starting the ref over would be refused the same way.
    Refused(String),
}

/// What `git push --porcelain` said of one ref: `!` lines are refusals, and git's own `[rejected]`
/// (non-fast-forward, fetch first, stale info, already exists) is the only kind another history
/// explains. Everything else (`[remote rejected]`, `[remote failure]`) is the host's, reported with
/// the host's own words: its `remote:` lines and the reason in brackets.
pub fn classify_push(stdout: &str, stderr: &str) -> Option<Pushed> {
    let line = stdout.lines().find(|l| l.starts_with('!'))?;
    let summary = line.split('\t').nth(2).unwrap_or(line).trim();
    if summary.starts_with("[rejected]") {
        return Some(Pushed::Rejected(line.to_string()));
    }
    let remote: Vec<&str> = stderr
        .lines()
        .filter_map(|l| l.strip_prefix("remote:"))
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let mut message = remote.join(" / ");
    if !message.is_empty() {
        message.push_str(" / ");
    }
    message.push_str(summary);
    // A host's text is bounded before it reaches the log and the core
    let cut = (0..=message.len().min(600)).rev().find(|i| message.is_char_boundary(*i)).unwrap_or(0);
    message.truncate(cut);
    Some(Pushed::Refused(message))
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
            .run_status(&["push", "--porcelain", "--no-verify", url, &spec], None, NETWORK_TIMEOUT)
            .await?;
        if let Some(p) = classify_push(&String::from_utf8_lossy(&out), &String::from_utf8_lossy(&err)) {
            return Ok(p);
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

    /// Points `name` at `commit`, or removes it when `commit` is `None`.
    pub async fn set_ref(&self, name: &str, commit: Option<&str>) -> Result<()> {
        match commit {
            Some(c) => self.run(&["update-ref", name, c], None, LOCAL_TIMEOUT).await?,
            None => self.run(&["update-ref", "-d", name], None, LOCAL_TIMEOUT).await?,
        };
        Ok(())
    }

    /// Whether `old` is an ancestor of `new` (or the same commit).
    pub async fn is_ancestor(&self, old: &str, new: &str) -> Result<bool> {
        let (code, _, _) =
            self.run_status(&["merge-base", "--is-ancestor", old, new], None, LOCAL_TIMEOUT).await?;
        Ok(code == 0)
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

    /// Each commit's batch blob, in one `git cat-file --batch` (plan §7.6b: no process per batch),
    /// after one `--batch-check` for their sizes, so nothing is read before its size is known. A
    /// commit without a batch, or with one over [`MAX_BLOB`], gives an empty vector. Stops before
    /// the blob that would take what was read past `budget`, which it lowers: the vector can be
    /// shorter than `commits`, and the caller reads the rest in a later round.
    pub async fn batches(&self, commits: &[String], budget: &mut usize) -> Result<Vec<Vec<u8>>> {
        if commits.is_empty() {
            return Ok(Vec::new());
        }
        let input: String = commits.iter().map(|c| format!("{c}:{BATCH_FILE}\n")).collect();
        let out = self.run(&["cat-file", "--batch-check"], Some(input.as_bytes()), LOCAL_TIMEOUT).await?;
        let out = String::from_utf8_lossy(&out);
        let mut lines = out.lines();
        // Per commit: the blob to read, or none
        let mut wanted: Vec<Option<(String, usize)>> = Vec::with_capacity(commits.len());
        let mut total = 0usize;
        for _ in commits {
            let line = lines.next().ok_or_else(|| anyhow!("cat-file: cut short"))?;
            let parts: Vec<&str> = line.split(' ').collect();
            // "<name> missing", or not a blob: no batch in that commit
            let blob = match parts.as_slice() {
                [sha, "blob", size] => {
                    let size: usize = size.parse().context("cat-file: a size")?;
                    (size <= MAX_BLOB).then(|| (sha.to_string(), size))
                }
                _ => None,
            };
            if let Some((_, size)) = &blob {
                if total + size > *budget {
                    break;
                }
                total += size;
            }
            wanted.push(blob);
        }
        *budget -= total;
        let input: String = wanted.iter().flatten().map(|(sha, _)| format!("{sha}\n")).collect();
        let out = if input.is_empty() {
            Vec::new()
        } else {
            self.run(&["cat-file", "--batch"], Some(input.as_bytes()), LOCAL_TIMEOUT).await?
        };
        let mut blobs = Vec::with_capacity(wanted.len());
        let mut at = 0;
        for w in wanted {
            let Some((_, size)) = w else {
                blobs.push(Vec::new());
                continue;
            };
            let nl =
                out[at..].iter().position(|b| *b == b'\n').ok_or_else(|| anyhow!("cat-file: cut short"))?;
            at += nl + 1;
            if at + size > out.len() {
                bail!("cat-file: a blob cut short");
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
