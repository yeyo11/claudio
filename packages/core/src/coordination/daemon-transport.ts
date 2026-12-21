import { errorMessage, isRecord, type MeshClaimHolder, type MeshClaimTarget } from '@claudio/shared';
import type { MeshMethods, MeshProjectMessage, MeshProjectMembers, MeshServiceEvent } from '../mesh/index.ts';
import { CHATS_TTL_MS, parseChatsSignal, type ChatsMessage, type PeerChat } from './chat-directory.ts';
import { CLAIM_TTL_MS } from './claims.ts';
import { isHlc } from './hlc.ts';
import { COORDINATION_VERSION, type ClaimMessage, type ClaimRefusedMessage, type CoordinationMessage, type MeshSigner, type MeshTransport, type ReceivedMessage, type WakeMessage } from './transport.ts';

/*
 * `MeshTransport` over the `claudio-mesh` daemon's shared projects (docs/mesh-coordination.md, plan
 * §5.6, §7.2, §7.3):
 *
 * - **Claims** go out as `project.signal`, live over iroh to the online devices of the project's
 *   current members, never logged and never relayed: a renewal every minute per claim would cost the
 *   log about 3,000 ops a day per chat, and a lost one is what the TTL and the grace are for. Taking
 *   and releasing an item's claim is also written to the op log (`claim`, `release`), tagged with the
 *   chat: the durable record of who started work on what, which the board's projection shows. The
 *   live table, not the log, says who holds a claim now.
 * - **Messages between agents** are the log's `message` ops, tagged with the sending chat. The log is
 *   their outbox: signed by the sender's device, kept and excluded if its author was no member, and
 *   carried live or through the git refs until the recipient's device has it. Each one's id end to end
 *   is a UUID derived from its op id, the same on both sides.
 * - **Open chats** (`chats`) also go out as `project.signal`: each device says which chats it has open
 *   in the shared project, renewed every minute, so `mesh_presence` can name them to an agent.
 * - **Who sent it** is the daemon's: a signal's session was proved by the device's key in the
 *   handshake and its certificate by the person's; an op is signed by its device. Never what the
 *   payload says.
 */

