/*
 * Claims, wake and the inbox between agents of different devices and people
 * (docs/mesh-coordination.md). Everything here runs without a transport; the `claudio-mesh` daemon
 * implements `MeshTransport` later.
 */
export { CLAIM_GRACE_MS, CLAIM_RENEW_MS, CLAIM_TTL_MS, ClaimTable, claimKey, type ClaimApply, type ClaimEntry } from './claims.ts';
export { ClaimKeeper, SecondChatRefusal, type ClaimKeeperDeps, type ClaimLostNotice, type ClaimOutcome } from './claim-keeper.ts';
export { chatWakeHost } from './chat-host.ts';
export { MESH_MESSAGE_PREFIX, meshEnvelope } from './envelope.ts';
export { ClockSkewError, compareHlc, HybridClock, hlcIso, MAX_SKEW_MS, type Hlc } from './hlc.ts';
export { MeshInbox, MeshOutbox } from './inbox.ts';
export { COORDINATION_VERSION, type ClaimMessage, type ClaimRefusedMessage, type CoordinationMessage, type MeshSigner, type MeshTransport, type ReceivedMessage, type WakeMessage } from './transport.ts';
export { WakeService, type WakeChatView, type WakeDeps, type WakeHost, type WakeOutcome } from './wake.ts';
export { decideWake, DEFAULT_WAKE_POLICY, type WakeChatState, type WakeDecision, type WakeInput, type WakeQueueReason, type WakeRejectReason } from './wake-policy.ts';
