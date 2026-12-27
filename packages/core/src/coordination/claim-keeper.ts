import type { MeshClaimHolder, MeshClaimRefusal, MeshClaimTarget } from '@claudio/shared';
import { CLAIM_GRACE_MS, CLAIM_RENEW_MS, CLAIM_TTL_MS, ClaimTable, claimKey, sameHolder, sameTarget, type ClaimApply } from './claims.ts';
import { ClockSkewError, compareHlc, hlcIso, type HybridClock, type Hlc } from './hlc.ts';
import { COORDINATION_VERSION, type ClaimMessage, type ClaimRefusedMessage, type MeshSigner, type MeshTransport, type ReceivedMessage } from './transport.ts';

/*
 * The core's side of claims (docs/mesh-coordination.md). Claudio, never the agent, takes a claim
 * when a chat starts on an item, renews it while the chat's process lives, and releases it when the
 * process exits, so an agent can neither forget one nor hoard one. Every device also observes the
 * others' claims through the same table.
 */

/** What a claim's owner hears when it lost one, as the chat's notice data */
export interface ClaimLostNotice {
  reason: 'claim-lost';
  target: MeshClaimTarget;
  holder: MeshClaimHolder;
  since: string;
  /** `race`: an earlier claim won; `refused`: another device refused this one's renewal or claim; `restart`: taken while the core was down */
  why: 'race' | 'refused' | 'restart';
}

/** Claudio does not start a second chat of the same person on an item that person's claim holds */
export class SecondChatRefusal extends Error {
  readonly statusCode = 409;
  readonly code = 'item-claimed-by-you';
  /** What the API answers as `code` */
  readonly reason = 'item-claimed-by-you';

  constructor(readonly refusal: MeshClaimRefusal) {
    super(`your chat ${refusal.holder.chat} on device ${refusal.holder.device} already works on this item: continue there, or end it first`);
  }
}

export interface ClaimKeeperDeps {
  transport: MeshTransport;
  clock: HybridClock;
  /** Tells a chat something about its claims, as a notice in its stream */
  notice: (chatId: string, text: string, data: ClaimLostNotice) => void;
  /** This device's monotonic clock in ms; `performance.now` by default */
  monotonic?: () => number;
  renewMs?: number;
  ttlMs?: number;
  graceMs?: number;
  /** The cap on live claims per member the person switched on for a shared project, or null (the default) */
  capOf?: (project: string) => number | null;
}

interface Own {
  target: MeshClaimTarget;
  since: Hlc;
}

export interface ClaimOutcome {
  taken: MeshClaimTarget[];
  /** Held by someone else, who keeps it: advisory, the caller decides what to do */
  refused: Array<{ target: MeshClaimTarget; refusal: MeshClaimRefusal }>;
}

function describe(target: MeshClaimTarget): string {
  return target.kind === 'item' ? `item ${target.id}` : `branch ${target.name}`;
}

export class ClaimKeeper {
  readonly table: ClaimTable;
  /** This device's own claims, by chat, then by key */
  private readonly own = new Map<string, Map<string, Own>>();
  private readonly unsubscribe: Array<() => void> = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly renewMs: number;
  private readonly ttlMs: number;
  private readonly monotonic: () => number;

  constructor(private readonly deps: ClaimKeeperDeps) {
    this.renewMs = deps.renewMs ?? CLAIM_RENEW_MS;
    this.ttlMs = deps.ttlMs ?? CLAIM_TTL_MS;
    this.monotonic = deps.monotonic ?? (() => performance.now());
    this.table = new ClaimTable(this.monotonic, deps.graceMs ?? CLAIM_GRACE_MS, deps.capOf);
    this.unsubscribe.push(deps.transport.onMessage((received) => this.receive(received)));
    // A dropped connection frees nothing; the new session is when the holder says at once that it still holds
    this.unsubscribe.push(deps.transport.onSession(() => this.renewAll()));
  }

  private get self(): MeshSigner {
    return this.deps.transport.self;
  }

  private holderOf(chat: string): MeshClaimHolder {
    return { person: this.self.person, device: this.self.device, chat };
  }

