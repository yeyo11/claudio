import type { MeshClaimHolder, MeshClaimRefusal, MeshClaimTarget } from '@claudio/shared';
import { compareHlc, hlcIso, type Hlc } from './hlc.ts';
import type { ClaimMessage } from './transport.ts';

/*
 * Claims as one device sees them (docs/mesh-coordination.md, §5.6 of
 * docs/plans/people-projects-mesh.md). Advisory: they say who works on an item or a branch, and a
 * holder that vanished frees its claims by expiry. Expiry is judged on this device's own monotonic
 * clock, from when it received the holder's last renewal, never from the holder's wall clock: a
 * holder whose clock is off by minutes would otherwise hold for minutes too long, or not at all.
 */

/** How often the holder's core renews */
export const CLAIM_RENEW_MS = 60_000;
/** Three missed renewals and the claim lapses */
export const CLAIM_TTL_MS = 180_000;
/** What delivery may take on top of the TTL before an observer lets the claim go */
export const CLAIM_GRACE_MS = 15_000;
/**
 * What the screen suggests when the person switches on a cap on the live claims one member holds in a
 * project (`MeshWakePolicy.claimsPerPerson`): a chat holds an item and its branch, so this is 128
 * working chats. Off by default (the owner's rule: no usage limit is on unless the person turns it on);
 * switched on, a member's flood of claims on made-up targets stops there instead of growing the table
 * for as long as each one's TTL.
 */
export const SUGGESTED_CLAIMS_PER_PERSON = 256;
/** The most lapsed holders remembered, the oldest forgotten first */
export const MAX_LAPSED = 4096;

/**
 * The key a claim is exclusive under. An item is exclusive per person, so the person is part of
 * the key: two assignees of one item each hold their own claim. A branch is exclusive.
 */
export function claimKey(target: MeshClaimTarget, person: string): string {
  return target.kind === 'item' ? `${target.project}\u0000item\u0000${target.id}\u0000${person}` : `${target.project}\u0000branch\u0000${target.name}`;
}

export function sameHolder(a: MeshClaimHolder, b: MeshClaimHolder): boolean {
  return a.person === b.person && a.device === b.device && a.chat === b.chat;
}

export function sameTarget(a: MeshClaimTarget, b: MeshClaimTarget): boolean {
  if (a.project !== b.project || a.kind !== b.kind) return false;
  return a.kind === 'item' ? b.kind === 'item' && a.id === b.id : b.kind === 'branch' && a.name === b.name;
}

/** One live claim, as this device last heard of it */
export interface ClaimEntry {
  target: MeshClaimTarget;
  holder: MeshClaimHolder;
  since: Hlc;
  ttlMs: number;
  /** This device's monotonic time when the last claim or renewal arrived */
  receivedAt: number;
}

/**
 * What a claim message did to the table. `taken`: the sender holds it now (a new claim, a renewal,
 * or a renewal of a claim that had lapsed here while nobody else took it). `released`. `ignored`: a
 * release of something the sender did not hold. `refused`: someone else holds it and wins;
 * `lapsed` when the sender's own claim had expired here and someone took it meanwhile, the
 * partitioned holder's case. `replaced`: the sender won a race against a live holder, who has lost it.
 */
export type ClaimApply =
  | { kind: 'taken'; entry: ClaimEntry }
  | { kind: 'released'; entry: ClaimEntry }
  | { kind: 'ignored' }
  | { kind: 'refused'; holder: ClaimEntry; lapsed: boolean }
  | { kind: 'replaced'; entry: ClaimEntry; previous: ClaimEntry };

export class ClaimTable {
  private readonly entries = new Map<string, ClaimEntry>();
  /** The holder whose claim last expired here, by key: its renewal after a partition loses to whoever took the claim since */
  private readonly lapsed = new Map<string, MeshClaimHolder>();

  constructor(
    /** This device's monotonic clock, in ms */
    private readonly monotonic: () => number,
    private readonly graceMs: number = CLAIM_GRACE_MS,
    /** The cap the person switched on for a shared project's claims per member, or null for none (the default) */
    private readonly capOf: (project: string) => number | null = () => null,
  ) {}

  /** In how long `entry` lapses here unless it is renewed; zero or less once it has */
  expiresInMs(entry: ClaimEntry, at: number = this.monotonic()): number {
    return entry.receivedAt + entry.ttlMs + this.graceMs - at;
  }