/** What the transport needs of the daemon: its methods while it runs, and its events */
export interface DaemonTransportDeps {
  self: MeshSigner;
  call<M extends 'project.signal' | 'project.append'>(method: M, params: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']>;
  onEvent(listener: (event: MeshServiceEvent) => void): () => void;
  /** Whether a chat lives on this device: a message to another of the person's devices' chats is theirs */
  ownsChat(chatId: string): boolean;
  /**
   * Whether the chat works in the local project the shared project is mapped onto. A message reaches
   * only those: a member's message to a chat of another project, or of none, would get past the wake
   * policy the person set for that other project
   */
  chatInProject(chatId: string, meshProject: string): boolean;
  /** Whether `person` writes in the shared project now (owner or member), by its last read membership */
  writes(meshProject: string, person: string): boolean;
  log?(message: string): void;
}

/** The longest TTL a peer's claim is taken with: a claim lapses unless renewed, and nobody holds for a day on one message */
export const MAX_PEER_TTL_MS = 15 * 60_000;
const MAX_ID = 256;

/** A UUID (version 8, RFC 9562) from a message op's id: the stdin uuid the CLI keeps, equal on every device */
export function messageIdOf(op: string): string {
  const h = op.toLowerCase();
  const variant = ((parseInt(h[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID;

/** A peer's agent name, believed only within the daemon's own bound on a tag and with no control character */
function agentName(value: unknown): string | null {
  return id(value) && !/\p{Cc}/u.test(value) ? value : null;
}

function isTarget(value: unknown): value is MeshClaimTarget {
  if (!isRecord(value) || !id(value.project)) return false;
  if (value.kind === 'item') return id(value.id);
  if (value.kind === 'branch') return id(value.name);
  return false;
}

function isHolder(value: unknown): value is MeshClaimHolder {
  return isRecord(value) && id(value.person) && id(value.device) && id(value.chat);
}

/** A signal's payload as a claim message, or null for anything else: a wake never travels as a signal */
export function parseSignal(payload: string): ClaimMessage | ClaimRefusedMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.v !== COORDINATION_VERSION || !isTarget(value.target) || !isHlc(value.hlc)) return null;
  if (value.type === 'claim') {
    const ok =
      (value.op === 'claim' || value.op === 'renew' || value.op === 'release') &&
      isHolder(value.holder) &&
      typeof value.ttlMs === 'number' &&
      value.ttlMs > 0 &&
      value.ttlMs <= MAX_PEER_TTL_MS &&
      isHlc(value.since);
    return ok ? (value as unknown as ClaimMessage) : null;
  }
  if (value.type === 'claim-refused') {
    const ok = isHolder(value.to) && isHolder(value.holder) && isHlc(value.since) && typeof value.expiresInMs === 'number' && typeof value.lapsed === 'boolean';
    return ok ? (value as unknown as ClaimRefusedMessage) : null;
  }
  return null;
}

function parseChatsPayload(payload: string): ChatsMessage | null {
  try {
    return parseChatsSignal(JSON.parse(payload));
  } catch {
    return null;
  }
}

export class DaemonTransport implements MeshTransport {
  private readonly handlers = new Set<(received: ReceivedMessage) => void>();
  private readonly sessions = new Set<(peer: { person: string; device: string }) => void>();
  private readonly chatLists = new Set<(signer: MeshSigner, message: ChatsMessage) => void>();
  /** Message ops already handed over, so a read of the projection does not hand them again */
  private readonly seen = new Set<string>();
  /** Sends not answered yet, for a shutdown that waits for its releases */
  private readonly pending = new Set<Promise<unknown>>();
  private readonly off: () => void;

  constructor(private readonly deps: DaemonTransportDeps) {
    this.off = deps.onEvent((event) => this.event(event));
  }

  get self(): MeshSigner {
    return this.deps.self;
  }

  publish(project: string, message: ClaimMessage | ClaimRefusedMessage): void {
    this.track(this.deps.call('project.signal', { project, payload: JSON.stringify(message) }), 'a claim signal');
    if (message.type !== 'claim' || message.target.kind !== 'item' || message.op === 'renew') return;
    // The durable record: when this chat took the item, and when it let it go
    const op = message.op === 'claim' ? { type: 'claim' as const, item: message.target.id, ttlMs: Math.min(message.ttlMs, CLAIM_TTL_MS) } : { type: 'release' as const, item: message.target.id };
    this.track(this.deps.call('project.append', { project, ops: [op], chat: message.holder.chat }), `the ${message.op} of an item`);
  }

  /** Says which chats this device has open in the shared project, to its members' devices reachable now */
  publishChats(project: string, chats: readonly PeerChat[]): void {
    const message: ChatsMessage = { v: COORDINATION_VERSION, type: 'chats', project, chats: [...chats], ttlMs: CHATS_TTL_MS };
    this.track(this.deps.call('project.signal', { project, payload: JSON.stringify(message) }), 'the list of open chats');
  }

  /** Every device's list of open chats, its signer the session's person and device */
  onChats(handler: (signer: MeshSigner, message: ChatsMessage) => void): () => void {
    this.chatLists.add(handler);
    return () => void this.chatLists.delete(handler);
  }

  /**
   * Appends the message to the shared log, tagged with the sending chat. Resolves to its id end to end
   * once the log holds it: delivery is the sync's, and the recipient's inbox dedupes by the id.
   */
  async send(to: { person: string }, message: WakeMessage): Promise<string> {
    const answer = await this.deps.call('project.append', {
      project: message.project,
      ops: [{ type: 'message', to: to.person, toChat: message.to.chat, text: message.text, ...(message.from.agent ? { agent: message.from.agent } : {}) }],
      ...(message.from.chat ? { chat: message.from.chat } : {}),
    });
    const op = answer.ops[0]?.op;
    if (!op) throw new Error('the daemon wrote no message op');
    this.seen.add(op);
    return messageIdOf(op);
  }

  onMessage(handler: (received: ReceivedMessage) => void): () => void {
    this.handlers.add(handler);
    return () => void this.handlers.delete(handler);
  }

  onSession(handler: (peer: { person: string; device: string }) => void): () => void {
    this.sessions.add(handler);
    return () => void this.sessions.delete(handler);
  }

  /**
   * A read of a shared project's projection: each message op to this person's chat on this device,
   * not handed over yet, goes to the handlers as a wake message, its signer the op's device and person
   * with their names from the membership chain. An op whose author is no member never reaches the
   * projection.
   */
  messages(project: string, messages: readonly MeshProjectMessage[], members: MeshProjectMembers): void {
    for (const m of messages) {
      if (this.seen.has(m.op) || m.to !== this.self.person || !m.toChat) continue;
      if (!this.deps.ownsChat(m.toChat)) {
        this.seen.add(m.op);
        continue;
      }
      if (!this.deps.chatInProject(m.toChat, project)) {
        this.seen.add(m.op);
        this.deps.log?.(`mesh coordination: a message to chat ${m.toChat}, which does not work in shared project ${project}, was dropped`);
        continue;
      }
      const member = members.members.find((p) => p.person === m.by.person);
      const signer: MeshSigner = {
        person: m.by.person,
        personName: member?.name ?? '',
        device: m.by.device,
        deviceName: member?.devices.find((d) => d.device === m.by.device)?.name ?? '',
      };
      const message: WakeMessage = {
        v: COORDINATION_VERSION,
        type: 'wake',
        id: messageIdOf(m.op),
        project,
        to: { person: m.to, chat: m.toChat },
        // The agent's name is the sender's data, as their Claudio named it; the envelope quotes and escapes it
        from: { chat: m.by.chat ?? '', agent: agentName(m.agent) },
        text: m.text,
        hlc: { wall: m.atMs, counter: 0, node: m.by.device },
      };
      // Handed over once it is in the inbox: a throw leaves it for the next read
      if (this.hand({ message, signer })) this.seen.add(m.op);
    }
  }

  /** Waits for the sends still on their way, for at most `ms` */
  async drain(ms = 2_000): Promise<void> {
    if (!this.pending.size) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.pending]), new Promise((done) => (timer = setTimeout(done, ms)))]);
    clearTimeout(timer);
  }