  /**
   * The local rule, the only one Claudio enforces: no second chat of the same person on an item that
   * person's claim holds, on this device or another of theirs. Throws {@link SecondChatRefusal}.
   */
  assertNoSecondChat(target: Extract<MeshClaimTarget, { kind: 'item' }>, chat: string): void {
    const refusal = this.table.refusal(target, this.holderOf(chat));
    if (refusal) throw new SecondChatRefusal(refusal);
  }

  /** Who holds a target for this device's person, or null; `mesh_claim`'s advisory answer */
  refusalFor(target: MeshClaimTarget, chat: string): MeshClaimRefusal | null {
    return this.table.refusal(target, this.holderOf(chat));
  }

  /**
   * A chat starts on its targets (an item, its branch): each free one is claimed and renewed while the
   * chat's process lives. One held by someone else is left to them and returned as refused.
   */
  claim(chat: string, targets: readonly MeshClaimTarget[]): ClaimOutcome {
    const outcome: ClaimOutcome = { taken: [], refused: [] };
    const holder = this.holderOf(chat);
    for (const target of targets) {
      const refusal = this.table.refusal(target, holder);
      if (refusal) {
        outcome.refused.push({ target, refusal });
        continue;
      }
      const key = claimKey(target, holder.person);
      const mine = this.own.get(chat)?.get(key);
      const since = mine?.since ?? this.deps.clock.now();
      this.remember(chat, key, { target, since });
      this.send('claim', target, holder, since);
      outcome.taken.push(target);
    }
    this.arm();
    return outcome;
  }

  /**
   * After a core restart the chat's process was reattached, but its claims lapsed meanwhile: they are
   * claimed again, and each one someone else took in between becomes a notice in the chat.
   */
  reclaim(chat: string, targets: readonly MeshClaimTarget[]): ClaimOutcome {
    const outcome = this.claim(chat, targets);
    for (const { target, refusal } of outcome.refused) this.lost(chat, target, refusal.holder, refusal.since, 'restart');
    return outcome;
  }

  /** The chat's process exited: its claims are released at once, not left to expire */
  released(chat: string): void {
    const mine = this.own.get(chat);
    if (!mine) return;
    this.own.delete(chat);
    const holder = this.holderOf(chat);
    for (const own of mine.values()) this.send('release', own.target, holder, own.since);
    if (this.own.size === 0) this.disarm();
  }

  /** Releases one claim of the chat's (`mesh_release`); false when the chat does not hold it */
  release(chat: string, target: MeshClaimTarget): boolean {
    const mine = this.own.get(chat);
    const key = claimKey(target, this.self.person);
    const own = mine?.get(key);
    if (!mine || !own || !sameTarget(own.target, target)) return false;
    mine.delete(key);
    if (mine.size === 0) this.own.delete(chat);
    if (this.own.size === 0) this.disarm();
    this.send('release', own.target, this.holderOf(chat), own.since);
    return true;
  }

  /** The targets a chat holds now */
  held(chat: string): MeshClaimTarget[] {
    return [...(this.own.get(chat)?.values() ?? [])].map((o) => o.target);
  }

  /** Sends a renewal of every claim this device holds; the timer calls it, and so does every new session */
  renewAll(): void {
    for (const [chat, mine] of this.own) {
      const holder = this.holderOf(chat);
      for (const own of mine.values()) this.send('renew', own.target, holder, own.since);
    }
  }

  /** A graceful shutdown: every claim is released first, then nothing more is sent */
  close(): void {
    for (const chat of [...this.own.keys()]) this.released(chat);
    this.disarm();
    for (const off of this.unsubscribe.splice(0)) off();
  }

  private remember(chat: string, key: string, own: Own): void {
    let mine = this.own.get(chat);
    if (!mine) {
      mine = new Map();
      this.own.set(chat, mine);
    }
    mine.set(key, own);
  }

  private forget(chat: string, target: MeshClaimTarget): boolean {
    const mine = this.own.get(chat);
    const key = claimKey(target, this.self.person);
    if (!mine?.delete(key)) return false;
    if (mine.size === 0) this.own.delete(chat);
    if (this.own.size === 0) this.disarm();
    return true;
  }

