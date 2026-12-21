/*
 * How often one member may ring this person's bell (docs/mesh-channel.md#the-bell-meshchannel). The
 * daemon bounds nothing a member writes, and every ring is a notification on every device of the
 * person: past the limit, one summary says there is more and the screens alone show the rest.
 */

/** Rings one author may cause in one project within {@link RING_WINDOW_MS} */
export const RINGS_MAX = 10;
export const RING_WINDOW_MS = 10 * 60_000;

/** `each` rings on its own, `summary` once for all that follow in the window, `none` not at all */
export type Ring = 'each' | 'summary' | 'none';

export class RingLimit {
  /** When each key last rang, within the window, and when its summary was given */
  private readonly rang = new Map<string, { at: number[]; summaryAt: number | null }>();

  // Monotonic, so a wall clock set back neither mutes a member for hours nor frees them
  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Takes a place for one more ring of `key`: an author in a project */
  take(key: string): Ring {
    const now = this.now();
    const entry = this.rang.get(key) ?? { at: [], summaryAt: null };
    this.rang.set(key, entry);
    entry.at = entry.at.filter((t) => now - t < RING_WINDOW_MS);
    if (entry.at.length < RINGS_MAX) {
      entry.at.push(now);
      return 'each';
    }
    if (entry.summaryAt !== null && now - entry.summaryAt < RING_WINDOW_MS) return 'none';
    entry.summaryAt = now;
    return 'summary';
  }
}
