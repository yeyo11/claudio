import { dictionary, type Locale, localePath, REPO_URL } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { ApiSearch } from './ApiSearch.tsx';
import { apiCopy } from './copy.ts';
import { fill, inline, plural, Prose } from './Inline.tsx';
import { allOperations, apiTags, SEARCH_INDEX_PATH, tagPath } from './spec.ts';
import './api.css';

/**
 * The REST reference's front page: where the API listens and how to authenticate, read from
 * docs/rest-api.md and docs/securing.md, then the search and every tag with how many routes it has.
 * The routes themselves are on one page per tag, so no page carries all of them.
 */
export function ApiIndex({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const c = apiCopy(locale);
  const tags = apiTags();
  const number = new Intl.NumberFormat(locale);
  return (
    <Page locale={locale} route="api">
      <div className="api-page api-index">
        <ApiSearch labels={c.search} index={SEARCH_INDEX_PATH} base={localePath(locale, '/api/')} locale={locale} />

        <section className="api-section" aria-labelledby="sections">
          <h2 id="sections">{c.index.sectionsTitle}</h2>
          <p className="api-muted">{fill(c.index.sectionsLead, { routes: number.format(allOperations().length), tags: number.format(tags.length) })}</p>
          <ul className="api-tag-list">
            {tags.map((tag) => (
              <li key={tag.slug}>
                <a href={localePath(locale, tagPath(tag.slug))} className="api-tag-name" lang="en">
                  {tag.name}
                </a>
                <span className="api-count">{plural(c.index.routeCount, tag.operations.length, locale)}</span>
                <Prose text={tag.description} lang="en" className="api-tag-text" />
              </li>
            ))}
          </ul>
        </section>

        <section className="api-section api-read" aria-labelledby="listens">
          <h2 id="listens">{c.index.listensTitle}</h2>
          {c.index.listens.map((para, i) => (
            <p key={i}>{inline(para)}</p>
          ))}
        </section>

        <section className="api-section api-read" aria-labelledby="authentication">
          <h2 id="authentication">{c.index.authTitle}</h2>
          <p>{inline(c.index.authLead)}</p>
          <dl className="api-modes">
            {c.index.modes.map((m) => (
              <div key={m.mode}>
                <dt>
                  <code>{m.mode}</code>
                </dt>
                <dd>{inline(m.carries)}</dd>
              </div>
            ))}
          </dl>
          <ul className="api-notes">
            {c.index.authNotes.map((note, i) => (
              <li key={i}>{inline(note)}</li>
            ))}
          </ul>
          <p>
            <a className="link" href={`${REPO_URL}/blob/main/docs/securing.md`}>
              {c.index.securing}
            </a>
          </p>
        </section>

        <section className="api-section api-read" aria-labelledby="examples">
          <h2 id="examples">{c.index.examplesTitle}</h2>
          {c.index.examples.map((para, i) => (
            <p key={i}>{inline(para)}</p>
          ))}
          <p>
            <a className="link" href={localePath(locale, '/api/openai/')}>
              {t.pages.openai.title}
            </a>
          </p>
        </section>
      </div>
    </Page>
  );
}
