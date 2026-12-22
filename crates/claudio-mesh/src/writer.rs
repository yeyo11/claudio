//! Every file the daemon writes while it runs goes through one writer thread, never under a lock.
//!
//! A real user's daemon froze (2026-12-22): `state.json` was written with `sync_all` while the `id`
//! mutex was held, on every address frame, so one slow fsync parked the runtime's workers behind
//! that mutex and every RPC stalled past the core's timeout. Now the callers take a snapshot under
//! their lock and hand it here; the disk work happens on a thread of its own, so a slow disk delays
//! the files only.
//!
//! - **Order.** Jobs run one at a time, in the order they were handed over.
//! - **Coalescing.** A whole-file replacement that waits behind nothing touching the same file takes
//!   the newer snapshot in place: the newest one wins and a burst of changes is one write. Appends
//!   to the same file queued back to back become one write.
//! - **No torn file.** A replacement is written to a temporary file, fsynced and renamed over the
//!   old one, so a crash leaves the old file or the new one. An append is one write of whole frames.
//! - **Durability on demand.** [`Writer::flush`] waits until everything handed over before it is on
//!   disk, for the callers whose answer promises it (an RPC that changed the identity) or whose data
//!   must be stored before it leaves the device (this device's own ops).
//!
//! [`Writer::inline`] runs each job in the caller instead: the project store's own tests and code
//! that reads a project at start-up use it, where nothing else waits.

use std::collections::VecDeque;
use std::io::Write as _;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{JoinHandle, ThreadId};

use anyhow::{Context, Result};
use serde::Serialize;
use tokio::sync::{oneshot, watch};

/// Called on the writer thread before each job, with the job's path: a seam for the tests that make
/// the disk slow.
#[derive(Clone)]
pub struct WriteHook(pub Arc<dyn Fn(&Path) + Send + Sync>);

impl std::fmt::Debug for WriteHook {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WriteHook")
    }
}

type Make = Box<dyn FnOnce() -> Result<Vec<u8>> + Send>;
type Run = Box<dyn FnOnce() -> Result<()> + Send>;

enum Work {
    /// The whole file, made from a snapshot on the writer thread (serialising a large profile is
    /// work too). `create_parent: false` skips the write when the directory is gone: a project
    /// left meanwhile must not come back as a directory of one file.
    Replace { make: Make, create_parent: bool },
    /// Frames added to the end of a log; its directories are made (0700) when missing
    Append(Vec<u8>),
    /// Anything else in the same order (a log rewritten, a directory removed): never coalesced,
    /// and nothing queued after it is coalesced with anything before it
    Run(Run),
}

struct Job {
    path: PathBuf,
    work: Work,
    waiters: Vec<oneshot::Sender<Result<(), String>>>,
}

impl Job {
    fn run(self, hook: Option<&WriteHook>) -> (Result<()>, Vec<oneshot::Sender<Result<(), String>>>) {
        if let Some(h) = hook {
            (h.0)(&self.path);
        }
        let r = match self.work {
            Work::Replace { make, create_parent } => replace(&self.path, make, create_parent),
            Work::Append(bytes) => append(&self.path, &bytes),
            Work::Run(f) => f(),
        };
        (r, self.waiters)
    }
}

fn mkdir(dir: &Path) -> Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .with_context(|| format!("creating {}", dir.display()))
}

