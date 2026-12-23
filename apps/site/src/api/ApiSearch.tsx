'use client';

import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ApiCopy } from '@/i18n/api.en.ts';
import type { SearchRow } from './spec.ts';

interface ApiSearchProps {
  labels: ApiCopy['search'];
  /** Where the index is served, and the prefix of the reader's language for the links */
  index: string;
  base: string;
  locale: string;
}

const LIMIT = 40;

/** Routes whose method, path and summary hold every word typed, the ones whose path holds them first */
function find(rows: SearchRow[], query: string): SearchRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const hits: { row: SearchRow; rank: number }[] = [];
  for (const row of rows) {
    const [method, path, summary] = row;
    const lowPath = path.toLowerCase();
    const text = `${method.toLowerCase()} ${lowPath} ${summary.toLowerCase()}`;
    if (!words.every((w) => text.includes(w))) continue;
    const rank = words.filter((w) => lowPath.includes(w)).length * 2 + (words.includes(method.toLowerCase()) ? 1 : 0);
    hits.push({ row, rank });
  }
  return hits.sort((a, b) => b.rank - a.rank || a.row[1].length - b.row[1].length).map((h) => h.row);
}

const isTyping = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable));

/**
 * The search over every route: a small JSON index written at build time, fetched the first time the
 * box is used and filtered in the page, so it works offline once loaded and asks no other service.
 * "/" anywhere on the page puts the cursor in it.
 */
export function ApiSearch({ labels, index, base, locale }: ApiSearchProps) {
  const [rows, setRows] = useState<SearchRow[] | undefined>();
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const load = useCallback(() => {
    if (state !== 'idle') return;
    setState('loading');
    fetch(index)
      .then((res) => (res.ok ? (res.json() as Promise<{ routes: SearchRow[] }>) : Promise.reject(new Error(String(res.status)))))
      .then((data) => {
        setRows(data.routes);
        setState('ready');
      })
      .catch(() => setState('failed'));
  }, [index, state]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || isTyping(document.activeElement)) return;
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const hits = useMemo(() => (rows ? find(rows, query) : []), [rows, query]);
  const shown = hits.slice(0, LIMIT);
  const plural = new Intl.PluralRules(locale).select(hits.length) === 'one' ? labels.results.one : labels.results.other;

  const links = () => [...(list.current?.querySelectorAll('a') ?? [])];
  const onListKey = (event: ReactKeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const all = links();
    const at = all.indexOf(document.activeElement as HTMLAnchorElement);
    event.preventDefault();
    if (event.key === 'ArrowUp' && at <= 0) input.current?.focus();
    else all[Math.min(all.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))]?.focus();
  };

  let status = '';
  if (query.trim()) {
    if (state === 'loading') status = labels.loading;
    else if (state === 'failed') status = labels.failed;
    else if (state === 'ready') status = hits.length === 0 ? labels.none : plural.replace('{n}', new Intl.NumberFormat(locale).format(hits.length));
  }

  return (
    <div role="search" className="api-search" onKeyDown={onListKey}>
      <label className="api-search-field">
        <span className="api-visually-hidden">{labels.label}</span>
        <input
          ref={input}
          type="search"
          value={query}
          placeholder={labels.placeholder}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="api-search-status"
          aria-keyshortcuts="/"
          onFocus={load}
          onChange={(event) => {
            load();
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setQuery('');
            if (event.key === 'Enter') links()[0]?.click();
          }}
        />
        <kbd title={labels.shortcut}>/</kbd>
      </label>
      <p id="api-search-status" className="api-search-status" aria-live="polite">
        {status}
      </p>
      {shown.length > 0 && (
        <ul ref={list} className="api-search-results">
          {shown.map(([method, path, summary, tag, anchor]) => (
            <li key={`${method} ${path}`}>
              <a href={`${base}${tag}/#${anchor}`}>
                <code className="api-op-line">
                  <span className="api-method">{method}</span> {path}
                </code>
                <span lang="en">{summary}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {hits.length > LIMIT && <p className="api-search-status">{labels.more.replace('{n}', String(LIMIT))}</p>}
    </div>
  );
}
