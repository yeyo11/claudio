/*
 * How often one member may ring this person's bell (docs/mesh-channel.md#the-bell-meshchannel), when
 * the person switched a limit on for the project (`MeshWakePolicy.bellRings`). Off by default, the
 * owner's rule: every reply in the person's thread and every mention rings. Switched on, past the limit
 * one summary says there is more and the screens alone show the rest.
 */

/** What the screen suggests when the person switches the limit on: rings per author within {@link RING_WINDOW_MS} */
export const SUGGESTED_RINGS = 10;
export const RING_WINDOW_MS = 10 * 60_000;

/** `each` rings on its own, `summary` once for all that follow in the window, `none` not at all */
export type Ring = 'each' | 'summary' | 'none';

export class RingLimit {
  /** When each key last rang, within the window, and when its summary was given */
  private readonly rang = new Map<string, { at: number[]; summaryAt: number | null }>();

  // Monotonic, so a wall clock set back neither mutes a member for hours nor frees them
  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Takes a place for one more ring of `key` (an author in a project) under `max`, or none when it is null */
  take(key: string, max: number | null): Ring {
    if (max === null) return 'each';
    const now = this.now();
    const entry = this.rang.get(key) ?? { at: [], summaryAt: null };
    this.rang.set(key, entry);
    entry.at = entry.at.filter((t) => now - t < RING_WINDOW_MS);
    if (entry.at.length < max) {
      entry.at.push(now);
      return 'each';
    }
    if (entry.summaryAt !== null && now - entry.summaryAt < RING_WINDOW_MS) return 'none';
    entry.summaryAt = now;
    return 'summary';
  }
}