/// Write then rename, mode 0600, so a crash leaves the old file or the new one, never half of one.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let name = path.file_name().context("a file name")?.to_string_lossy();
    let tmp = path.with_file_name(format!("{name}.tmp"));
    let mut f = std::fs::OpenOptions::new().create(true).write(true).truncate(true).mode(0o600).open(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn replace(path: &Path, make: Make, create_parent: bool) -> Result<()> {
    let dir = path.parent().context("a parent directory")?;
    if create_parent {
        mkdir(dir)?;
    } else if !dir.exists() {
        return Ok(());
    }
    write_atomic(path, &make()?)
}

fn append(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(dir) = path.parent() {
        mkdir(dir)?;
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(path)?;
    f.write_all(bytes)?;
    f.sync_data()?;
    Ok(())
}

#[derive(Default)]
struct Queue {
    jobs: VecDeque<(u64, Job)>,
    /// The number the next job takes; numbers start at 1
    next: u64,
    /// Every job numbered up to this one is on disk (or was folded into one that is)
    done: u64,
    closed: bool,
}

impl Queue {
    fn push(&mut self, job: Job) {
        let Job { path, work, waiters } = job;
        let work = match work {
            Work::Replace { make, create_parent } => {
                // The last job on this file, unless a barrier comes after it
                let last = self
                    .jobs
                    .iter_mut()
                    .rev()
                    .find(|(_, j)| j.path == path || matches!(j.work, Work::Run(_)));
                if let Some((_, j)) = last
                    && j.path == path
                    && matches!(j.work, Work::Replace { .. })
                {
                    j.work = Work::Replace { make, create_parent };
                    j.waiters.extend(waiters);
                    return;
                }
                Work::Replace { make, create_parent }
            }
            Work::Append(bytes) => {
                if let Some((_, j)) = self.jobs.back_mut()
                    && j.path == path
                    && let Work::Append(b) = &mut j.work
                {
                    b.extend_from_slice(&bytes);
                    j.waiters.extend(waiters);
                    return;
                }
                Work::Append(bytes)
            }
            w => w,
        };
        let n = self.next;
        self.next += 1;
        self.jobs.push_back((n, Job { path, work, waiters }));
    }

    /// The last number handed out: what a flush now waits for.
    fn last(&self) -> u64 {
        self.next.saturating_sub(1)
    }

    /// After a job ran: everything before the first job still queued is done.
    fn settle(&mut self) {
        self.done = match self.jobs.front() {
            Some((n, _)) => n - 1,
            None => self.last(),
        };
    }
}

struct Shared {
    queue: Mutex<Queue>,
    wake: Condvar,
    done: watch::Sender<u64>,
    hook: Option<WriteHook>,
}

impl Shared {
    fn work(&self) {
        loop {
            let job = {
                let mut q = self.queue.lock().unwrap();
                loop {
                    if let Some((_, job)) = q.jobs.pop_front() {
                        break job;
                    }
                    if q.closed {
                        return;
                    }
                    q = self.wake.wait(q).unwrap();
                }
            };
            let path = job.path.clone();
            let (r, waiters) = job.run(self.hook.as_ref());
            let r = r.map_err(|e| {
                eprintln!("claudio-mesh: could not write {}: {e:#}", path.display());
                format!("{e:#}")
            });
            for w in waiters {
                let _ = w.send(r.clone());
            }
            let done = {
                let mut q = self.queue.lock().unwrap();
                q.settle();
                q.done
            };
            self.wake.notify_all();
            self.done.send_replace(done);
        }
    }
}

/// The thread, stopped and joined when the last [`Writer`] goes, after it wrote what was queued.
struct Thread {
    shared: Arc<Shared>,
    handle: Mutex<Option<JoinHandle<()>>>,
    id: ThreadId,
}

impl Drop for Thread {
    fn drop(&mut self) {
        self.shared.queue.lock().unwrap().closed = true;
        self.shared.wake.notify_all();
        if std::thread::current().id() != self.id
            && let Some(h) = self.handle.lock().unwrap().take()
        {
            let _ = h.join();
        }
    }
}

/// A handle on the writer; clones share it.
#[derive(Clone)]
pub struct Writer {
    thread: Option<Arc<Thread>>,
}

impl std::fmt::Debug for Writer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(if self.thread.is_some() { "Writer(thread)" } else { "Writer(inline)" })
    }
}

/// The outcome of one job, for a caller that must know its file is on disk before it answers.
pub struct Written(oneshot::Receiver<Result<(), String>>);

impl Written {
    pub async fn done(self) -> Result<()> {
        match self.0.await {
            Ok(r) => r.map_err(anyhow::Error::msg),
            Err(_) => Err(anyhow::anyhow!("the writer stopped before the write")),
        }
    }
}

