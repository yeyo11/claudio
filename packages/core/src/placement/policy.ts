import {
  MAX_PLACEMENT_CANDIDATE_REASON,
  MAX_PLACEMENT_CANDIDATES,
  type OrchestrationPlacementCandidate,
  type OrchestrationPlacementCandidateCode,
  type PlacementCapacity,
} from '@claudio/shared';

/*
 * Where a task of a graph runs (plan §7.5, "Resources"; docs/mesh-placement.md). A pure function
 * of what the person's devices said about themselves: their presence and API range, their capacity,
 * whether each holds a clone of the project and takes tasks at all. This device is always a
 * candidate and the fallback: moving a task costs a push, a fetch and a worktree on the other side,
 * so another device has to have clearly more room to be worth it.
 */

/** How this device's web and core fit a device's API range (`apiFit`) */
export type PlacementFit = 'ok' | 'device-too-old' | 'this-too-old' | 'unknown';

export interface PlacementCandidate {
  device: string;
  name: string;
  self: boolean;
  online: boolean;
  fit: PlacementFit;
  /** Its core serves forwarded requests: the gateway can reach it */
  serves: boolean;
  /** Its latest reading; null when it has not said */
  capacity: PlacementCapacity | null;
  /** It holds a clone of the project's repository; null when it was not asked or did not answer */
  clone: boolean | null;
  /** Its own placement setting is on; null when it was not asked or did not answer */
  accepts: boolean | null;
  /** It was asked about the project (`GET /placement/probe`), whatever it answered */
  asked?: boolean;
}

export type PlacementRefusalCode =
  | 'placement-off'
  | 'unknown-device'
  | 'ambiguous-device'
  | 'device-offline'
  | 'version-mismatch'
  | 'not-serving'
  | 'not-accepting'
  | 'no-clone'
  | 'unreachable'
  | 'no-remote'
  | 'mesh-unavailable'
  | 'merge-pending'
  | 'failed';

export type PlacementDecision =
  | { kind: 'here'; reason: string }
  | { kind: 'device'; device: string; name: string; pinned: boolean; reason: string; candidates?: OrchestrationPlacementCandidate[] }
  | { kind: 'refused'; code: PlacementRefusalCode; reason: string };

/** Below this a device is not offered a task, whatever its slots say: a worker and its tools need room */
export const MIN_FREE_MEMORY_BYTES = 512 * 1024 * 1024;
/** What this device's score gets for being here: no push, no fetch, no worktree elsewhere */
export const SELF_PREFERENCE = 0.15;
/** How many other devices are asked about the project before choosing: each is a request through the gateway */
export const MAX_PROBES = 3;

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Free run slots of a reading, never negative */
export function freeSlots(capacity: PlacementCapacity): number {
  return Math.max(0, Math.floor(capacity.runSlots) - Math.floor(capacity.runsActive));
}

/**
 * How much room a device has, from 0 to 1: half its free run slots (the share of its own limit),
 * three tenths its CPU headroom (one-minute load per CPU) and a fifth its available memory. Slots
 * weigh most because they are what the device's own admission enforces.
 */
export function headroom(capacity: PlacementCapacity): number {
  const slots = capacity.runSlots > 0 ? freeSlots(capacity) / capacity.runSlots : 0;
  const cpu = 1 - capacity.load1 / Math.max(1, capacity.cpus);
  const memory = capacity.memTotalBytes > 0 ? capacity.memAvailableBytes / capacity.memTotalBytes : 0;
  return 0.5 * clamp01(slots) + 0.3 * clamp01(cpu) + 0.2 * clamp01(memory);
}

/** This device's score: its headroom and the preference for staying; unknown room is a full preference */
function selfScore(candidates: readonly PlacementCandidate[]): number {
  const self = candidates.find((c) => c.self);
  return (self?.capacity ? headroom(self.capacity) : 1) + SELF_PREFERENCE;
}

/** Why another device cannot take a task, before anything about the project is asked; null when it can be asked */
function unreachable(candidate: PlacementCandidate): { code: PlacementRefusalCode; reason: string } | null {
  if (!candidate.online) return { code: 'device-offline', reason: `${candidate.name} is off` };
  if (candidate.fit === 'device-too-old') return { code: 'version-mismatch', reason: `${candidate.name} runs an older Claudio: update it` };
  if (candidate.fit === 'this-too-old') return { code: 'version-mismatch', reason: `${candidate.name} runs a newer Claudio: update this device` };
  if (!candidate.serves || candidate.fit !== 'ok') return { code: 'not-serving', reason: `${candidate.name} does not serve forwarded requests` };
  return null;
}

