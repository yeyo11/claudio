/**
 * The repository's latest GitHub Discussions, read once at build time. The site is a static export:
 * the reader's browser never calls GitHub and no widget of GitHub's is embedded, so the list is as
 * fresh as the last build. Without a token, with Discussions switched off on the repository, or
 * when the request fails, the result says so and the page links to Discussions and Issues instead:
 * the build never fails on GitHub's account.
 */
export interface Discussion {
  title: string;
  category: string;
  /** null when the author's account was deleted */
  author: string | null;
  comments: number;
  url: string;
  /** ISO time of the last activity */
  updatedAt: string;
}

export type DiscussionsResult =
  | { state: 'ok'; discussions: Discussion[] }
  | { state: 'unavailable'; reason: 'no-token' | 'disabled' | 'failed'; detail?: string };

export interface FetchDiscussionsOptions {
  token: string | undefined;
  owner?: string;
  name?: string;
  first?: number;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const QUERY = `query($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    hasDiscussionsEnabled
    discussions(first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { title url updatedAt category { name } author { login } comments { totalCount } }
    }
  }
}`;

const record = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/** One node of the answer, or undefined when it is not the shape asked for or points off GitHub */
function discussionOf(node: unknown): Discussion | undefined {
  const n = record(node);
  const title = text(n?.title);
  const url = text(n?.url);
  const updatedAt = text(n?.updatedAt);
  if (!title || !url || !updatedAt || !url.startsWith('https://github.com/') || Number.isNaN(Date.parse(updatedAt))) return undefined;
  const comments = record(n?.comments)?.totalCount;
  return {
    title,
    url,
    updatedAt,
    category: text(record(n?.category)?.name) ?? '',
    author: text(record(n?.author)?.login) ?? null,
    comments: typeof comments === 'number' && Number.isInteger(comments) && comments >= 0 ? comments : 0,
  };
}

const failed = (detail: string): DiscussionsResult => ({ state: 'unavailable', reason: 'failed', detail });

/** Never throws: every way it can go wrong is a result the page knows how to show */
export async function fetchDiscussions({ token, owner = 'yeyo11', name = 'claudio', first = 8, fetch: fetchImpl = fetch, timeoutMs = 10_000 }: FetchDiscussionsOptions): Promise<DiscussionsResult> {
  if (!token?.trim()) return { state: 'unavailable', reason: 'no-token' };
  try {
    const response = await fetchImpl('https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `bearer ${token.trim()}`, 'content-type': 'application/json', 'user-agent': 'claudio-site-build' },
      body: JSON.stringify({ query: QUERY, variables: { owner, name, first } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return failed(`GitHub answered ${response.status}`);
    const body = record(await response.json());
    const errors = body?.errors;
    if (Array.isArray(errors) && errors.length > 0) return failed(text(record(errors[0])?.message) ?? 'GitHub answered with errors');
    const repository = record(record(body?.data)?.repository);
    if (!repository) return failed('the answer has no repository');
    if (repository.hasDiscussionsEnabled !== true) return { state: 'unavailable', reason: 'disabled' };
    const nodes = record(repository.discussions)?.nodes;
    if (!Array.isArray(nodes)) return failed('the answer has no discussions');
    return { state: 'ok', discussions: nodes.map(discussionOf).filter((d): d is Discussion => d !== undefined) };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

let loaded: Promise<DiscussionsResult> | undefined;

/**
 * The build's one read, shared by both languages' pages within a build process. The token is the
 * one CI already has (`GITHUB_TOKEN`); a local build without it shows the links.
 */
export function loadDiscussions(): Promise<DiscussionsResult> {
  loaded ??= fetchDiscussions({ token: process.env.GITHUB_TOKEN }).then((result) => {
    if (result.state === 'unavailable' && result.reason === 'failed') console.warn(`[site] GitHub Discussions not shown: ${result.detail ?? 'the request failed'}`);
    return result;
  });
  return loaded;
}

/**
 * Whether the site links to GitHub Discussions: the one build-time fact behind every such link (the
 * top bar's menu, the footer, the home's closing block and best practices). It is on when the build
 * read the repository's discussions, and off when Discussions is switched off or the build could not
 * tell (no token, a failed request): a link to a page that answers 404 helps nobody, so those links
 * go to Issues instead. `SITE_DISCUSSIONS=on` forces it on for a build that has no token.
 */
export async function discussionsOn(): Promise<boolean> {
  if (process.env.SITE_DISCUSSIONS === 'on') return true;
  return (await loadDiscussions()).state === 'ok';
}
