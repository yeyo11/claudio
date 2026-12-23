import { dictionary, LANGUAGE_NAMES, LOCALES, type Locale, localePath, REPO_URL } from '@/i18n/index.ts';
import { readReleases } from '@/lib/changelog.ts';
import { Hero } from './Hero.tsx';
import { Install } from './Install.tsx';
import { Tour } from './Tour.tsx';

/** A release's day in the reader's language, from the ISO day the changelog carries */
const day = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

export function Home({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const releases = readReleases()
    .filter((r) => r.features.length > 0)
    .slice(0, 3);
  const changelogUrl = `${REPO_URL}/blob/main/CHANGELOG.md`;

  return (
    <>
      <a className="skip" href="#apart">
        {t.nav.skip}
      </a>
      <header className="nav">
        <a className="nav-brand" href={localePath(locale)} aria-label="Claudio">
          <img className="logo-dark" src="/brand/claudio-horizontal-dark.svg" alt="" width={129} height={30} />
          <img className="logo-light" src="/brand/claudio-horizontal-light.svg" alt="" width={129} height={30} />
        </a>
        <nav aria-label="Claudio">
          <a href="#features">{t.nav.features}</a>
          <a href={`${REPO_URL}/blob/main/docs/rest-api.md`}>{t.nav.api}</a>
          <a href={`${REPO_URL}/tree/main/docs`}>{t.nav.guides}</a>
          <a href="#releases">{t.nav.changelog}</a>
          <a href={REPO_URL}>{t.nav.github}</a>
        </nav>
        <div className="nav-end">
          <div className="lang" role="group" aria-label={t.nav.language}>
            {LOCALES.map((l) => (
              <a key={l} href={localePath(l)} hrefLang={l} lang={l} aria-current={l === locale ? 'true' : undefined} title={LANGUAGE_NAMES[l]}>
                {l.toUpperCase()}
              </a>
            ))}
          </div>
          <a className="btn btn-primary btn-small" href="#install">
            {t.nav.install}
          </a>
        </div>
      </header>

      <main>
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
      </main>

      <footer className="footer">
        <img src="/brand/claudio-symbol.svg" alt="" width={24} height={24} />
        <p>{t.footer.disclaimer}</p>
        <a href={`${REPO_URL}/blob/main/LICENSE`} className="link">
          {t.footer.licence}
        </a>
      </footer>
    </>
  );
}
