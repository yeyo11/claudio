import type { MeshClaimHolder, MeshClaimTarget } from '@claudio/shared';
import type { Hlc } from './hlc.ts';

/*
 * What claims and wake messages need of the mesh, and nothing more (docs/mesh-coordination.md).
 * `DaemonTransport` (daemon-transport.ts) implements it over the `claudio-mesh` daemon; the tests also
 * drive it with an in-memory fake. Claim messages are ephemeral and travel live only (a chat renewing
 * two claims sends about 3,000 a day); taking and releasing an item's claim, and every wake message,
 * are also ops of the project's signed log there.
 */

/** Who signed a message, as the transport verified it: the device's key and the person's certificate for it */
export interface MeshSigner {
  person: string;
  personName: string;
  device: string;
  deviceName: string;
}

/**
 * The `project` of a message that came through the My devices space rather than a shared project, followed
 * by the repository's scope (docs/my-devices-channel.md). A shared project's messages carry the id the
 * daemon read them under, which a sender cannot choose
 */
export const MY_SPACE_PROJECT = 'my-devices:';

export const COORDINATION_VERSION = 1;

/**
 * A claim's life, sent by the holder's core and never by the agent. `claim` takes it, `renew` keeps
 * it (every 60 s), `release` frees it (the chat's process exited).
 */
export interface ClaimMessage {
  v: typeof COORDINATION_VERSION;
  type: 'claim';
  op: 'claim' | 'renew' | 'release';
  target: MeshClaimTarget;
  holder: MeshClaimHolder;
  ttlMs: number;
  /** When the claim was first taken: the earlier one wins a race */
  since: Hlc;
  /** When this message was sent */
  hlc: Hlc;
}

/**
 * An observer's answer to a claim or renewal of a target it sees held by someone else who wins: the
 * sender has lost it (it was partitioned and the claim lapsed, or it lost a race), and tells its chat.
 */
export interface ClaimRefusedMessage {
  v: typeof COORDINATION_VERSION;
  type: 'claim-refused';
  target: MeshClaimTarget;
  /** The claimant refused */
  to: MeshClaimHolder;
  holder: MeshClaimHolder;
  since: Hlc;
  expiresInMs: number;
  /** The claimant's claim had expired on the refusing device and was taken meanwhile: it lost, whatever its `since` */
  lapsed: boolean;
  hlc: Hlc;
}

/**
 * A message from one agent to another person's agent, or to one on another of the person's devices.
 * `id` is the message's identity end to end: the outbox resends under it, the recipient dedupes by
 * it, and it becomes the stdin uuid and `sendMessage`'s `messageId`.
 */
export interface WakeMessage {
  v: typeof COORDINATION_VERSION;
  type: 'wake';
  id: string;
  project: string;
  to: { person: string; chat: string };
  /**
   * The sending chat and its agent or role; the person and device are the signer's. `run`: who drives the
   * sending chat (`WakeInput.sender.run`), when the channel carries it (the private space's payload)
   */
  from: { chat: string; agent: string | null; run?: 'person' | 'claudio' };
  text: string;
  hlc: Hlc;
}

export type CoordinationMessage = ClaimMessage | ClaimRefusedMessage | WakeMessage;

export interface ReceivedMessage {
  message: CoordinationMessage;
  signer: MeshSigner;
}

export interface MeshTransport {
  /** This device and its person */
  readonly self: MeshSigner;
  /**
   * Sends a claim message to every device of the project's members that is reachable now. Fire and
   * forget: a lost renewal is what the TTL and the grace are for.
   */
  publish(project: string, message: ClaimMessage | ClaimRefusedMessage): void;
  /**
   * Sends a wake message to the devices of one person. Resolves once it cannot be lost any more: the
   * recipient's core has it in its inbox, or the project's signed log holds it (the daemon's
   * transport, whose sync carries it); rejects when neither happened now, and the outbox keeps it and
   * sends it again on the next session. A transport that names the message itself (the daemon's,
   * after its op) resolves to that id, which is the message's id end to end from then on.
   */
  send(to: { person: string }, message: WakeMessage): Promise<string | void>;
  /**
   * Every message received, its signature already verified: a forged one never reaches the handler.
   * The transport acks a wake message when the handler returns without throwing.
   */
  onMessage(handler: (received: ReceivedMessage) => void): () => void;
  /**
   * A session with another device opened: the first contact or a reconnection. A closed connection
   * frees no claim; a new session is when the holder renews at once and the outbox sends again.
   */
  onSession(handler: (peer: { person: string; device: string }) => void): () => void;
}
