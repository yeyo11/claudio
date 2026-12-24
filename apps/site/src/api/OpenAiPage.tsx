import { CodeBlock } from '@/content/CodeBlock.tsx';
import { dictionary, type Locale, localePath, REPO_URL } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { apiCopy } from './copy.ts';
import { inline } from './Inline.tsx';
import { usingItBlocks } from './openai-doc.ts';
import { OpLine } from './TagPage.tsx';
import { allOperations, tagPath, tagSlug } from './spec.ts';
import './api.css';

/** Accepted and named in `x-claudio-ignored`, as the document lists them */
const IGNORED = {
  chat: ['max_tokens', 'max_completion_tokens', 'temperature', 'top_p', 'stop', 'logprobs', 'top_logprobs', 'seed', 'frequency_penalty', 'presence_penalty', 'logit_bias', 'service_tier', 'store', 'metadata', 'prediction'],
  responses: ['max_output_tokens', 'max_tool_calls', 'temperature', 'top_p', 'top_logprobs', 'service_tier', 'truncation: "auto"', 'include', 'safety_identifier', 'prompt_cache_*', 'context_management', 'moderation', 'access_programs', 'text.verbosity', 'reasoning.summary'],
};

/**
 * The OpenAI-compatible surface, for people: the limit first, then the base URL, the routes, the
 * examples of docs/openai-compatible-api.md and what is supported, ignored and refused.
 */
export function OpenAiPage({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const c = apiCopy(locale).openai;
  const blocks = usingItBlocks();
  const leads = [c.curlLead, c.pythonLead, c.responsesLead, c.responsesCurlLead, c.roundTripLead];
  const routes = allOperations().filter((op) => op.path.startsWith('/api/v1/'));
  const reference = localePath(locale, tagPath(tagSlug('OpenAI-compatible')));
  const labels = { copy: t.hero.copy, copied: t.hero.copied, failed: t.hero.copyFailed, copyCode: t.shell.copyCode };
  const list = (items: string[]) => (
    <ul className="api-notes">
      {items.map((item, i) => (
        <li key={i}>{inline(item)}</li>
      ))}
    </ul>
  );
  const literals = (items: string[]) => (
    <p className="api-values">
      {items.map((item) => (
        <code key={item}>{item}</code>
      ))}
    </p>
  );
  return (
    <Page locale={locale} route="openai">
      <div className="api-page api-read api-openai">
        <aside className="callout api-limit" aria-labelledby="limit">
          <p className="callout-title" id="limit">
            {c.limitTitle}
          </p>
          {c.limit.map((para, i) => (
            <p key={i}>{inline(para)}</p>
          ))}
        </aside>

        <section className="api-section" aria-labelledby="base-url">
          <h2 id="base-url">{c.baseTitle}</h2>
          {c.base.map((para, i) => (
            <p key={i}>{inline(para)}</p>
          ))}
        </section>

        <section className="api-section" aria-labelledby="routes">
          <h2 id="routes">{c.routesTitle}</h2>
          <p>{inline(c.routesLead)}</p>
          <ul className="api-route-list">
            {routes.map((op) => (
              <li key={op.anchor}>
                <a href={`${reference}#${op.anchor}`}>
                  <OpLine method={op.method} path={op.path} />
                </a>
                <span lang="en">{op.summary}</span>
              </li>
            ))}
          </ul>
          <p>
            <a className="link" href={reference}>
              {c.reference}
            </a>
          </p>
        </section>

        <section className="api-section" aria-labelledby="using-it">
          <h2 id="using-it">{c.usingTitle}</h2>
          {blocks.map((block, i) => (
            <div key={i} className="api-example">
              <p>{inline(leads[i] ?? '')}</p>
              <CodeBlock code={block.code} lang={block.lang} labels={labels} />
            </div>
          ))}
        </section>

        <section className="api-section" aria-labelledby="supported">
          <h2 id="supported">{c.supportedTitle}</h2>
          <h3>{c.chatCompletions}</h3>
          {list(c.supported.chat)}
          <h3>{c.responsesApi}</h3>
          {list(c.supported.responses)}
        </section>

        <section className="api-section" aria-labelledby="ignored">
          <h2 id="ignored">{c.ignoredTitle}</h2>
          <p>{inline(c.ignoredLead)}</p>
          <h3>{c.chatCompletions}</h3>
          {literals(IGNORED.chat)}
          <h3>{c.responsesApi}</h3>
          {literals(IGNORED.responses)}
        </section>

        <section className="api-section" aria-labelledby="refused">
          <h2 id="refused">{c.refusedTitle}</h2>
          <p>{inline(c.refusedLead)}</p>
          <h3>{c.chatCompletions}</h3>
          {list(c.refused.chat)}
          <h3>{c.responsesApi}</h3>
          {list(c.refused.responses)}
        </section>

        <section className="api-section" aria-labelledby="headers">
          <h2 id="headers">{c.headersTitle}</h2>
          <p>{inline(c.headersLead)}</p>
          {(['in', 'out'] as const).map((dir) => (
            <div key={dir}>
              <h3>{dir === 'in' ? c.sent : c.received}</h3>
              <ul className="api-fields">
                {c.headers
                  .filter((h) => h.dir === dir)
                  .map((h) => (
                    <li key={h.name}>
                      <p>
                        <code>{h.name}</code>
                      </p>
                      <p>{inline(h.meaning)}</p>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
          <p>
            <a className="link" href={`${REPO_URL}/blob/main/docs/openai-compatible-api.md`}>
              {c.source}
            </a>
          </p>
        </section>
      </div>
    </Page>
  );
}
