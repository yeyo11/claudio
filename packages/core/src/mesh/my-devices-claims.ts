import { CLAIM_GRACE_MS } from '../coordination/claims.ts';
import { compareHlc, type Hlc } from '../coordination/hlc.ts';

/*
 * Topic claims between the person's own agents (docs/my-devices-channel.md §5): a free key the agents agree
 * on (`contract:types.ts`), exclusive per repository and topic. Advisory, renewed by Claudio while the
 * chat's process lives, and judged as the claims of a shared project are: expiry on this device's own
 * monotonic clock from the last renewal, and a race won by the earlier hybrid clock on every device,
 * whichever message arrived first. No cap by default: `limits.topicClaims` is the person's switch.
 */

export interface TopicHolder {
  device: string;
  chat: string;
}

export interface TopicEntry {
  scope: string;
  topic: string;
  holder: TopicHolder;
  since: Hlc;
  ttlMs: number;
  /** This device's monotonic time when the claim or its last renewal arrived */
  receivedAt: number;
}

/** What a claim did. `taken`: its holder holds it now; `refused`: an earlier claim holds it; `replaced`: it won a race against `previous` */
export type TopicApply = { kind: 'taken'; entry: TopicEntry } | { kind: 'refused'; holder: TopicEntry } | { kind: 'replaced'; entry: TopicEntry; previous: TopicEntry };

const key = (scope: string, topic: string): string => `${scope}\u0000${topic}`;
const same = (a: TopicHolder, b: TopicHolder): boolean => a.device === b.device && a.chat === b.chat;

export class TopicClaims {
  private readonly entries = new Map<string, TopicEntry>();

  constructor(
    private readonly monotonic: () => number,
    private readonly graceMs: number = CLAIM_GRACE_MS,
  ) {}

  expiresInMs(entry: TopicEntry, at: number = this.monotonic()): number {
    return entry.receivedAt + entry.ttlMs + this.graceMs - at;
  }

  private live(k: string, at: number): TopicEntry | null {
    const entry = this.entries.get(k);
    if (!entry) return null;
    if (this.expiresInMs(entry, at) > 0) return entry;
    this.entries.delete(k);
    return null;
  }

  /** Who holds the topic now, or null */
  holder(scope: string, topic: string): TopicEntry | null {
    return this.live(key(scope, topic), this.monotonic());
  }

  /** A claim or a renewal, the holder's own or heard from another device */
  apply(claim: { scope: string; topic: string; holder: TopicHolder; since: Hlc; ttlMs: number }): TopicApply {
    const at = this.monotonic();
    const k = key(claim.scope, claim.topic);
    const current = this.live(k, at);
    const incoming: TopicEntry = { ...claim, holder: { ...claim.holder }, receivedAt: at };
    if (!current) {
      this.entries.set(k, incoming);
      return { kind: 'taken', entry: incoming };
    }
    if (same(current.holder, claim.holder)) {
      // A renewal keeps the claim's first `since`: that is what a later race is decided by
      const renewed = { ...incoming, since: compareHlc(current.since, claim.since) <= 0 ? current.since : claim.since };
      this.entries.set(k, renewed);
      return { kind: 'taken', entry: renewed };
    }
    if (compareHlc(claim.since, current.since) < 0) {
      this.entries.set(k, incoming);
      return { kind: 'replaced', entry: incoming, previous: current };
    }
    return { kind: 'refused', holder: current };
  }

  /** The holder let it go; a release of something it does not hold changes nothing */
  release(scope: string, topic: string, holder: TopicHolder): boolean {
    const k = key(scope, topic);
    const current = this.entries.get(k);
    if (!current || !same(current.holder, holder)) return false;
    this.entries.delete(k);
    return true;
  }

  /** Every live claim of a scope, or of every scope */
  list(scope?: string): TopicEntry[] {
    const at = this.monotonic();
    return [...this.entries.keys()].flatMap((k) => {
      const entry = this.live(k, at);
      return entry && (scope === undefined || entry.scope === scope) ? [entry] : [];
    });
  }

  /** How many live claims this device knows of: what `limits.topicClaims` counts */
  count(): number {
    return this.list().length;
  }

  /** A device gone revoked holds nothing from now on */
  dropDevice(device: string): void {
    for (const [k, entry] of this.entries) if (entry.holder.device === device) this.entries.delete(k);
  }
}
