import { listGuides } from '@/content/guides.ts';
import type { Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { routePath } from '@/shell/routes.ts';
import { Slot } from '@/shell/Slot.tsx';

/** Stand-in for task `guides`'s index (apps/site/src/guides/): the guides as links, so every one is reachable. */
export function GuidesIndex({ locale }: { locale: Locale }) {
  return (
    <Page locale={locale} route="guides">
      <ul className="guide-list">
        {listGuides(locale).map((g) => (
          <li key={g.slug}>
            <a href={routePath('guide', locale, g.slug)} className="link">
              {g.title}
            </a>
            <p>{g.description}</p>
          </li>
        ))}
      </ul>
      <Slot locale={locale} owner="guides" />
    </Page>
  );
}