  private live(key: string, at: number): ClaimEntry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.expiresInMs(entry, at) > 0) return entry;
    this.entries.delete(key);
    this.lapsed.delete(key);
    this.lapsed.set(key, entry.holder);
    for (const oldest of this.lapsed.keys()) {
      if (this.lapsed.size <= MAX_LAPSED) break;
      this.lapsed.delete(oldest);
    }
    return null;
  }

  /** How many live claims `person` holds here in `project`, the lapsed ones dropped on the way */
  private heldBy(person: string, project: string, at: number): number {
    let n = 0;
    for (const [key, entry] of this.entries) if (entry.holder.person === person && entry.target.project === project && this.live(key, at)) n += 1;
    return n;
  }

  /** Applies a claim message whose signature and clock the caller already checked */
  apply(message: ClaimMessage): ClaimApply {
    const at = this.monotonic();
    const key = claimKey(message.target, message.holder.person);
    const current = this.live(key, at);
    if (message.op === 'release') {
      if (!current || !sameHolder(current.holder, message.holder)) return { kind: 'ignored' };
      this.entries.delete(key);
      return { kind: 'released', entry: current };
    }
    const incoming: ClaimEntry = { target: message.target, holder: message.holder, since: message.since, ttlMs: message.ttlMs, receivedAt: at };
    if (!current) {
      const cap = this.capOf(message.target.project);
      if (cap !== null && this.heldBy(message.holder.person, message.target.project, at) >= cap) return { kind: 'ignored' };
      this.entries.set(key, incoming);
      // The lapsed holder came back before anyone took it: nothing is left to remember. Someone else
      // taking it keeps the memory, for when the lapsed holder's renewal arrives
      const lapsed = this.lapsed.get(key);
      if (lapsed && sameHolder(lapsed, message.holder)) this.lapsed.delete(key);
      return { kind: 'taken', entry: incoming };
    }
    if (sameHolder(current.holder, message.holder)) {
      // A renewal keeps the claim's first `since`: that is what a later race is decided by
      const renewed = { ...incoming, since: compareHlc(current.since, message.since) <= 0 ? current.since : message.since };
      this.entries.set(key, renewed);
      return { kind: 'taken', entry: renewed };
    }
    // A holder coming back from a partition renews a claim that lapsed here and was taken since: it
    // lost, whatever its `since`. Without that memory its earlier `since` would take the claim back
    const lapsed = this.lapsed.get(key);
    if (message.op === 'renew' && lapsed && sameHolder(lapsed, message.holder)) return { kind: 'refused', holder: current, lapsed: true };
    // Two concurrent holders: the earlier claim wins on every device, whichever message arrived first
    if (compareHlc(message.since, current.since) < 0) {
      this.entries.set(key, incoming);
      return { kind: 'replaced', entry: incoming, previous: current };
    }
    return { kind: 'refused', holder: current, lapsed: false };
  }

  /** The holder whose claim on the target last lapsed here, if it has not come back since */
  lapsedHolder(target: MeshClaimTarget, person: string): MeshClaimHolder | null {
    return this.lapsed.get(claimKey(target, person)) ?? null;
  }

  /** Who holds the target for `person` now (for a branch, the person does not matter) */
  holder(target: MeshClaimTarget, person: string): ClaimEntry | null {
    return this.live(claimKey(target, person), this.monotonic());
  }

  /** `mesh_claim`'s refusal for `claimant`, or null when the target is free for it or already its own */
  refusal(target: MeshClaimTarget, claimant: MeshClaimHolder): MeshClaimRefusal | null {
    const at = this.monotonic();
    const entry = this.live(claimKey(target, claimant.person), at);
    if (!entry || sameHolder(entry.holder, claimant)) return null;
    return { holder: { ...entry.holder }, since: hlcIso(entry.since), expiresInMs: Math.max(0, this.expiresInMs(entry, at)) };
  }

  /** Every live claim, the lapsed ones dropped on the way */
  list(): ClaimEntry[] {
    const at = this.monotonic();
    return [...this.entries.keys()].flatMap((key) => {
      const entry = this.live(key, at);
      return entry ? [entry] : [];
    });
  }

  /**
   * Keeps only the claims `keep` accepts: a person the owner removed, or made a viewer, holds nothing
   * from the next read of the membership on, rather than until their claims lapse
   */
  retain(keep: (entry: ClaimEntry) => boolean): void {
    for (const [key, entry] of this.entries) if (!keep(entry)) this.entries.delete(key);
  }

  /** Forgets a claim this device holds itself and gave up, without waiting for its own release to come back */
  drop(target: MeshClaimTarget, holder: MeshClaimHolder): void {
    const key = claimKey(target, holder.person);
    const entry = this.entries.get(key);
    if (entry && sameHolder(entry.holder, holder)) this.entries.delete(key);
  }
}
