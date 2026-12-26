/*
 * The loop notice (docs/my-devices-channel.md#a-wake-loop): two chats of the person's own devices that
 * wake each other back and forth, again and again, are told to the person once, with "Stop waking".
 * It never cuts anything: no wake is refused, delayed or paused because of it. The owner's rule is that
 * no usage limit is on by default; this only says what is happening.
 */

/**
 * How many wakes in a row, alternating between the same two chats, make a loop. A legitimate exchange
 * between two agents is a question and its answer (two), sometimes a follow-up and its answer (four);
 * eight is each agent answering the other four times with the person nowhere in it, which is what two
 * agents acknowledging each other's acknowledgements look like.
 */
export const LOOP_WAKES = 8;

/**
 * The window those wakes fall in, and how long the pair stays quiet before a loop counts as over (and a
 * new one may be told). Each wake waits for its chat to be idle, so an exchange that took real work
 * spreads past ten minutes; a loop of short turns fits in it many times over.
 */
export const LOOP_WINDOW_MS = 10 * 60_000;

/** The two chats of a loop, in a stable order */
export interface WakeLoop {
  chats: [string, string];
}

interface Pair {
  /** The wakes of the trailing alternating run, oldest first: who woke the other, and when */
  run: Array<{ from: string; at: number }>;
  /** The loop was told and has not been quiet for a window since */
  told: boolean;
  last: number;
}

/** The most pairs remembered; past it, those quiet for a window are forgotten */
const MAX_PAIRS = 1024;

export class WakeLoopDetector {
  private readonly pairs = new Map<string, Pair>();
  private readonly wakes: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(opts: { wakes?: number; windowMs?: number; now?: () => number } = {}) {
    this.wakes = opts.wakes ?? LOOP_WAKES;
    this.windowMs = opts.windowMs ?? LOOP_WINDOW_MS;
    // Monotonic, so a wall clock set back neither makes nor hides a loop
    this.now = opts.now ?? (() => performance.now());
  }

  /** `from` woke `to`: the loop, the first time its run reaches the threshold; null otherwise and while it lasts */
  record(from: string, to: string): WakeLoop | null {
    if (!from || !to || from === to) return null;
    const now = this.now();
    const chats: [string, string] = from < to ? [from, to] : [to, from];
    const key = `${chats[0]}\n${chats[1]}`;
    let pair = this.pairs.get(key);
    if (pair && now - pair.last >= this.windowMs) {
      // Quiet for a window: whatever loop there was is over
      pair.run = [];
      pair.told = false;
    }
    if (!pair) {
      pair = { run: [], told: false, last: now };
      this.pairs.set(key, pair);
      this.forget(now);
    }
    pair.last = now;
    const last = pair.run.at(-1);
    // The same chat waking the other twice in a row is not back and forth: the run starts again from it
    if (last && last.from === from) pair.run = [];
    pair.run.push({ from, at: now });
    pair.run = pair.run.filter((wake) => now - wake.at < this.windowMs);
    if (pair.told || pair.run.length < this.wakes) return null;
    pair.told = true;
    return { chats };
  }

  private forget(now: number): void {
    if (this.pairs.size <= MAX_PAIRS) return;
    for (const [key, pair] of this.pairs) if (now - pair.last >= this.windowMs) this.pairs.delete(key);
  }
}
