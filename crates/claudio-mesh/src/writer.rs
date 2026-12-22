//! Every file the daemon writes while it runs goes through one writer thread, never under a lock.
//!
//! A real user's daemon froze (2026-12-22): `state.json` was written with `sync_all` while the `id`
//! mutex was held, on every address frame, so one slow fsync parked the runtime's workers behind
//! that mutex and every RPC stalled past the core's timeout. Now the callers take a snapshot under
//! their lock and hand it here; the disk work happens on a thread of its own, so a slow disk delays
//! the files only.
//!
//! - **Order.** Jobs run one at a time, in the order they were handed over, so what a crash leaves
//!   on disk is always what some first part of them wrote.
//! - **Coalescing.** A whole-file replacement handed over while the last job queued replaces the
//!   same file takes that job's place: the newest snapshot wins and a burst of changes is one
//!   write. Appends to the same file queued back to back become one write. Nothing is folded past a
//!   job queued after it: the newer data would land ahead of a write it came after (a state that
//!   says "enrolled" on disk before the sealed key it rests on).
//! - **No torn file.** A replacement is written to a temporary file, fsynced, renamed over the old
//!   one and its directory fsynced, so a crash leaves the old file or the new one. An append is one
//!   write of whole frames.
//! - **Failures stick.** A file whose last write failed is *broken* until a later write replaces it
//!   whole, since memory then holds what the disk does not. A broken log is never appended to: a
//!   frame after a missing one is a gap its loader cuts at, dropping everything after it.
//! - **Durability on demand.** [`Writer::flush`] waits until everything handed over before it is on
//!   disk and says whether any of it failed since a [`Mark`], for an answer that promises a change
//!   is stored. [`Writer::stored`] waits the same way and fails while any file is broken, for data
//!   that must be stored before it leaves the device (this device's own ops).
//!
//! [`Writer::inline`] runs each job in the caller instead: the project store's own tests and code
//! that reads a project at start-up use it, where nothing else waits; a failure is returned at once.

use std::collections::{HashSet, VecDeque};
use std::io::Write as _;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{JoinHandle, ThreadId};

use anyhow::{Context, Result, anyhow};
use serde::Serialize;
use tokio::sync::{oneshot, watch};

/// Called on the writer thread before each job, with the job's path: a seam for the tests that make
/// the disk slow, or fail (an error fails the job before it touches the disk).
#[derive(Clone)]
pub struct WriteHook(pub Arc<HookFn>);

pub type HookFn = dyn Fn(&Path) -> Result<()> + Send + Sync;

impl std::fmt::Debug for WriteHook {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WriteHook")
    }
}

type Make = Box<dyn FnOnce() -> Result<Vec<u8>> + Send>;
type Run = Box<dyn FnOnce() -> Result<()> + Send>;
type Waiter = oneshot::Sender<Result<(), String>>;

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

#[derive(Clone, Copy)]
enum Kind {
    Replace,
    Append,
    Run,
}

impl Work {
    fn kind(&self) -> Kind {
        match self {
            Work::Replace { .. } => Kind::Replace,
            Work::Append(_) => Kind::Append,
            Work::Run(_) => Kind::Run,
        }
    }
}

struct Job {
    /// The numbers of the jobs folded into this one: the first it took and the newest
    first: u64,
    last: u64,
    path: PathBuf,
    work: Work,
    waiters: Vec<Waiter>,
}

fn exec(path: &Path, work: Work, hook: Option<&WriteHook>) -> Result<()> {
    if let Some(h) = hook {
        (h.0)(path)?;
    }
    match work {
        Work::Replace { make, create_parent } => replace(path, make, create_parent),
        Work::Append(bytes) => append(path, &bytes),
        Work::Run(f) => f(),
    }
}

/// A file created in or renamed into a directory survives a power cut only once the directory is
/// synced too.
fn sync_dir(dir: &Path) -> Result<()> {
    std::fs::File::open(dir).and_then(|d| d.sync_all()).with_context(|| format!("syncing {}", dir.display()))
}

