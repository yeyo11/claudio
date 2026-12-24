import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { Chapters } from './Chapters.tsx';
import { featuresCopy, themeChapters } from './copy.ts';
import './features.css';

/** Every feature theme, each a chapter with its recording, after an index of them */
export function FeaturesPage({ locale }: { locale: Locale }) {
  const t = featuresCopy(locale);
  const chapters = themeChapters(locale);
  return (
    <Page locale={locale} route="features" lead={t.lead}>
      <nav className="feature-index" aria-labelledby="feature-index-title">
        <h2 id="feature-index-title">{t.index}</h2>
        <ol>
          {chapters.map((chapter) => (
            <li key={chapter.id}>
              <a href={`#${chapter.id}`}>{t.themes[chapter.id as keyof typeof t.themes].name}</a>
            </li>
          ))}
        </ol>
      </nav>
      <Chapters chapters={chapters} heading="h2" labels={t.clip} />
    </Page>
  );
}