/** Why another device cannot take a task once it was asked; null when it can */
function unfit(candidate: PlacementCandidate): { code: PlacementRefusalCode; reason: string } | null {
  const reach = unreachable(candidate);
  if (reach) return reach;
  if (candidate.accepts === null || candidate.clone === null) return { code: 'unreachable', reason: `${candidate.name} did not answer about the project` };
  if (!candidate.accepts) return { code: 'not-accepting', reason: `${candidate.name} does not take tasks: its placement setting is off` };
  if (!candidate.clone) return { code: 'no-clone', reason: `${candidate.name} has no clone of the project's repository` };
  return null;
}

/** Whether a device has the room a task needs now; unknown capacity is no room */
function hasRoom(candidate: PlacementCandidate): boolean {
  const capacity = candidate.capacity;
  return capacity !== null && freeSlots(capacity) >= 1 && capacity.memAvailableBytes >= MIN_FREE_MEMORY_BYTES;
}

/** The device a pin names, by id or by name (case and spaces aside) */
export function resolvePinned(candidates: readonly PlacementCandidate[], pinned: string): PlacementCandidate | { code: PlacementRefusalCode; reason: string } {
  const wanted = pinned.trim();
  const byId = candidates.find((c) => c.device === wanted.toLowerCase());
  if (byId) return byId;
  const named = candidates.filter((c) => c.name.trim().toLowerCase() === wanted.toLowerCase());
  if (named.length === 1 && named[0]) return named[0];
  if (named.length > 1) return { code: 'ambiguous-device', reason: `more than one of your devices is named ${wanted}: pin it by its id` };
  return { code: 'unknown-device', reason: `${wanted} is not one of your devices` };
}

/**
 * The other devices worth asking about the project, best first: those that are on, in range and
 * serving, with more room than this device has (or a capacity not reported yet, asked last). At most
 * `MAX_PROBES`; with none, the task runs here without a request.
 */
export function worthAsking(candidates: readonly PlacementCandidate[]): PlacementCandidate[] {
  const stay = selfScore(candidates);
  return candidates
    .filter((c) => !c.self && !unreachable(c) && (c.capacity === null || (hasRoom(c) && headroom(c.capacity) > stay)))
    .sort((a, b) => {
      if ((a.capacity === null) !== (b.capacity === null)) return a.capacity === null ? 1 : -1;
      const diff = (b.capacity ? headroom(b.capacity) : 0) - (a.capacity ? headroom(a.capacity) : 0);
      return diff !== 0 ? diff : a.device.localeCompare(b.device);
    })
    .slice(0, MAX_PROBES);
}

const score = (n: number): string => n.toFixed(2);

/**
 * Chooses the device for a task. A pinned task runs on its device or is refused with the reason;
 * a device that is full still takes a pinned task, which waits there for a place as it would here.
 * Unpinned, the device with the most room among those that hold a clone and take tasks wins only
 * when it beats this device's own room and the preference for staying; otherwise the task runs here.
 */
export function choosePlacement(candidates: readonly PlacementCandidate[], opts: { pinned: string | null }): PlacementDecision {
  if (opts.pinned !== null) {
    const target = resolvePinned(candidates, opts.pinned);
    if (!('device' in target)) return { kind: 'refused', ...target };
    if (target.self) return { kind: 'here', reason: 'pinned to this device' };
    const why = unfit(target);
    if (why) return { kind: 'refused', ...why };
    return { kind: 'device', device: target.device, name: target.name, pinned: true, reason: `pinned to ${target.name}`, candidates: weighCandidates(candidates, target.device, true) };
  }
  const stay = selfScore(candidates);
  const best = candidates
    .filter((c) => !c.self && !unfit(c) && hasRoom(c))
    .map((c) => ({ c, score: c.capacity ? headroom(c.capacity) : 0 }))
    .sort((a, b) => b.score - a.score || a.c.device.localeCompare(b.c.device))[0];
  if (!best || best.score <= stay) {
    return { kind: 'here', reason: best ? `this device has room enough (${score(stay - SELF_PREFERENCE)} against ${best.c.name}'s ${score(best.score)})` : 'no other device of yours can take it' };
  }
  const free = best.c.capacity ? freeSlots(best.c.capacity) : 0;
  return {
    kind: 'device',
    device: best.c.device,
    name: best.c.name,
    pinned: false,
    reason: `${best.c.name} has more room (${score(best.score)} against ${score(stay - SELF_PREFERENCE)} here, ${String(free)} free slot${free === 1 ? '' : 's'})`,
    candidates: weighCandidates(candidates, best.c.device, false),
  };
}

