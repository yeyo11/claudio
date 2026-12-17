import { readCredentials } from './identify.ts';
import { cliLogin } from './usage.ts';

/*
 * Two config dirs can be signed in as one Claude account: the CLI's own login and an added one the
 * person signed in with the same browser session (2026-12-16, on the owner's machine). They are one
 * subscription with one usage limit, so counting them as two would make the rotation move work from
 * a spent account onto its twin, which is just as spent.
 */

/**
 * The Claude account a `login` config dir is signed in as, as one key: the account id and the
 * organisation id the CLI wrote, never a token. The same person in two organisations (a personal plan
 * and a Team seat) has two subscriptions and two limits, so the organisation is part of the key.
 *
 * Read first from `.credentials.json` (`claudeAiOauth.accountUuid`), which names the sign-in the
 * runs use, then from the CLI's config file (`oauthAccount.accountUuid`), which a keychain login still
 * writes. Null when neither names one: a token or key account, a signed-out dir.
 */
export function claudeIdentityOf(dir: string, home?: string): string | null {
  const credentials = readCredentials(dir);
  if (credentials?.accountUuid) return keyOf(credentials.accountUuid, credentials.organizationUuid);
  const login = cliLogin(dir, home);
  return login?.accountUuid ? keyOf(login.accountUuid, login.organizationUuid) : null;
}

const keyOf = (account: string, organization: string | null): string => `${account}/${organization ?? ''}`;

/**
 * For each account, the other accounts signed in as the same Claude account, in the order given.
 * An account with no identity (null) is nobody's twin.
 */
export function twinsOf(identities: ReadonlyArray<readonly [id: string, identity: string | null]>): Map<string, string[]> {
  const byIdentity = new Map<string, string[]>();
  for (const [id, identity] of identities) {
    if (identity === null) continue;
    byIdentity.set(identity, [...(byIdentity.get(identity) ?? []), id]);
  }
  const twins = new Map<string, string[]>();
  for (const ids of byIdentity.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) twins.set(id, ids.filter((x) => x !== id));
  }
  return twins;
}
