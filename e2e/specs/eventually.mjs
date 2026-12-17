// A wait on a condition the API answers, for a spec that would otherwise sleep a fixed time and then
// read once (docs/plans/e2e-harness-waits.md). It never throws: it hands back the probe's last answer,
// truthy once the condition held or whatever it was when the time ran out, so the spec's own check
// keeps its words and says what was seen.
import { setTimeout as sleep } from 'node:timers/promises';

export async function eventually(probe, { timeout = 20_000, every = 150 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value || Date.now() > end) return value;
    await sleep(every);
  }
}