const CANDIDATE_CODES: ReadonlySet<string> = new Set<OrchestrationPlacementCandidateCode>(['device-offline', 'version-mismatch', 'not-serving', 'unreachable', 'not-accepting', 'no-clone']);

function candidateCode(code: PlacementRefusalCode): OrchestrationPlacementCandidateCode {
  return CANDIDATE_CODES.has(code) ? (code as OrchestrationPlacementCandidateCode) : 'unreachable';
}

/** Why one device lost to `chosen` */
function verdictOf(c: PlacementCandidate, chosen: PlacementCandidate, stay: number): { code: OrchestrationPlacementCandidateCode; reason: string } {
  const theirs = chosen.capacity ? score(headroom(chosen.capacity)) : 'unknown';
  if (c.self) return { code: 'outscored', reason: `this device's room ${score(stay - SELF_PREFERENCE)}, with ${score(SELF_PREFERENCE)} for staying, against ${chosen.name}'s ${theirs}` };
  const reach = unreachable(c);
  if (reach) return { code: candidateCode(reach.code), reason: reach.reason };
  if (!c.asked && c.accepts === null && c.clone === null) {
    // Left out before anything about the project was asked (`worthAsking`)
    if (c.capacity && !hasRoom(c)) return { code: 'no-room', reason: `${c.name} has no free run slot or too little memory` };
    if (c.capacity && headroom(c.capacity) <= stay) return { code: 'outscored', reason: `${c.name} had less room than this device (${score(headroom(c.capacity))}), so it was not asked` };
    return { code: 'not-asked', reason: `${c.name} was not asked: placement asks at most ${String(MAX_PROBES)} devices, the roomiest first` };
  }
  const why = unfit(c);
  if (why) return { code: candidateCode(why.code), reason: why.reason };
  if (!hasRoom(c)) return { code: 'no-room', reason: `${c.name} has no free run slot or too little memory` };
  return { code: 'outscored', reason: `${c.name}'s room ${c.capacity ? score(headroom(c.capacity)) : 'unknown'} against ${chosen.name}'s ${theirs}` };
}

const cut = (text: string): string => (text.length > MAX_PLACEMENT_CANDIDATE_REASON ? `${text.slice(0, MAX_PLACEMENT_CANDIDATE_REASON - 1)}…` : text);

/**
 * The devices a placement weighed, for the task's record: the chosen one first, then this device, then
 * the others by room, each with why it lost. A pinned task weighs only its device. Bounded to
 * `MAX_PLACEMENT_CANDIDATES` rows and `MAX_PLACEMENT_CANDIDATE_REASON` characters a reason.
 */
export function weighCandidates(candidates: readonly PlacementCandidate[], chosenDevice: string, pinned: boolean): OrchestrationPlacementCandidate[] {
  const chosen = candidates.find((c) => c.device === chosenDevice);
  if (!chosen) return [];
  const room = (c: PlacementCandidate): number | null => (c.capacity ? Math.round(headroom(c.capacity) * 100) / 100 : null);
  const first: OrchestrationPlacementCandidate = {
    device: chosen.device,
    name: chosen.name,
    self: chosen.self,
    chosen: true,
    code: null,
    score: room(chosen),
    reason: cut(pinned ? `pinned to ${chosen.name}` : `${chosen.name} has the most room (${chosen.capacity ? score(headroom(chosen.capacity)) : 'unknown'})`),
  };
  if (pinned) return [first];
  const stay = selfScore(candidates);
  const rest = candidates
    .filter((c) => c.device !== chosen.device)
    .sort((a, b) => Number(b.self) - Number(a.self) || (room(b) ?? -1) - (room(a) ?? -1) || a.device.localeCompare(b.device))
    .map((c): OrchestrationPlacementCandidate => {
      const { code, reason } = verdictOf(c, chosen, stay);
      return { device: c.device, name: c.name, self: c.self, chosen: false, code, score: room(c), reason: cut(reason) };
    });
  return [first, ...rest].slice(0, MAX_PLACEMENT_CANDIDATES);
}