impl Writer {
    /// A writer thread of its own.
    pub fn spawn(hook: Option<WriteHook>) -> Writer {
        let (done, _) = watch::channel(0);
        let shared = Arc::new(Shared {
            queue: Mutex::new(Queue { next: 1, ..Default::default() }),
            wake: Condvar::new(),
            done,
            hook,
        });
        let s = shared.clone();
        let handle = std::thread::Builder::new()
            .name("claudio-mesh-writer".into())
            .spawn(move || s.work())
            .expect("starting the writer thread");
        let id = handle.thread().id();
        Writer { thread: Some(Arc::new(Thread { shared, handle: Mutex::new(Some(handle)), id })) }
    }

    /// Each job runs in the caller, at once.
    pub fn inline() -> Writer {
        Writer { thread: None }
    }

    /// Hands a job over; inline, runs it and returns its outcome. On the thread a failure is logged
    /// there, and the returned receiver hears it.
    fn submit(&self, path: PathBuf, work: Work) -> (Result<()>, Written) {
        let (tx, rx) = oneshot::channel();
        let job = Job { path, work, waiters: vec![tx] };
        match &self.thread {
            None => {
                let (r, waiters) = job.run(None);
                let sent = r.as_ref().map(|_| ()).map_err(|e| format!("{e:#}"));
                for w in waiters {
                    let _ = w.send(sent.clone());
                }
                (r, Written(rx))
            }
            Some(t) => {
                t.shared.queue.lock().unwrap().push(job);
                t.shared.wake.notify_all();
                (Ok(()), Written(rx))
            }
        }
    }

