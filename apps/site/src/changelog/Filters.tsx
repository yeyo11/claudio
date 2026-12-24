'use client';

import { useEffect, useState } from 'react';
import type { Locale } from '@/i18n/index.ts';
import type { ChangelogText } from './text.ts';
import { count, fill } from './format.ts';
import { type FilterState, formatHash, GROUPS, matches, NO_FILTER, parseHash } from './hash.ts';

export interface Totals {
  all: number;
  features: number;
  fixes: number;
  releases: number;
}

type Copy = Pick<ChangelogText, 'filters' | 'count'>;

interface Shown {
  entries: number;
  releases: number;
}

/**
 * Hides what the filters do not match in the list Releases.tsx drew. The list is complete without
 * this script; the filters only toggle `hidden` on it, so there is no server and no second copy of
 * the entries in the page's data.
 */
function apply(state: FilterState): Shown {
  const root = document.getElementById('cl-releases');
  const shown: Shown = { entries: 0, releases: 0 };
  if (!root) return shown;
  const filtering = state.group !== 'all' || state.query.trim() !== '';
  for (const release of root.querySelectorAll<HTMLElement>('[data-cl-release]')) {
    let visible = 0;
    for (const group of release.querySelectorAll<HTMLElement>('[data-cl-group]')) {
      const key = group.dataset.clGroup;
      const groupOk = state.group === 'all' || key === state.group;
      let inGroup = 0;
      for (const entry of group.querySelectorAll<HTMLElement>('[data-cl-entry]')) {
        const ok = groupOk && matches(entry.dataset.search ?? '', state.query);
        entry.hidden = !ok;
        if (ok) inGroup += 1;
      }
      group.hidden = inGroup === 0;
      // The breaking notes repeat a commit listed under its own group, so they never add to a count
      if (key !== 'breaking') visible += inGroup;
    }
    release.hidden = filtering && visible === 0;
    if (!release.hidden) shown.releases += 1;
    shown.entries += visible;
  }
  return shown;
}

export function Filters({ locale, t, totals }: { locale: Locale; t: Copy; totals: Totals }) {
  const [state, setState] = useState<FilterState>(NO_FILTER);
  const [shown, setShown] = useState<Shown>({ entries: totals.all, releases: totals.releases });

  // A linked view arrives in the hash; the page is drawn unfiltered first, so no script means a full list
  useEffect(() => {
    const read = () => {
      const fromHash = parseHash(window.location.hash);
      if (fromHash) setState(fromHash);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  useEffect(() => setShown(apply(state)), [state]);

  const change = (next: FilterState) => {
    setState(next);
    // replaceState keeps the history to the pages the reader opened, not every key they typed
    const hash = formatHash(next);
    window.history.replaceState(null, '', hash ? `#${hash}` : `${window.location.pathname}${window.location.search}`);
  };

  const labels: Record<(typeof GROUPS)[number], string> = { all: t.filters.all, features: t.filters.features, fixes: t.filters.fixes };
  const filtering = state.group !== 'all' || state.query.trim() !== '';

  return (
    <div className="cl-filters">
      <div className="cl-controls">
        <div className="switch cl-switch" role="group" aria-label={t.filters.group}>
          {GROUPS.map((group) => (
            <button key={group} type="button" aria-pressed={state.group === group} onClick={() => change({ ...state, group })}>
              {labels[group]} <span className="cl-count">{totals[group]}</span>
            </button>
          ))}
        </div>
        <input
          className="cl-search"
          type="search"
          value={state.query}
          onChange={(event) => change({ ...state, query: event.target.value })}
          aria-label={t.filters.search}
          placeholder={t.filters.placeholder}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <p className="cl-status" role="status">
        {fill(t.filters.status, { entries: count(locale, t.count.entries, shown.entries), releases: count(locale, t.count.releases, shown.releases) })}
      </p>
      {filtering && shown.entries === 0 && (
        <p className="cl-none">
          {t.filters.none}{' '}
          <button type="button" className="link cl-clear" onClick={() => change(NO_FILTER)}>
            {t.filters.clear}
          </button>
        </p>
      )}
    </div>
  );
}
