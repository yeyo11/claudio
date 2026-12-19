import type { TFunction } from 'i18next';
import { ApiRequestError } from '../../api';

/**
 * Every `mesh-*` refusal the Me page can meet, said in the person's words (docs/people.md, "Errors").
 * The key under `errors.` is the code without its `mesh-` prefix.
 */
const KNOWN = [
  'unavailable',
  'not-enrolled',
  'no-person-key',
  'no-profile-key',
  'bad-state',
  'device-offline',
  'enrol-failed',
  'enrol-unreachable',
  'wrong-code',
  'wrong-passphrase',
  'bad-file',
  'no-such-device',
  'no-such-request',
  'no-such-signature',
  'not-revoked',
  'signature-denied',
  'signature-expired',
  'signature-failed',
  'wrong-wrap-key',
  'too-many-pending',
  'timeout',
] as const;
type Known = (typeof KNOWN)[number];
const isKnown = (reason: string): reason is Known => (KNOWN as readonly string[]).includes(reason);

/** The words for a refusal of the mesh, or null for anything else (the page then shows the server's message) */
export function meErrorWords(t: TFunction<'me'>, error: unknown): string | null {
  if (!(error instanceof ApiRequestError) || !error.code?.startsWith('mesh-')) return null;
  const reason = error.code.slice('mesh-'.length);
  return isKnown(reason) ? t(`errors.${reason}`) : null;
}
