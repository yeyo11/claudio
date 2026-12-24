/**
 * The filters live in the URL's hash, so a filtered view is a link: `#group=fixes&q=mesh`. A hash
 * without an `=` is a release's anchor (`#v0.24.0`) and is left alone.
 */
export const GROUPS = ['all', 'features', 'fixes'] as const;
export type GroupFilter = (typeof GROUPS)[number];

export interface FilterState {
  group: GroupFilter;
  query: string;
}

export const NO_FILTER: FilterState = { group: 'all', query: '' };

/** The filters a hash holds, or undefined when the hash is not about filters */
export function parseHash(hash: string): FilterState | undefined {
  const body = hash.replace(/^#/, '');
  if (!body.includes('=')) return undefined;
  const params = new URLSearchParams(body);
  const group = params.get('group');
  return {
    group: GROUPS.find((g) => g === group) ?? 'all',
    query: params.get('q') ?? '',
  };
}

/** The hash for a state, empty when nothing is filtered */
export function formatHash(state: FilterState): string {
  const params = new URLSearchParams();
  if (state.group !== 'all') params.set('group', state.group);
  if (state.query.trim()) params.set('q', state.query.trim());
  return params.toString();
}

/** Whether an entry's searchable text holds every word of the query */
export function matches(search: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => search.includes(word));
}
