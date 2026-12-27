/*
 * Claims, wake and the inbox between agents of different devices and people
 * (docs/mesh-coordination.md). `DaemonTransport` is `MeshTransport` over the `claudio-mesh` daemon;
 * `MeshCoordination` (../mesh-coordination.ts) wires it into the core.
 */
export { CLAIM_GRACE_MS, CLAIM_RENEW_MS, CLAIM_TTL_MS, ClaimTable, claimKey, type ClaimApply, type ClaimEntry } from './claims.ts';
export { ClaimKeeper, SecondChatRefusal, type ClaimKeeperDeps, type ClaimLostNotice, type ClaimOutcome } from './claim-keeper.ts';
export { chatWakeHost } from './chat-host.ts';
export { ChatDirectory, CHATS_RENEW_MS, CHATS_TTL_MS, MAX_CHAT_TITLE, MAX_PEER_CHATS, parseChatsSignal, type ChatsMessage, type PeerChat } from './chat-directory.ts';
export { DaemonTransport, MAX_PEER_TTL_MS, messageIdOf, parseSignal, type DaemonTransportDeps } from './daemon-transport.ts';
export { MESH_MESSAGE_PREFIX, meshEnvelope } from './envelope.ts';
export { ClockSkewError, compareHlc, HybridClock, hlcIso, isoTime, MAX_SKEW_MS, type Hlc } from './hlc.ts';
export { MeshInbox, MeshOutbox } from './inbox.ts';
export { COORDINATION_VERSION, type ClaimMessage, type ClaimRefusedMessage, type CoordinationMessage, type MeshSigner, type MeshTransport, type ReceivedMessage, type WakeMessage } from './transport.ts';
export { WakeService, type WakeChatView, type WakeDeps, type WakeHost, type WakeOutcome } from './wake.ts';
export { decideWake, DEFAULT_OWN_DEVICES_WAKE_POLICY, DEFAULT_WAKE_POLICY, type WakeChatState, type WakeDecision, type WakeInput, type WakeQueueReason, type WakeRejectReason } from './wake-policy.ts';
export {
  byOther,
  CHANNEL_MARK,
  CHANNEL_TEXT_MAX,
  channelEnvelope,
  channelEvents,
  ChannelView,
  compareNodes,
  envelopeFits,
  eventByPerson,
  foldChannel,
  isAfter,
  isChannelEmoji,
  isReservedText,
  MAX_EMOJI_BYTES,
  MAX_ENVELOPE_BYTES,
  namesOf,
  newestPosition,
  parseChannelText,
  readUpTo,
  repliesToMine,
  RESERVED_PREFIX,
  THREAD_REPLIES_MAX,
  unreadCount,
  type ChannelEnvelope,
  type ChannelFold,
  type ChannelNode,
  type ChannelPosition,
  type ChannelReactionMark,
  type ChannelSystemEvent,
  type ChannelText,
  type ChannelThread,
  type ChannelTrackerStart,
  type ChannelViewContext,
} from './channel.ts';
export { ChannelReads } from './channel-reads.ts';
export { RING_WINDOW_MS, RingLimit, SUGGESTED_RINGS, type Ring } from './ring-limit.ts';
