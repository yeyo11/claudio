#!/usr/bin/env node
// The one command hook the spike injects for every event through `--settings`.
// It forwards the event (stdin JSON) to the driver's Unix socket with a timestamp, waits for the
// driver's answer line and prints the answer's `output` as the hook's JSON output. The driver is
// the only place that decides; this script never reads the terminal.
import { connect } from 'node:net';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const raw = Buffer.concat(chunks).toString('utf8');
const sock = process.env.SPIKE_SOCK;
if (!sock) process.exit(0);

let event;
try {
  event = JSON.parse(raw);
} catch {
  event = { unparsed: raw };
}

const reply = await new Promise((resolve) => {
  const c = connect(sock);
  let buf = '';
  const done = (value) => {
    c.destroy();
    resolve(value);
  };
  c.on('connect', () => c.write(JSON.stringify({ t: Date.now(), pid: process.ppid, event }) + '\n'));
  c.on('data', (d) => {
    buf += d.toString('utf8');
    const nl = buf.indexOf('\n');
    if (nl >= 0) {
      try {
        done(JSON.parse(buf.slice(0, nl)));
      } catch {
        done(null);
      }
    }
  });
  c.on('error', () => done(null));
  setTimeout(() => done(null), 120_000).unref();
});

if (reply && reply.output) process.stdout.write(JSON.stringify(reply.output));
process.exit(0);
