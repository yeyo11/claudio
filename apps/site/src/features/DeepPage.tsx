import type { FeaturesCopy } from '@/i18n/features.en.ts';
import type { Locale } from '@/i18n/index.ts';
import type { ClipId } from '@/media/manifest.ts';
import { Page } from '@/shell/Page.tsx';
import { routePath } from '@/shell/routes.ts';
import { Chapters } from './Chapters.tsx';
import { clipFor, featuresCopy } from './copy.ts';
import './features.css';

type Deep = FeaturesCopy['people'];

interface DeepPageProps {
  locale: Locale;
  route: 'people' | 'harnesses';
  /** The recording each step of "How it works" plays, in order */
  stepClips: readonly ClipId[];
  /** A link after the page's content besides the way back to every feature */
  extra?: { href: string; label: string };
}

/**
 * A feature told in depth: what it is, how it works in a few steps beside its recordings, what it
 * shares or writes and what it does not, and its limits. Accurate before impressive: every line is
 * in the feature's documents.
 */
export function DeepPage({ locale, route, stepClips, extra }: DeepPageProps) {
  const all = featuresCopy(locale);
  const t: Deep = all[route];
  const steps = t.how.steps.map((step, i) => ({ id: `step-${i + 1}`, title: step.title, text: step.text, points: [], ...clipFor(stepClips[i], locale) }));

  return (
    <Page locale={locale} route={route} lead={t.lead}>
      <div className="deep">
        <section className="deep-section" aria-labelledby="what">
          <h2 id="what">{t.what.title}</h2>
          {t.what.text.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </section>

        <section className="deep-section" aria-labelledby="how">
          <h2 id="how">{t.how.title}</h2>
          <Chapters chapters={steps} heading="h3" labels={all.clip} />
        </section>

        <section className="deep-section" aria-labelledby="shared">
          <h2 id="shared">{t.shared.title}</h2>
          <div className="deep-split">
            <div>
              <h3>{t.shared.sharedTitle}</h3>
              <ul className="deep-list">
                {t.shared.shared.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>{t.shared.notSharedTitle}</h3>
              <ul className="deep-list">
                {t.shared.notShared.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
          <p>{t.shared.written}</p>
        </section>

        <section className="deep-section" aria-labelledby="limits">
          <h2 id="limits">{t.limits.title}</h2>
          <dl className="deep-limits">
            {t.limits.items.map((item) => (
              <div key={item.term}>
                <dt>{item.term}</dt>
                <dd>{item.text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <p className="deep-next">
          <a className="btn btn-quiet" href={routePath('features', locale)}>
            {t.next}
          </a>
          {extra && (
            <a className="btn btn-quiet" href={extra.href}>
              {extra.label}
            </a>
          )}
        </p>
      </div>
    </Page>
  );
}