/// Makes `dir` (0700) with its parents, and syncs each directory that got a new entry.
fn mkdir(dir: &Path) -> Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    let mut existing = dir;
    while let Some(parent) = existing.parent() {
        existing = parent;
        if existing.is_dir() {
            break;
        }
    }
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .with_context(|| format!("creating {}", dir.display()))?;
    for d in dir.ancestors().skip(1) {
        sync_dir(d)?;
        if d == existing {
            break;
        }
    }
    Ok(())
}

/// Write then rename, mode 0600, so a crash leaves the old file or the new one, never half of one.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let name = path.file_name().context("a file name")?.to_string_lossy();
    let tmp = path.with_file_name(format!("{name}.tmp"));
    // A temporary file a crash left keeps its own mode (an open sets 0600 only on a file it
    // creates), and a wider one would carry it over the real file through the rename
    match std::fs::remove_file(&tmp) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(e).with_context(|| format!("removing {}", tmp.display()));
        }
        _ => {}
    }
    let mut f = std::fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    std::fs::rename(&tmp, path)?;
    if let Some(dir) = path.parent() {
        sync_dir(dir)?;
    }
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
    let new = !path.exists();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(path)?;
    f.write_all(bytes)?;
    f.sync_data()?;
    if new && let Some(dir) = path.parent() {
        sync_dir(dir)?;
    }
    Ok(())
}

#[derive(Default)]
struct Queue {
    jobs: VecDeque<Job>,
    /// The number the next job takes; numbers start at 1
    next: u64,
    /// Every job numbered up to this one ran (or was folded into one that did)
    done: u64,
    /// The newest number folded into a job that failed, and how it failed
    failed: u64,
    error: String,
    /// Files whose last write failed, not replaced whole since
    broken: HashSet<PathBuf>,
    closed: bool,
    /// The thread is gone: nothing queued will run
    dead: bool,
}

impl Queue {
    fn push(&mut self, path: PathBuf, work: Work, waiter: Waiter) {
        let n = self.next;
        self.next += 1;
        // Only into the last job queued: folding past a later one would put this data on disk
        // ahead of a write handed over before it
        let work = match self.jobs.back_mut() {
            Some(j) if j.path == path => match (&mut j.work, work) {
                (Work::Replace { make: m, create_parent: c }, Work::Replace { make, create_parent }) => {
                    (*m, *c) = (make, create_parent);
                    j.waiters.push(waiter);
                    j.last = n;
                    return;
                }
                (Work::Append(b), Work::Append(bytes)) => {
                    b.extend_from_slice(&bytes);
                    j.waiters.push(waiter);
                    j.last = n;
                    return;
                }
                (_, w) => w,
            },
            _ => work,
        };
        self.jobs.push_back(Job { first: n, last: n, path, work, waiters: vec![waiter] });
    }

    /// The last number handed out: what a flush now waits for.
    fn last(&self) -> u64 {
        self.next.saturating_sub(1)
    }

    /// A job ran: its file's state, then everything before the first job still queued is done.
    fn settle(&mut self, path: &Path, kind: Kind, last: u64, r: &Result<(), String>) {
        match r {
            Err(e) => {
                self.failed = self.failed.max(last);
                self.error.clone_from(e);
                self.broken.insert(path.to_path_buf());
            }
            Ok(()) => match kind {
                Kind::Replace => {
                    self.broken.remove(path);
                }
                // A log rewritten whole or a directory removed: nothing under it is behind memory
                Kind::Run => self.broken.retain(|b| !b.starts_with(path)),
                Kind::Append => {}
            },
        }
        self.done = match self.jobs.front() {
            Some(j) => j.first - 1,
            None => self.last(),
        };
    }
}

