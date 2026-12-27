// First, before anything can use libuv's thread pool
import './threadpool.ts';
import { rmSync, writeFileSync } from 'node:fs';
import { DataDirLockedError, dataDirFrom, resolveUserPath } from '@claudio/core';
import { DATA_DIR_LOCKED_EXIT_CODE, leaveExitReason, type ExitReason } from '@claudio/core/launcher/protocol';
import { refusedStart, startServer } from './server.ts';

/**
 * The container's launcher reports a server that ended itself with 1, and has nothing but the code
 * unless the server says why first (CLAUDIO-1: one such report, and nothing to tell its cause by)
 */
const leaving = (reason: ExitReason): void => {
  if (process.env.CLAUDIO_LAUNCHER !== '1') return;
  try {
    leaveExitReason(dataDirFrom(), reason);
  } catch {
    // The error on its way out is the one that matters
  }
};

// The terminal's PATH, also when this was started from a service or a desktop session
process.env.PATH = await resolveUserPath().catch((err: unknown) => {
  leaving('pre-start');
  throw err;
});

const port = Number(process.env.PORT ?? 8797);
// Loopback by default: the API runs commands on this machine and starts with no credential, so
// publishing it on every interface has to be something someone asked for. HOST is how they ask;
// the image sets HOST=0.0.0.0 because compose publishes the container on 127.0.0.1.
const host = process.env.HOST ?? '127.0.0.1';
// The address in front of this process is fixed: the Vite proxy of `pnpm dev`, a container's
// published port. Moving to a free port would leave it pointing at whatever holds this one, which
// once was an older Claudio from another worktree, silently answering a newer UI.
const server = await startServer({ port, host, portFallback: false }).catch((err: NodeJS.ErrnoException) => {
  if (err instanceof DataDirLockedError) {
    console.error(err.message);
    process.exit(DATA_DIR_LOCKED_EXIT_CODE);
  }
  if (err.code !== 'EADDRINUSE') {
    leaving(!refusedStart(err) ? 'start-failed' : /^E[A-Z0-9]{2,30}$/.test(String(err.code)) ? `refused:${String(err.code)}` : 'refused:deliberate');
    throw err;
  }
  leaving('port-taken');
  console.error(
    `port ${String(port)} on ${host} is taken. Stop what holds it (ss -ltnp 'sport = :${String(port)}'), ` +
      'or run with PORT=<free port> and, for the web dev server, VITE_API_TARGET=http://127.0.0.1:<that port>.',
  );
  process.exit(1);
});

// The container healthcheck cannot restart an unhealthy container by itself: it finds this
// process through the file, because PID 1 is an init or a package manager, not the server
const pidFile = process.env.CLAUDIO_PID_FILE;
if (pidFile) {
  writeFileSync(pidFile, String(process.pid));
  process.on('exit', () => rmSync(pidFile, { force: true }));
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