  private arm(): void {
    if (this.timer || this.own.size === 0) return;
    this.timer = setInterval(() => this.renewAll(), this.renewMs);
    this.timer.unref();
  }

  private disarm(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private send(op: ClaimMessage['op'], target: MeshClaimTarget, holder: MeshClaimHolder, since: Hlc): void {
    const message: ClaimMessage = { v: COORDINATION_VERSION, type: 'claim', op, target, holder, ttlMs: this.ttlMs, since, hlc: this.deps.clock.now() };
    // This device observes its own claims through the same table as everyone else's
    this.table.apply(message);
    this.deps.transport.publish(target.project, message);
  }

  private lost(chat: string, target: MeshClaimTarget, holder: MeshClaimHolder, since: string, why: ClaimLostNotice['why']): void {
    this.table.drop(target, this.holderOf(chat));
    const who = holder.person === this.self.person ? `your chat ${holder.chat} on device ${holder.device}` : `${holder.person} (chat ${holder.chat} on device ${holder.device})`;
    this.deps.notice(chat, `This chat no longer holds the claim on ${describe(target)}: ${who} holds it since ${since}. Claims are advisory; agree with them before you go on.`, { reason: 'claim-lost', target, holder, since, why });
  }

  private receive({ message, signer }: ReceivedMessage): void {
    if (message.type === 'wake') return;
    if (message.v !== COORDINATION_VERSION) return;
    try {
      this.deps.clock.receive(message.hlc);
    } catch (err) {
      // A clock more than a minute ahead would win every race and drag every later stamp with it
      if (err instanceof ClockSkewError) return;
      throw err;
    }
    if (message.type === 'claim-refused') {
      this.refused(message);
      return;
    }
    // Only the holder's own device speaks for its claims: a signer naming another device is forging
    if (message.holder.person !== signer.person || message.holder.device !== signer.device) return;
    // This device's own messages come back through some transports: they are applied already
    if (signer.device === this.self.device) return;
    this.applied(message, this.table.apply(message));
  }

  private applied(message: ClaimMessage, result: ClaimApply): void {
    if (result.kind === 'replaced') {
      const previous = result.previous.holder;
      // An earlier claim of someone else's won over one of this device's: its chat is told
      if (previous.device === this.self.device && this.forget(previous.chat, result.previous.target)) {
        this.lost(previous.chat, result.previous.target, result.entry.holder, hlcIso(result.entry.since), 'race');
      }
      return;
    }
    if (result.kind !== 'refused') return;
    // The device that holds the winning claim answers, so the claimant hears it once, not once per device
    const winner = result.holder;
    if (winner.holder.device !== this.self.device) return;
    const refused: ClaimRefusedMessage = {
      v: COORDINATION_VERSION,
      type: 'claim-refused',
      target: message.target,
      to: message.holder,
      holder: winner.holder,
      since: winner.since,
      expiresInMs: Math.max(0, this.table.expiresInMs(winner)),
      lapsed: result.lapsed,
      hlc: this.deps.clock.now(),
    };
    this.deps.transport.publish(message.target.project, refused);
  }

  private refused(message: ClaimRefusedMessage): void {
    const to = message.to;
    if (to.device !== this.self.device || to.person !== this.self.person) return;
    const own = this.own.get(to.chat)?.get(claimKey(message.target, to.person));
    if (!own || !sameTarget(own.target, message.target)) return;
    if (sameHolder(message.holder, to)) return;
    // Lost after a partition, or to an earlier claim. A refusal from a later claim is one this device
    // refuses in turn (a claim message lost on the way): its own answer makes the other one give up
    if (!message.lapsed && compareHlc(message.since, own.since) >= 0) return;
    // The refusing holder is one whose claim lapsed here: it was cut off, and this claim, taken after,
    // stands. Its own refusal, sent before it heard so, is stale; this device's answer makes it give up
    const lapsed = this.table.lapsedHolder(message.target, to.person);
    if (!message.lapsed && lapsed && sameHolder(lapsed, message.holder)) return;
    this.forget(to.chat, message.target);
    this.lost(to.chat, message.target, message.holder, hlcIso(message.since), 'refused');
  }
}