  close(): void {
    this.off();
    this.handlers.clear();
    this.sessions.clear();
    this.chatLists.clear();
  }

  private track(sent: Promise<unknown>, what: string): void {
    const p = sent.catch((error: unknown) => this.deps.log?.(`mesh coordination: ${what} was not sent: ${errorMessage(error)}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  private hand(received: ReceivedMessage): boolean {
    let ok = true;
    for (const handler of this.handlers) {
      try {
        handler(received);
      } catch (error) {
        ok = false;
        this.deps.log?.(`mesh coordination: a message was not taken: ${errorMessage(error)}`);
      }
    }
    return ok;
  }

  private event(event: MeshServiceEvent): void {
    if (event.event === 'project.peer') {
      if (!event.params.up) return;
      for (const handler of this.sessions) handler({ person: event.params.person, device: event.params.device });
      return;
    }
    if (event.event !== 'project.signal') return;
    const { project, person, personName, device, deviceName, payload } = event.params;
    const chats = parseChatsPayload(payload);
    if (chats) {
      // A list speaks for the project it came through only, and only a writer's chats take messages
      if (chats.project !== project || !this.deps.writes(project, person)) return;
      for (const handler of this.chatLists) {
        try {
          handler({ person, personName, device, deviceName }, chats);
        } catch (error) {
          this.deps.log?.(`mesh coordination: a list of open chats was not taken: ${errorMessage(error)}`);
        }
      }
      return;
    }
    const message: CoordinationMessage | null = parseSignal(payload);
    // A signal speaks for the project it came through only
    if (!message || message.target.project !== project) return;
    // A viewer, or a person the owner removed, holds no claim and refuses none
    if (!this.deps.writes(project, person)) return;
    // A refusal comes from the device that holds the winning claim; any other member could otherwise
    // make a chat give up its claim
    if (message.type === 'claim-refused' && (message.holder.device !== device || message.holder.person !== person)) return;
    this.hand({ message, signer: { person, personName, device, deviceName } });
  }
}
