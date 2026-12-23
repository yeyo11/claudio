import { dictionary, type Locale, REPO_URL } from '@/i18n/index.ts';
import { readReleases } from '@/lib/changelog.ts';
import { Hero } from './Hero.tsx';
import { Install } from './Install.tsx';
import { Tour } from './Tour.tsx';

/** A release's day in the reader's language, from the ISO day the changelog carries */
const day = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

/** The home's sections. The top bar and the footer are the language's layout's (src/shell/Shell.tsx). */
export function Home({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const releases = readReleases()
    .filter((r) => r.features.length > 0)
    .slice(0, 3);
  const changelogUrl = `${REPO_URL}/blob/main/CHANGELOG.md`;

  return (
    <>
      <Hero t={t.hero} repoUrl={REPO_URL} />
      <section className="apart" id="apart" aria-labelledby="apart-title">
        <header className="section-head">
          <h2 id="apart-title">{t.apart.title}</h2>
          <p>{t.apart.lead}</p>
        </header>
        <dl className="apart-list">
          {t.apart.items.map((item) => (
            <div key={item.title} className="apart-item">
              <dt>{item.title}</dt>
              <dd>{item.text}</dd>
            </div>
          ))}
        </dl>
      </section>
      <Tour t={t.tour} />
      <Install t={t.install} hero={t.hero} />

      <section className="releases" id="releases" aria-labelledby="releases-title">
        <header className="section-head">
          <h2 id="releases-title">{t.releases.title}</h2>
          <p>{t.releases.lead}</p>
        </header>
        <ol className="release-list">
          {releases.map((release, i) => (
            <li key={release.version} className="release">
              <div className="release-when">
                <span className="release-version">{release.version}</span>
                <time dateTime={release.date}>{day(release.date, locale)}</time>
                {i === 0 && <span className="badge">{t.releases.latest}</span>}
              </div>
              {/* The changelog is written in English, whatever the page's language */}
              <ul lang="en">
                {release.features.slice(0, 5).map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
        <p className="install-more">
          <a href={changelogUrl} className="link">
            {t.releases.all}
          </a>
        </p>
      </section>

      <section className="closing" aria-labelledby="closing-title">
        <h2 id="closing-title">{t.closing.title}</h2>
        <p>{t.closing.text}</p>
        <div className="hero-actions">
          <a className="btn btn-primary" href={REPO_URL}>
            {t.closing.star}
          </a>
          <a className="btn btn-quiet" href={`${REPO_URL}/discussions`}>
            {t.closing.discuss}
          </a>
        </div>
      </section>
    </>
  );
}
