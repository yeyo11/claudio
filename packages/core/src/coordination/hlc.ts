/**
 * A hybrid logical clock (docs/mesh-coordination.md). It does two jobs for the claims and messages
 * that cross devices: it orders a race the same way on every device whatever order the messages
 * arrive in (earlier wins, then the node breaks a tie), and it bounds skew, since a stamp too far
 * ahead of this device's wall clock is refused rather than allowed to drag every later stamp with it.
 *
 * It never judges expiry: that is the observer's own monotonic clock, from when it received the last
 * renewal (`claims.ts`).
 */

export interface Hlc {
  /** Milliseconds since the epoch, the largest wall time seen */
  wall: number;
  /** Events within the same `wall` */
  counter: number;
  /** The device that stamped it, to break a tie */
  node: string;
}

/** A stamp further ahead of this device's wall clock than this is refused */
export const MAX_SKEW_MS = 60_000;

export class ClockSkewError extends Error {
  constructor(readonly aheadMs: number) {
    super(`a clock ${String(aheadMs)} ms ahead of this device's is refused (the limit is ${String(MAX_SKEW_MS)} ms)`);
  }
}

/** Negative when `a` happened before `b`; total, so two devices sort the same stamps the same way */
export function compareHlc(a: Hlc, b: Hlc): number {
  if (a.wall !== b.wall) return a.wall - b.wall;
  if (a.counter !== b.counter) return a.counter - b.counter;
  return a.node < b.node ? -1 : a.node > b.node ? 1 : 0;
}

/** The furthest a `Date` reaches from the epoch, either way (ECMA-262) */
const MAX_DATE_MS = 8.64e15;

/** Whether a peer's milliseconds are a time a `Date` can hold: anything else makes `toISOString` throw */
export function isTime(ms: unknown): ms is number {
  return typeof ms === 'number' && Math.abs(ms) <= MAX_DATE_MS;
}

/** Milliseconds as ISO, for any number: what is no time reads as the epoch rather than fail what holds it */
export function isoTime(ms: number): string {
  return new Date(isTime(ms) ? ms : 0).toISOString();
}

/** The wall time of a stamp as ISO, the form a person or the API reads */
export function hlcIso(stamp: Hlc): string {
  return isoTime(stamp.wall);
}

export function isHlc(value: unknown): value is Hlc {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return isTime(v.wall) && typeof v.counter === 'number' && Number.isInteger(v.counter) && typeof v.node === 'string';
}

export class HybridClock {
  private last: Hlc;

  constructor(
    readonly node: string,
    private readonly wallNow: () => number = Date.now,
  ) {
    this.last = { wall: 0, counter: 0, node };
  }

  /** A stamp for an event of this device's, later than every stamp it made or received */
  now(): Hlc {
    const wall = this.wallNow();
    this.last = wall > this.last.wall ? { wall, counter: 0, node: this.node } : { wall: this.last.wall, counter: this.last.counter + 1, node: this.node };
    return { ...this.last };
  }

  /**
   * Takes a stamp received from another device into the clock. Throws {@link ClockSkewError} when it
   * is more than {@link MAX_SKEW_MS} ahead of this device's wall clock, and then leaves the clock as it was.
   */
  receive(remote: Hlc): Hlc {
    const wall = this.wallNow();
    if (remote.wall - wall > MAX_SKEW_MS) throw new ClockSkewError(remote.wall - wall);
    const top = Math.max(wall, this.last.wall, remote.wall);
    let counter = 0;
    if (top === this.last.wall && top === remote.wall) counter = Math.max(this.last.counter, remote.counter) + 1;
    else if (top === this.last.wall) counter = this.last.counter + 1;
    else if (top === remote.wall) counter = remote.counter + 1;
    this.last = { wall: top, counter, node: this.node };
    return { ...this.last };
  }
}
