import { Fragment, type ReactNode } from 'react';
import { CodeBlock, type CodeLabels } from '@/content/CodeBlock.tsx';
import type { Heading } from '@/content/markdown.ts';
import { Toc } from '@/content/Toc.tsx';
import { installCopy as en } from '@/i18n/install.en.ts';
import { installCopy as es } from '@/i18n/install.es.ts';
import { dictionary, type Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { routePath } from '@/shell/routes.ts';
import type { InstallCopy } from './copy.ts';
import './install.css';
import { AFTER_DOCS, APT_FINGERPRINT, type Block, PREREQUISITE_BLOCKS, repoFile, WAYS, type Way } from './ways.ts';

const COPY: Record<Locale, InstallCopy> = { en, es };

/** The key's fingerprint as the repository's apt page prints it: groups of four */
const FINGERPRINT = (APT_FINGERPRINT.match(/.{4}/g) ?? []).join(' ');

/** A sentence with literals in backticks: those are what a machine reads, so they are drawn in mono */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) => (
        <Fragment key={i}>{i % 2 ? <code>{part}</code> : part}</Fragment>
      ))}
    </>
  );
}

function Blocks({ blocks, labels, captions }: { blocks: Block[]; labels: CodeLabels; captions?: Record<string, string> }) {
  return (
    <>
      {blocks.map((block) => {
        const caption = captions?.[block.id];
        return (
          <div className="install-block" key={block.id}>
            {caption && (
              <p>
                <Rich text={caption.replaceAll('{fingerprint}', `\`${FINGERPRINT}\``)} />
              </p>
            )}
            <CodeBlock code={block.code} lang={block.lang} labels={labels} />
          </div>
        );
      })}
    </>
  );
}

/** A repository document, as a link to it on GitHub: the path is a literal, so it is mono */
const DocLink = ({ path }: { path: string }) => (
  <a className="link" href={repoFile(path)}>
    <code className="path">{path}</code>
  </a>
);

function DocLinks({ paths, lead }: { paths: readonly string[]; lead: string }) {
  return (
    <p className="install-docs">
      {lead}{' '}
      {paths.map((path, i) => (
        <Fragment key={path}>
          {i > 0 && ', '}
          <DocLink path={path} />
        </Fragment>
      ))}
    </p>
  );
}

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="install-row">
      <dt>{title}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function WaySection({ way, copy, labels }: { way: Way; copy: InstallCopy; labels: CodeLabels }) {
  const words = copy.ways[way.id];
  return (
    <section className="install-way" id={way.id} aria-labelledby={`${way.id}-title`}>
      <h2 id={`${way.id}-title`}>{words.title}</h2>
      <p>
        <Rich text={words.intro} />
      </p>
      <Blocks blocks={way.install} labels={labels} captions={words.captions} />
      <dl className="install-rows">
        <Row title={copy.rows.runs}>
          <p>
            <Rich text={words.runs} />
          </p>
        </Row>
        <Row title={copy.rows.open}>
          <p>
            <Rich text={words.open} />
          </p>
          {way.open && <Blocks blocks={way.open} labels={labels} />}
        </Row>
        <Row title={copy.rows.update}>
          <p>
            <Rich text={words.update} />
          </p>
          {way.update && <Blocks blocks={way.update} labels={labels} />}
        </Row>
        <Row title={copy.rows.remove}>
          <p>
            <Rich text={words.remove} />
          </p>
          {way.remove && <Blocks blocks={way.remove} labels={labels} />}
        </Row>
      </dl>
      <DocLinks paths={[way.doc]} lead={`${copy.rows.details}:`} />
    </section>
  );
}

/**
 * The install page: what to have first, a chooser, one section per way the repository documents,
 * and what comes after. Every command is in `ways.ts`, where a test checks it against the files it
 * was copied from; the words are in `src/i18n/install.<locale>.ts`.
 */
export function InstallPage({ locale }: { locale: Locale }) {
  const copy = COPY[locale];
  const t = dictionary(locale);
  const labels: CodeLabels = { copy: t.hero.copy, copied: t.hero.copied, failed: t.hero.copyFailed, copyCode: t.shell.copyCode };

  const headings: Heading[] = [
    { id: 'need', text: copy.need.title, depth: 2 },
    ...WAYS.map((way): Heading => ({ id: way.id, text: copy.ways[way.id].title, depth: 2 })),
    { id: 'after', text: copy.after.title, depth: 2 },
  ];

  return (
    <Page locale={locale} route="install">
      <div className="guide install-page">
        <aside className="guide-aside install-aside">
          <Toc headings={headings} title={copy.toc} />
        </aside>

        <div className="prose install-body">
          <nav className="install-choose" aria-labelledby="choose-title">
            <h2 id="choose-title">{copy.choose.title}</h2>
            <ul>
              {copy.choose.items.map((item) => (
                <li key={item.way}>
                  <a href={`#${item.way}`}>
                    <span className="choose-label">{item.label}</span>
                    <span className="choose-text">{item.text}</span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <section className="install-way" id="need" aria-labelledby="need-title">
            <h2 id="need-title">{copy.need.title}</h2>
            <dl className="install-rows">
              {copy.need.items.map((item) => (
                <Row key={item.title} title={item.title}>
                  <p>
                    <Rich text={item.text} />
                  </p>
                </Row>
              ))}
            </dl>
            <div className="install-block">
              <p>
                <Rich text={copy.need.claudeCode} />
              </p>
              {PREREQUISITE_BLOCKS.map((block) => (
                <CodeBlock key={block.id} code={block.code} lang={block.lang} labels={labels} />
              ))}
            </div>
          </section>

          {WAYS.map((way) => (
            <WaySection key={way.id} way={way} copy={copy} labels={labels} />
          ))}

          <section className="install-way" id="after" aria-labelledby="after-title">
            <h2 id="after-title">{copy.after.title}</h2>
            {(['signin', 'token', 'phone'] as const).map((key) => (
              <div className="install-after" key={key}>
                <h3>{copy.after[key].title}</h3>
                {copy.after[key].paragraphs.map((paragraph) => (
                  <p key={paragraph}>
                    <Rich text={paragraph} />
                  </p>
                ))}
                <DocLinks paths={AFTER_DOCS[key]} lead={copy.after.docs} />
              </div>
            ))}
            <div className="install-after">
              <h3>{copy.after.next.title}</h3>
              <p>{copy.after.next.text}</p>
              <p className="install-next">
                <a className="link" href={routePath('guides', locale)}>
                  {copy.after.next.guides}
                </a>
                <a className="link" href={routePath('api', locale)}>
                  {copy.after.next.api}
                </a>
              </p>
            </div>
          </section>
        </div>
      </div>
    </Page>
  );
}
