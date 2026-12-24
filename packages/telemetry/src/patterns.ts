export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The prefixes that mark a credential whatever its length: Anthropic, GitHub, GitLab, Slack, Google, npm, Sentry, AWS and JWTs */
export const SECRET_PREFIX = '(?:sk-|gh[opusr]_|github_pat_|gl[a-z]+-|xox[a-z]-|ya29\\.|npm_|sntrys_|AKIA|eyJ)';

const PREFIXED = new RegExp(`(?:^|[^A-Za-z0-9])${SECRET_PREFIX}`);

/** Whether an identifier-shaped text could be a credential: a known prefix, or a long run that mixes letters and digits */
export function looksSecret(text: string): boolean {
  if (PREFIXED.test(text)) return true;
  return (text.match(/[A-Za-z0-9+/_=-]{20,}/g) ?? []).some((run) => /\d/.test(run) && /[A-Za-z]/.test(run));
}
