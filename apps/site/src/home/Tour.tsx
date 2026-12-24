import { Chapters } from '@/features/Chapters.tsx';
import { clipFor, featuresCopy } from '@/features/copy.ts';
import { home as en } from '@/i18n/home.en.ts';
import { home as es } from '@/i18n/home.es.ts';
import type { Dictionary, Locale } from '@/i18n/index.ts';
import type { ClipId } from '@/media/manifest.ts';
import { routePath } from '@/shell/routes.ts';

type TourId = keyof typeof en.tourLinks;

/**
 * A few features, one chapter each, told as the features page tells them all: the screen beside the
 * chapters plays the recording of the one being read. A chapter's id is its theme's anchor on the
 * features page and its recording's id (test/features.test.ts holds both).
 */
export function Tour({ t, locale }: { t: Dictionary['tour']; locale: Locale }) {
  const links = locale === 'es' ? es : en;
  const page = routePath('features', locale);
  const chapters = t.chapters.map((chapter) => {
    const id = chapter.id as TourId & ClipId;
    return {
      id: chapter.id,
      title: chapter.title,
      text: chapter.text,
      points: chapter.points,
      ...clipFor(id, locale),
      links: [{ href: `${page}#${id}`, label: links.tourLinks[id] }],
    };
  });

  return (
    <section className="tour" id="features" aria-labelledby="tour-title">
      <header className="section-head">
        <h2 id="tour-title">{t.title}</h2>
        <p>{t.lead}</p>
      </header>
      <Chapters chapters={chapters} heading="h3" labels={featuresCopy(locale).clip} />
      <p className="install-more">
        <a href={page} className="link">
          {links.allFeatures}
        </a>
      </p>
    </section>
  );
}
