/**
 * The decisions of the screens for the chats of my devices that are off
 * (docs/plans/chats-across-devices.md, "The screens, as the owner chose them"), pure so they are
 * tested without a browser (test/device-copies-ui.test.tsx). The words live in
 * `locales/*\/devices.json` under `copies`; these say which ones apply.
 */
import type {
  ChatContinuedOn,
  DeviceContinuePlan,
  DeviceCopyState,
  MyDeviceChat,
  MyDeviceListStatus,
  MyDeviceOrchestration,
  MyDeviceReach,
} from '@claudio/shared';
import type { ProgressCounts } from '@claudio/ui/lib/progress';
import { ApiRequestError } from '../api';
import { deviceHref } from './devices-model';

/**
 * A graph's progress as last seen: what was running is counted with what is left, since cyan means an
 * agent works now and nothing on an off device can be seen working.
 */
export function staleProgress(counts: ProgressCounts): ProgressCounts {
  const { running, ...rest } = counts;
  return running ? { ...rest, pending: (rest.pending ?? 0) + running } : rest;
}

/** Where a copy of another device's chat is read, on this device (D5): never under `/d/<id>`, which writes to the device itself */
export const copyChatPath = (device: string, chatId: string): string => `/device-copies/${encodeURIComponent(device)}/chats/${encodeURIComponent(chatId)}`;
export const copyOrchestrationPath = (device: string, id: string): string => `/device-copies/${encodeURIComponent(device)}/orchestrations/${encodeURIComponent(id)}`;

/** A copy with something to read: the whole chat, or all of it but its end */
export const readable = (state: DeviceCopyState): boolean => state === 'whole' || state === 'behind';

/**
 * The second line of a chat row of a device that is off (1 A), by priority: where it was already
 * continued, that nothing of it can be opened here, what it was doing when last seen, or its place.
 */
export type StaleLine = { kind: 'continued'; on: ChatContinuedOn; count: number } | { kind: 'no-copy' } | { kind: 'was-working' } | { kind: 'was-waiting' } | { kind: 'place' };

export function staleLine(item: MyDeviceChat): StaleLine {
  const known = item.lastKnown;
  const continued = item.chat.continuedOn ?? [];
  const last = continued.at(-1);
  if (last) return { kind: 'continued', on: last, count: continued.length };
  if (known && !readable(known.copy.state)) return { kind: 'no-copy' };
  if (known?.state === 'working') return { kind: 'was-working' };
  if (known?.state === 'waiting') return { kind: 'was-waiting' };
  return { kind: 'place' };
}

/** How a device that a list holds last known items of is said under its name: off, not answering, or revoked */
export type StaleReach = 'off' | 'not-answering' | 'revoked';

export function staleReach(status: MyDeviceReach | undefined): StaleReach {
  if (status === 'revoked') return 'revoked';
  if (status === 'off' || status === undefined) return 'off';
  return 'not-answering';
}

/**
 * The devices a list could not read whose absence is not already said by their rows: a device with
 * last known items says "Off · seen 2 h ago" on each of them, so its line under the list would say
 * it twice.
 */
export function unlistedMissing(devices: readonly MyDeviceListStatus[], items: readonly (MyDeviceChat | MyDeviceOrchestration)[]): MyDeviceListStatus[] {
  const listed = new Set(items.filter((item) => item.lastKnown).map((item) => item.device));
  return devices.filter((device) => device.status !== 'ok' && !listed.has(device.device));
}

/** The continuation's own chat: inside the app when it is this device's, under the device's address otherwise */
export function continuationHref(on: Pick<ChatContinuedOn, 'device' | 'chatId'>, self: string | null): string {
  return deviceHref({ device: on.device, self: on.device === self }, `/chats/${encodeURIComponent(on.chatId)}`);
}

/** What "Continue here" must say first (3 C): what stayed behind, that nothing did, or that it is not known */
export type LeftBehindKind = 'left' | 'nothing' | 'unknown';

export function leftBehindKind(plan: Pick<DeviceContinuePlan, 'leftBehind'>): LeftBehindKind {
  const { leftBehind } = plan;
  // Never "nothing was left" without the time of a reading (D7)
  if (!leftBehind.known || leftBehind.atMs === null) return 'unknown';
  return leftBehind.unpushed > 0 || leftBehind.changed > 0 ? 'left' : 'nothing';
}

/** The project and the place the dialog opens on, before the person changes them */
export function planProject(plan: Pick<DeviceContinuePlan, 'projects' | 'projectId'>): DeviceContinuePlan['projects'][number] | null {
  return plan.projects.find((project) => project.id === plan.projectId) ?? plan.projects[0] ?? null;
}

/**
 * The refusals of the copies' routes this page words itself (`devices:copies.codes.*`); any other
 * failure gets the action's own sentence, never the server's English.
 */
const COPY_CODES = [
  'copies.not-built',
  'copies.not-found',
  'copies.no-device',
  'copies.unavailable',
  'copies.bad-request',
  'copies.already-here',
  'copies.off',
  'copies.not-copied',
  'copies.devices-only',
  'copies.bad-path',
  'copies.bad-range',
  'forward.needs-auth',
  'forward.device-forbidden',
  'chat-forbidden',
  'spend-cap',
] as const;
export type CopyCode = (typeof COPY_CODES)[number];

const codeOf = (value: unknown): string | null => {
  if (value instanceof ApiRequestError) return value.code ?? null;
  if (typeof value === 'object' && value !== null && typeof (value as { code?: unknown }).code === 'string') return (value as { code: string }).code;
  return null;
};

export function copyCode(error: unknown): CopyCode | null {
  const code = codeOf(error);
  return code && (COPY_CODES as readonly string[]).includes(code) ? (code as CopyCode) : null;
}

type Underscored<S extends string> = S extends `${infer A}.${infer B}` ? `${A}_${B}` : S;

/** `copies.not-built` → `copies_not-built`: i18next reads a dot as a level */
export const copyCodeKey = (code: CopyCode): Underscored<CopyCode> => code.replace('.', '_') as Underscored<CopyCode>;
