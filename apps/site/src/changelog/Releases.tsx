import { Fragment, type ReactNode } from 'react';
import { type Locale, REPO_URL } from '@/i18n/index.ts';
import { releaseId } from './data.ts';
import type { Entry, GroupKey, ReleaseEntry } from './parse.ts';
import { count, fill, longDay } from './format.ts';
import { changelogText } from './text.ts';
import { capitalise } from '@/lib/capitalise.ts';

/** A Markdown link inside an entry's words: "(finishes [#214](https://…))" */
const LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** An entry's words as they read, its links reduced to their text */
export const readable = (text: string): string => text.replace(LINK, '$1');

/** What a filter can match on: the words of the entry, its scope and its number */
export const searchable = (entry: Entry): string => [readable(entry.text), entry.scope, entry.pr ? `#${entry.pr}` : entry.commit].filter(Boolean).join(' ').toLowerCase();

/** An entry's text with its `code` spans set in the code font and its Markdown links as links */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
        const pieces: ReactNode[] = [];
        let from = 0;
        for (const link of part.matchAll(LINK)) {
          pieces.push(part.slice(from, link.index));
          pieces.push(
            <a key={`${i}-${link.index}`} className="link" href={link[2]}>
              {link[1]}
            </a>,
          );
          from = link.index + link[0].length;
        }
        pieces.push(part.slice(from));
        return <Fragment key={i}>{pieces}</Fragment>;
      })}
    </>
  );
}

/** Where an entry points: its pull request by number, or its commit when it came without one */
function Reference({ entry, locale }: { entry: Entry; locale: Locale }) {
  const t = changelogText(locale);
  if (entry.pr !== undefined) {
    return (
      <a className="cl-ref cl-mono" href={`${REPO_URL}/pull/${entry.pr}`} aria-label={fill(t.entry.pr, { n: `#${entry.pr}` })}>
        #{entry.pr}
      </a>
    );
  }
  if (entry.commit) {
    return (
      <a className="cl-ref cl-mono" href={`${REPO_URL}/commit/${entry.commit}`} aria-label={fill(t.entry.commit, { sha: entry.commit })}>
        {entry.commit.slice(0, 7)}
      </a>
    );
  }
  return null;
}

/**
 * Every release of the changelog, newest first, with all of its entries in the markup: the list
 * reads without a script, and the filters (Filters.tsx) only hide what does not match. The
 * entries stay English, as CHANGELOG.md writes them, and are marked so a screen reader says them
 * in English on a Spanish page.
 */
export function Releases({ locale, releases }: { locale: Locale; releases: ReleaseEntry[] }) {
  const t = changelogText(locale);
  const label = (key: GroupKey, heading: string) => (key === 'other' ? heading : t.groups[key]);

  return (
    <div id="cl-releases" className="cl-releases">
      {releases.map((release) => {
        const id = releaseId(release.version);
        return (
          <article key={release.version} id={id} className="cl-release" data-cl-release aria-labelledby={`${id}-title`}>
            <header className="cl-when">
              <h2 id={`${id}-title`} className="cl-version cl-mono">
                <a href={`#${id}`} aria-label={fill(t.release.link, { version: release.version })}>
                  {release.version}
                </a>
              </h2>
              <time dateTime={release.date}>{longDay(release.date, locale)}</time>
              <p className="cl-total">{count(locale, t.count.entries, release.count)}</p>
              {release.breaking && <p className="cl-breaking">{t.release.breaking}</p>}
            </header>
            <div className="cl-body">
              {release.groups.map((group) => (
                <section key={group.heading} className="cl-group" data-cl-group={group.key}>
                  <h3 lang={group.key === 'other' ? 'en' : undefined}>
                    {label(group.key, group.heading)} <span className="cl-count">{group.entries.length}</span>
                  </h3>
                  <ul>
                    {group.entries.map((entry, i) => (
                      <li key={`${entry.pr ?? entry.commit ?? ''}-${i}`} className="cl-entry" data-cl-entry data-search={searchable(entry)}>
                        {entry.scope && (
                          <span className="cl-scope cl-mono" lang="en">
                            {entry.scope}
                          </span>
                        )}
                        <span className="cl-text" lang="en">
                          <Inline text={capitalise(entry.text)} />
                        </span>
                        <Reference entry={entry} locale={locale} />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </article>
        );
      })}
    </div>
  );
}
