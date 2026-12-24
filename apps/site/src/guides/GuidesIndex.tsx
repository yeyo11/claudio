import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { routePath } from '@/shell/routes.ts';
import { GROUP_COPY, grouped } from './catalog.ts';
import { guidesCopy } from './copy.ts';
import './guides.css';

/** Every guide of a language, grouped by what the reader is doing, each with its one line */
export function GuidesIndex({ locale }: { locale: Locale }) {
  const copy = guidesCopy(locale).index;
  return (
    <Page locale={locale} route="guides">
      <div className="guides-index">
        {grouped(locale).map(({ group, guides }) => {
          const text = copy.groups[GROUP_COPY[group]];
          return (
            <section key={group} className="guides-group" aria-labelledby={`group-${group}`}>
              <header className="guides-group-head">
                <h2 id={`group-${group}`}>{text.title}</h2>
                <p>{text.lead}</p>
              </header>
              <ul className="guide-list">
                {guides.map((g) => (
                  <li key={g.slug}>
                    <a href={routePath('guide', locale, g.slug)} className="link">
                      {g.title}
                    </a>
                    <p>{g.description}</p>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </Page>
  );
}