struct Shared {
    queue: Mutex<Queue>,
    wake: Condvar,
    /// Moves after each job, and to `u64::MAX` when the thread ends: what an async flush waits on
    progress: watch::Sender<u64>,
    hook: Option<WriteHook>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Queue> {
        // Nothing panics while the queue is held, so a poisoned lock still guards a whole queue
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn work(&self) {
        // Runs however the loop ends, a panic included: no flush may wait for a dead thread
        let _exit = Exit(self);
        loop {
            let (job, refused) = {
                let mut q = self.lock();
                loop {
                    if let Some(job) = q.jobs.pop_front() {
                        let refused = matches!(job.work, Work::Append(_)) && q.broken.contains(&job.path);
                        break (job, refused);
                    }
                    if q.closed {
                        return;
                    }
                    q = self.wake.wait(q).unwrap_or_else(PoisonError::into_inner);
                }
            };
            let Job { last, path, work, waiters, .. } = job;
            let kind = work.kind();
            let r = if refused {
                Err(anyhow!("an earlier write to this file failed, so nothing is appended after it"))
            } else {
                exec(&path, work, self.hook.as_ref())
            };
            let r = r.map_err(|e| {
                eprintln!("claudio-mesh: could not write {}: {e:#}", path.display());
                format!("{e:#}")
            });
            for w in waiters {
                let _ = w.send(r.clone());
            }
            let done = {
                let mut q = self.lock();
                q.settle(&path, kind, last, &r);
                q.done
            };
            self.wake.notify_all();
            self.progress.send_replace(done);
        }
    }
}

/// Marks the thread gone and drops the jobs it will never run, so their waiters hear it.
struct Exit<'a>(&'a Shared);

impl Drop for Exit<'_> {
    fn drop(&mut self) {
        let orphans = {
            let mut q = self.0.lock();
            q.dead = true;
            std::mem::take(&mut q.jobs)
        };
        drop(orphans);
        self.0.wake.notify_all();
        self.0.progress.send_replace(u64::MAX);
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
        self.shared.lock().closed = true;
        self.shared.wake.notify_all();
        if std::thread::current().id() != self.id
            && let Some(h) = self.handle.lock().unwrap_or_else(PoisonError::into_inner).take()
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
            Err(_) => Err(anyhow!("the writer stopped before the write")),
        }
    }
}

/// Where the queue stood, taken before a caller hands its jobs over: [`Writer::flush`] fails when a
/// job handed over after it failed.
#[derive(Clone, Copy, Debug)]
pub struct Mark(u64);

/// What a flush reads once the jobs it waited for ran.
struct Settled {
    failed: u64,
    error: String,
    broken: usize,
}