    /// The whole file from a snapshot, serialised as pretty JSON on the writer thread.
    pub fn save_json<T: Serialize + Send + 'static>(
        &self,
        path: PathBuf,
        value: T,
        create_parent: bool,
    ) -> (Result<()>, Written) {
        let make: Make = Box::new(move || Ok(serde_json::to_vec_pretty(&value)?));
        self.submit(path, Work::Replace { make, create_parent })
    }

    /// Frames added to the end of a file.
    pub fn append(&self, path: PathBuf, bytes: Vec<u8>) -> Result<()> {
        self.submit(path, Work::Append(bytes)).0
    }

    /// Any other disk work, in order with the rest; `path` names it in a failure's log line.
    pub fn run(
        &self,
        path: PathBuf,
        f: impl FnOnce() -> Result<()> + Send + 'static,
    ) -> (Result<()>, Written) {
        self.submit(path, Work::Run(Box::new(f)))
    }

    /// Waits, without blocking a thread, until every job handed over before the call is on disk.
    pub async fn flush(&self) {
        let Some(t) = &self.thread else { return };
        let target = t.shared.queue.lock().unwrap().last();
        let mut rx = t.shared.done.subscribe();
        let _ = rx.wait_for(|d| *d >= target).await;
    }

    /// [`Self::flush`] for code that is not async; never on the runtime's threads but in a rare
    /// path, since it blocks the thread for as long as the disk takes.
    pub fn flush_blocking(&self) {
        let Some(t) = &self.thread else { return };
        if std::thread::current().id() == t.id {
            return;
        }
        let mut q = t.shared.queue.lock().unwrap();
        let target = q.last();
        while q.done < target {
            q = t.shared.wake.wait(q).unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-writer-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A hook that holds the first job until the test lets it go, and counts the jobs.
    struct Gate {
        started: mpsc::Receiver<PathBuf>,
        release: Arc<(Mutex<bool>, Condvar)>,
        runs: Arc<AtomicUsize>,
    }

    fn gated() -> (WriteHook, Gate) {
        let (tx, started) = mpsc::channel();
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let runs = Arc::new(AtomicUsize::new(0));
        let (r, n) = (release.clone(), runs.clone());
        let tx = Mutex::new(tx);
        let hook = WriteHook(Arc::new(move |p: &Path| {
            n.fetch_add(1, Ordering::SeqCst);
            let _ = tx.lock().unwrap().send(p.to_path_buf());
            let (m, cv) = &*r;
            let open = m.lock().unwrap();
            // Bounded, so a failing test cannot hang the run
            let _ = cv.wait_timeout_while(open, Duration::from_secs(30), |open| !*open).unwrap();
        }));
        (hook, Gate { started, release, runs })
    }

    impl Gate {
        fn wait_started(&self) -> PathBuf {
            self.started.recv_timeout(Duration::from_secs(30)).expect("the writer started a job")
        }
        fn open(&self) {
            let (m, cv) = &*self.release;
            *m.lock().unwrap() = true;
            cv.notify_all();
        }
    }

    #[test]
    fn the_newest_snapshot_wins_and_a_burst_is_one_write() {
        let dir = scratch("coalesce");
        let (hook, gate) = gated();
        let w = Writer::spawn(Some(hook));
        let busy = dir.join("busy.json");
        let state = dir.join("state.json");
        w.save_json(busy.clone(), 0, false).0.unwrap();
        assert_eq!(gate.wait_started(), busy);
        // Queued behind a slow write: these fold into one, the newest
        for i in 1..=50 {
            w.save_json(state.clone(), i, false).0.unwrap();
        }
        gate.open();
        w.flush_blocking();
        assert_eq!(std::fs::read_to_string(&state).unwrap(), "50");
        assert_eq!(gate.runs.load(Ordering::SeqCst), 2, "one write for the busy file, one for the burst");
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&state).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(!dir.join("state.json.tmp").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn appends_keep_their_order_and_a_job_in_between_is_a_barrier() {
        let dir = scratch("order");
        let (hook, gate) = gated();
        let w = Writer::spawn(Some(hook));
        let log = dir.join("logs").join("a.log");
        w.save_json(dir.join("busy.json"), 0, false).0.unwrap();
        gate.wait_started();
        w.append(log.clone(), b"1".to_vec()).unwrap();
        w.append(log.clone(), b"2".to_vec()).unwrap();
        let meta = dir.join("meta.json");
        w.save_json(meta.clone(), "old", false).0.unwrap();
        // A barrier: the replacement after it is not folded into the one before
        let seen = Arc::new(Mutex::new(None));
        let s = seen.clone();
        let m = meta.clone();
        w.run(dir.clone(), move || {
            *s.lock().unwrap() = Some(std::fs::read_to_string(&m)?);
            Ok(())
        })
        .0
        .unwrap();
        w.save_json(meta.clone(), "new", false).0.unwrap();
        w.append(log.clone(), b"3".to_vec()).unwrap();
        gate.open();
        w.flush_blocking();
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "123");
        assert_eq!(seen.lock().unwrap().as_deref(), Some("\"old\""));
        assert_eq!(std::fs::read_to_string(&meta).unwrap(), "\"new\"");
        // The log's missing directory was made private
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(dir.join("logs")).unwrap().permissions().mode() & 0o777, 0o700);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_flush_waits_for_what_was_handed_over_before_it_and_a_gone_directory_is_not_made_again() {
        let dir = scratch("flush");
        let (hook, gate) = gated();
        let w = Writer::spawn(Some(hook));
        let file = dir.join("sync.json");
        let (_, written) = w.save_json(file.clone(), 1, false);
        gate.wait_started();
        let w2 = w.clone();
        let flushed = tokio::spawn(async move { w2.flush().await });
        assert!(!flushed.is_finished());
        gate.open();
        flushed.await.unwrap();
        written.done().await.unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "1");
        // A project left meanwhile: its directory stays gone
        let gone = dir.join("gone").join("sync.json");
        let (_, written) = w.save_json(gone.clone(), 2, false);
        written.done().await.unwrap();
        assert!(!gone.parent().unwrap().exists());
        // A failure reaches the one who waits for it
        let (_, written) = w.run(dir.clone(), || anyhow::bail!("disk full"));
        assert!(written.done().await.unwrap_err().to_string().contains("disk full"));
        drop(w);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_last_handle_writes_what_was_queued_before_the_thread_ends() {
        let dir = scratch("drop");
        let w = Writer::spawn(None);
        for i in 0..20 {
            w.save_json(dir.join("state.json"), i, false).0.unwrap();
            w.append(dir.join("a.log"), vec![b'x']).unwrap();
        }
        drop(w);
        assert_eq!(std::fs::read_to_string(dir.join("state.json")).unwrap(), "19");
        assert_eq!(std::fs::read(dir.join("a.log")).unwrap().len(), 20);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
