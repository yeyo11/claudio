export type HarnessErrorCode =
  | 'invalid'
  | 'not-found'
  | 'not-git'
  | 'no-commit'
  | 'plan-unknown'
  | 'plan-changed'
  | 'consent-missing'
  | 'refused'
  | 'library-unreachable'
  | 'engine-unavailable'
  | 'busy';

const STATUS: Record<HarnessErrorCode, 400 | 404 | 409 | 502 | 503> = {
  invalid: 400,
  'not-found': 404,
  'not-git': 409,
  'no-commit': 409,
  'plan-unknown': 409,
  'plan-changed': 409,
  'consent-missing': 409,
  refused: 409,
  'library-unreachable': 502,
  'engine-unavailable': 503,
  busy: 409,
};

/**
 * A harness operation refused for a reason the person can act on. The API answers `statusCode` with
 * `{ error, code }` (`reason` becomes `code`), so the screen words it by its kind.
 */
export class HarnessError extends Error {
  readonly statusCode: 400 | 404 | 409 | 502 | 503;
  readonly reason: HarnessErrorCode;
  /** The message was written for a person, so a 5xx shows it too */
  readonly expose = true;

  constructor(code: HarnessErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HarnessError';
    this.reason = code;
    this.statusCode = STATUS[code];
  }
}
