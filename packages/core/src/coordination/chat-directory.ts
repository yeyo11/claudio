import { isRecord, type MeshPresenceChat } from '@claudio/shared';
import { COORDINATION_VERSION } from './transport.ts';

/*
 * Which chats each member has open in a shared project now (docs/mesh-coordination.md, "Open
 * chats"), so `mesh_presence` can tell an agent what `mesh_send`'s `toChat` may name. Each device
 * says its own as a `chats` signal over the session the daemon already authenticated, the same live
 * path as a claim: never logged, renewed every minute, and forgotten three minutes after the last,
 * judged on this device's monotonic clock as a claim is. Who said it is the session's person and
 * device, never what the payload claims.
 */

/** How often a device says its chats again, whether or not they changed */
export const CHATS_RENEW_MS = 60_000;
/** How long a device's list counts after its last signal: three missed renewals */
export const CHATS_TTL_MS = 3 * CHATS_RENEW_MS;
/** The most chats one device lists per shared project; the newest are kept */
export const MAX_PEER_CHATS = 32;
/** The longest title kept, in characters */
export const MAX_CHAT_TITLE = 200;
/** The most devices remembered across every shared project: a bound against a flood */
const MAX_DEVICES = 4_096;
const MAX_ID = 256;

/** One chat as a device lists it: its id, its title and whether its process runs */
export interface PeerChat {
  chat: string;
  title: string;
  live: boolean;
}

/** A device's open chats in one shared project, sent by its core as a `project.signal` */
export interface ChatsMessage {
  v: typeof COORDINATION_VERSION;
  type: 'chats';
  project: string;
  chats: PeerChat[];
  /** How long the list counts unless said again; at most {@link CHATS_TTL_MS} is believed */
  ttlMs: number;
}

const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID;

/** A signal's payload as a device's list of chats, or null for anything else */
export function parseChatsSignal(value: unknown): ChatsMessage | null {
  if (!isRecord(value) || value.v !== COORDINATION_VERSION || value.type !== 'chats' || !id(value.project) || !Array.isArray(value.chats)) return null;
  if (typeof value.ttlMs !== 'number' || !(value.ttlMs > 0)) return null;
  const chats: PeerChat[] = [];
  for (const raw of value.chats.slice(0, MAX_PEER_CHATS)) {
    // A title is the sender's words: cut, with no control character, and a chat id within a tag's bound
    if (!isRecord(raw) || !id(raw.chat) || typeof raw.title !== 'string' || typeof raw.live !== 'boolean') return null;
    chats.push({ chat: raw.chat, title: raw.title.replace(/\p{Cc}/gu, ' ').slice(0, MAX_CHAT_TITLE), live: raw.live });
  }
  return { v: COORDINATION_VERSION, type: 'chats', project: value.project, chats, ttlMs: Math.min(value.ttlMs, CHATS_TTL_MS) };
}

interface DeviceChats {
  project: string;
  person: string;
  device: string;
  chats: PeerChat[];
  /** This device's monotonic time after which the list no longer counts */
  until: number;
}

/** What this device heard of the other devices' open chats, per shared project */
export class ChatDirectory {
  private readonly entries = new Map<string, DeviceChats>();

  constructor(private readonly monotonic: () => number = () => performance.now()) {}

  /** Takes a device's list, replacing what it said before; true when what the list says changed */
  apply(signer: { person: string; device: string }, message: ChatsMessage): boolean {
    const key = `${message.project}\u0000${signer.device}`;
    const before = this.entries.get(key);
    if (!before && this.entries.size >= MAX_DEVICES) this.prune();
    if (!before && this.entries.size >= MAX_DEVICES) return false;
    const live = before !== undefined && before.until > this.monotonic();
    this.entries.set(key, { project: message.project, person: signer.person, device: signer.device, chats: message.chats, until: this.monotonic() + message.ttlMs });
    return !live || before.person !== signer.person || JSON.stringify(before.chats) !== JSON.stringify(message.chats);
  }

  /** The chats a person has open in a shared project, on each device whose list still counts */
  of(project: string, person: string): MeshPresenceChat[] {
    const now = this.monotonic();
    const out: MeshPresenceChat[] = [];
    for (const entry of this.entries.values()) {
      if (entry.project !== project || entry.person !== person || entry.until <= now) continue;
      for (const c of entry.chats) out.push({ ...c, device: entry.device });
    }
    return out;
  }

  /** Forgets what a device said in every project: it went away, or the person was removed */
  forget(filter: (entry: { project: string; person: string; device: string }) => boolean): void {
    for (const [key, entry] of this.entries) if (filter(entry)) this.entries.delete(key);
  }

  private prune(): void {
    const now = this.monotonic();
    for (const [key, entry] of this.entries) if (entry.until <= now) this.entries.delete(key);
  }
}