impl Writer {
    /// A writer thread of its own.
    pub fn spawn(hook: Option<WriteHook>) -> Writer {
        let (progress, _) = watch::channel(0);
        let shared = Arc::new(Shared {
            queue: Mutex::new(Queue { next: 1, ..Default::default() }),
            wake: Condvar::new(),
            progress,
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
        match &self.thread {
            None => {
                let r = exec(&path, work, None);
                let _ = tx.send(r.as_ref().map(|_| ()).map_err(|e| format!("{e:#}")));
                (r, Written(rx))
            }
            Some(t) => {
                {
                    let mut q = t.shared.lock();
                    if q.dead {
                        return (Err(anyhow!("the writer stopped")), Written(rx));
                    }
                    q.push(path, work, tx);
                }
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

    /// Any other disk work, in order with the rest; `path` names it in a failure's log line, and
    /// once it succeeds no file under `path` counts as broken.
    pub fn run(
        &self,
        path: PathBuf,
        f: impl FnOnce() -> Result<()> + Send + 'static,
    ) -> (Result<()>, Written) {
        self.submit(path, Work::Run(Box::new(f)))
    }

    /// Where the queue stands now, for a later [`Self::flush`].
    pub fn mark(&self) -> Mark {
        Mark(self.thread.as_ref().map_or(0, |t| t.shared.lock().last()))
    }

    /// Waits, without blocking a thread, until every job handed over before the call ran.
    async fn settled(&self) -> Result<Option<Settled>> {
        let Some(t) = &self.thread else { return Ok(None) };
        let target = t.shared.lock().last();
        let mut rx = t.shared.progress.subscribe();
        let _ = rx.wait_for(|d| *d >= target).await;
        let q = t.shared.lock();
        if q.done < target {
            return Err(anyhow!("the writer stopped before the write"));
        }
        Ok(Some(Settled { failed: q.failed, error: q.error.clone(), broken: q.broken.len() }))
    }

    /// Waits until every job handed over before the call is on disk; an error when one handed over
    /// after `since` failed, or the writer stopped first.
    pub async fn flush(&self, since: Mark) -> Result<()> {
        match self.settled().await? {
            Some(s) if s.failed > since.0 => Err(anyhow!("{}", s.error)),
            _ => Ok(()),
        }
    }

    /// Waits like [`Self::flush`]; an error while any file is broken, since memory then holds what
    /// its file lost: for data that must be on disk before it leaves the device.
    pub async fn stored(&self) -> Result<()> {
        match self.settled().await? {
            Some(s) if s.broken > 0 => {
                Err(anyhow!("{} file(s) could not be written, the last: {}", s.broken, s.error))
            }
            _ => Ok(()),
        }
    }

    /// Whether a file is behind memory right now, without waiting for what is queued.
    pub fn is_broken(&self) -> bool {
        self.thread.as_ref().is_some_and(|t| !t.shared.lock().broken.is_empty())
    }

    /// Waits for the queue like [`Self::flush`], for code that is not async; never on the
    /// runtime's threads but in a rare path, since it blocks the thread for as long as the disk
    /// takes.
    pub fn flush_blocking(&self) {
        let Some(t) = &self.thread else { return };
        if std::thread::current().id() == t.id {
            return;
        }
        let mut q = t.shared.lock();
        let target = q.last();
        while q.done < target && !q.dead {
            q = t.shared.wake.wait(q).unwrap_or_else(PoisonError::into_inner);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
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
            Ok(())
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
        assert_eq!(std::fs::metadata(&state).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(!dir.join("state.json.tmp").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Review finding: a snapshot folded into an older job of its file, past a job on another file
    /// queued in between, put "enrolled" on disk before the sealed person key it rests on.
    #[test]
    fn a_newer_snapshot_never_lands_ahead_of_a_write_handed_over_before_it() {
        let dir = scratch("prefix");
        let (hook, gate) = gated();
        let w = Writer::spawn(Some(hook));
        let busy = dir.join("busy.json");
        let state = dir.join("state.json");
        let key = dir.join("person-key.json");
        let log = dir.join("a.log");
        w.save_json(busy.clone(), 0, false).0.unwrap();
        gate.wait_started();
        w.save_json(state.clone(), "loaded", false).0.unwrap();
        w.save_json(key.clone(), "sealed", false).0.unwrap();
        w.save_json(state.clone(), "enrolled", false).0.unwrap();
        // The same for a log's frames and the sync state that says they were read
        let sync = dir.join("sync.json");
        w.save_json(sync.clone(), "read A", false).0.unwrap();
        w.append(log.clone(), b"ops of B".to_vec()).unwrap();
        w.save_json(sync.clone(), "read B", false).0.unwrap();
        gate.open();
        w.flush_blocking();
        let order: Vec<PathBuf> = gate.started.try_iter().collect();
        assert_eq!(order, vec![state.clone(), key, state.clone(), sync.clone(), log, sync.clone()]);
        assert_eq!(std::fs::read_to_string(&state).unwrap(), "\"enrolled\"");
        assert_eq!(std::fs::read_to_string(&sync).unwrap(), "\"read B\"");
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
        assert_eq!(std::fs::metadata(dir.join("logs")).unwrap().permissions().mode() & 0o777, 0o700);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_flush_waits_for_what_was_handed_over_before_it_and_a_gone_directory_is_not_made_again() {
        let dir = scratch("flush");
        let (hook, gate) = gated();
        let w = Writer::spawn(Some(hook));
        let file = dir.join("sync.json");
        let mark = w.mark();
        let (_, written) = w.save_json(file.clone(), 1, false);
        gate.wait_started();
        let w2 = w.clone();
        let flushed = tokio::spawn(async move { w2.flush(mark).await });
        assert!(!flushed.is_finished());
        gate.open();
        flushed.await.unwrap().unwrap();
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

    /// Review finding: a failed append was only logged, so the RPC answered OK and its ops left the
    /// device; and the next append went on after the missing frames, a gap the loader cuts at.
    #[tokio::test]
    async fn a_failed_append_fails_the_flush_and_nothing_is_appended_after_it() {
        let dir = scratch("failed");
        let fail = Arc::new(AtomicBool::new(false));
        let f = fail.clone();
        let w = Writer::spawn(Some(WriteHook(Arc::new(move |p: &Path| {
            if f.load(Ordering::SeqCst) && p.ends_with("a.log") {
                anyhow::bail!("no space left on device");
            }
            Ok(())
        }))));
        let log = dir.join("ops").join("a.log");
        let mark = w.mark();
        w.append(log.clone(), b"1".to_vec()).unwrap();
        w.flush(mark).await.unwrap();
        w.stored().await.unwrap();

        fail.store(true, Ordering::SeqCst);
        let mark = w.mark();
        w.append(log.clone(), b"2".to_vec()).unwrap();
        let e = w.flush(mark).await.unwrap_err();
        assert!(e.to_string().contains("no space left"), "{e:#}");
        assert!(w.stored().await.is_err());

        // The disk has room again: the log is still refused, so it never holds 3 without 2
        fail.store(false, Ordering::SeqCst);
        let mark = w.mark();
        w.append(log.clone(), b"3".to_vec()).unwrap();
        assert!(w.flush(mark).await.is_err());
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "1");

        // Another file's write is no failure of its caller's, but nothing may leave while the log
        // is behind memory
        let mark = w.mark();
        w.save_json(dir.join("state.json"), 1, true).0.unwrap();
        w.flush(mark).await.unwrap();
        assert!(w.stored().await.is_err());

        // The log rewritten whole is no longer broken
        let l = log.clone();
        w.run(log.clone(), move || write_atomic(&l, b"123")).0.unwrap();
        let mark = w.mark();
        w.append(log.clone(), b"4".to_vec()).unwrap();
        w.flush(mark).await.unwrap();
        w.stored().await.unwrap();
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "1234");
        drop(w);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Review finding: the shared state owned the progress channel, so a flush waited for ever on
    /// a writer thread that had died.
    #[tokio::test]
    async fn a_dead_writer_fails_the_flush_instead_of_hanging_it() {
        let dir = scratch("dead");
        let w = Writer::spawn(Some(WriteHook(Arc::new(|p: &Path| {
            if p.ends_with("boom.json") {
                panic!("the writer thread dies (a test's own panic)");
            }
            Ok(())
        }))));
        let mark = w.mark();
        let (_, written) = w.save_json(dir.join("boom.json"), 1, false);
        let flushed = tokio::time::timeout(Duration::from_secs(30), w.flush(mark)).await;
        assert!(flushed.expect("the flush returned").is_err());
        assert!(written.done().await.is_err());
        assert!(tokio::time::timeout(Duration::from_secs(30), w.stored()).await.unwrap().is_err());
        let (r, written) = w.save_json(dir.join("after.json"), 1, false);
        assert!(r.is_err());
        assert!(written.done().await.is_err());
        drop(w);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Review finding: a temporary file a crash left kept its wider mode through the rename.
    #[test]
    fn a_stale_temporary_file_does_not_lend_its_mode_to_the_file() {
        let dir = scratch("stale-tmp");
        let file = dir.join("state.json");
        let tmp = dir.join("state.json.tmp");
        std::fs::write(&tmp, b"half a file from before a crash, and longer than the new one").unwrap();
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_atomic(&file, b"{}").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"{}");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(!tmp.exists());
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
