import { Fragment } from 'react';
import { CodeBlock } from '@/content/CodeBlock.tsx';
import { dictionary, type Locale, localePath } from '@/i18n/index.ts';
import { JsonLd } from '@/seo/jsonld.tsx';
import { ApiSearch } from './ApiSearch.tsx';
import { apiCopy } from './copy.ts';
import { operationHtml, schemasHtml } from './html.ts';
import { Prose, plural } from './Inline.tsx';
import { tagBreadcrumbs } from './meta.ts';
import { ApiFolds } from './ApiFolds.tsx';
import { apiTag, apiTags, components, curlExample, SEARCH_INDEX_PATH, tagPath } from './spec.ts';
import './api.css';

/** A method and a path, the way a reader finds a route: in mono, as they are typed */
export function OpLine({ method, path, breaks = false }: { method: string; path: string; breaks?: boolean }) {
  return (
    <code className="api-op-line">
      <span className="api-method">{method.toUpperCase()}</span>{' '}
      {breaks ? (
        // in the narrow list beside the routes a long path may wrap, and only after a slash
        <span className="api-path">
          {path.split('/').map((part, i) => (
            <Fragment key={i}>
              {i > 1 ? (
                <>
                  /<wbr />
                </>
              ) : i === 1 ? (
                '/'
              ) : null}
              {part}
            </Fragment>
          ))}
        </span>
      ) : (
        path
      )}
    </code>
  );
}

/**
 * One tag of the OpenAPI document: its routes in the document's order, each with its parameters,
 * its bodies folded until asked for and a curl example; then every schema their fields name, once,
 * so a shape many routes share is drawn a single time.
 */
export function TagPage({ locale, slug }: { locale: Locale; slug: string }) {
  const t = dictionary(locale);
  const c = apiCopy(locale);
  const tag = apiTag(slug);
  const named = new Set<string>();
  const routes = tag.operations.map((op) => ({ op, html: operationHtml(op, c.tag, named) }));
  const schemas = schemasHtml(named, components(), c.tag);
  const codeLabels = { copy: t.hero.copy, copied: t.hero.copied, failed: t.hero.copyFailed, copyCode: c.tag.copyExample };
  return (
    <article className="page api-page">
      <JsonLd data={tagBreadcrumbs(locale, slug)} />
      <ApiFolds />
      <header className="page-head">
        <h1 lang="en">{tag.name}</h1>
        <Prose text={tag.description} lang="en" className="page-lead api-lead" />
        <p className="api-muted">{plural(c.index.routeCount, tag.operations.length, locale)}</p>
      </header>
      <ApiSearch labels={c.search} index={SEARCH_INDEX_PATH} base={localePath(locale, '/api/')} locale={locale} />
      <div className="api-layout">
        <aside className="api-aside">
          <a className="link api-all" href={localePath(locale, '/api/')}>
            {c.tag.allSections}
          </a>
          <nav aria-label={c.tag.routesTitle}>
            <ol className="api-toc">
              {tag.operations.map((op) => (
                <li key={op.anchor}>
                  <a href={`#${op.anchor}`}>
                    <OpLine method={op.method} path={op.path.replace(/^\/api/, '')} breaks />
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          <nav aria-label={c.index.sectionsTitle} className="api-tags-nav">
            <ol>
              {apiTags().map((other) => (
                <li key={other.slug}>
                  <a href={localePath(locale, tagPath(other.slug))} lang="en" aria-current={other.slug === slug ? 'page' : undefined}>
                    {other.name}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </aside>
        <div className="api-ops">
          {routes.map(({ op, html }) => (
            <section key={op.anchor} id={op.anchor} className="api-op" aria-labelledby={`${op.anchor}-title`}>
              <h2 id={`${op.anchor}-title`} className="api-op-title">
                <OpLine method={op.method} path={op.path} />
              </h2>
              <div className="api-op-body" dangerouslySetInnerHTML={{ __html: html }} />
              <h3>{c.tag.example}</h3>
              <CodeBlock code={curlExample(op)} lang="sh" labels={codeLabels} />
            </section>
          ))}
          {schemas && (
            <section className="api-schemas" aria-labelledby="schemas">
              <h2 id="schemas">{c.tag.schemasTitle}</h2>
              <p className="api-muted">{c.tag.schemasLead}</p>
              <div className="api-folds" dangerouslySetInnerHTML={{ __html: schemas }} />
            </section>
          )}
        </div>
      </div>
    </article>
  );
}

export const tagParams = () => apiTags().map((tag) => ({ tag: tag.slug }));
