import { discussionsOn } from '@/guides/discussions.ts';
import { dictionary, type Locale, localePath, REPO_URL } from '@/i18n/index.ts';
import { LanguageLinks } from './LanguageLinks.tsx';
import { type NavItem, NavLinks } from './NavLinks.tsx';
import { routeLabel, routePath, SITE_NAV, TOP_NAV } from './routes.ts';

const MENU_ID = 'site-menu';

/** The bar over every page: the logo, the sections, the language and Install, the one gradient button */
export async function TopBar({ locale, languagePaths }: { locale: Locale; languagePaths?: Record<Locale, string> }) {
  const t = dictionary(locale);
  const discussions = await discussionsOn();
  const home = localePath(locale);
  const sections: NavItem[] = [...TOP_NAV.map((key) => ({ href: routePath(key, locale), label: routeLabel(t, key) })), { href: REPO_URL, label: t.nav.github }];
  const everything: NavItem[] = [
    ...SITE_NAV.map((key) => ({ href: routePath(key, locale), label: routeLabel(t, key) })),
    { href: REPO_URL, label: t.nav.github },
    discussions ? { href: `${REPO_URL}/discussions`, label: t.shell.discussions } : { href: `${REPO_URL}/issues`, label: t.shell.issues },
  ];

  return (
    <header className="nav">
      <a className="nav-brand" href={home} aria-label="Claudio">
        <img className="logo-dark" src="/brand/claudio-horizontal-dark.svg" alt="" width={129} height={30} />
        <img className="logo-light" src="/brand/claudio-horizontal-light.svg" alt="" width={129} height={30} />
      </a>
      <nav aria-label={t.shell.sections}>
        <NavLinks items={sections} home={home} />
      </nav>
      <div className="nav-end">
        <LanguageLinks locale={locale} label={t.nav.language} paths={languagePaths} />
        <a className="btn btn-primary btn-small" href={routePath('install', locale)}>
          {t.nav.install}
        </a>
        {/* Under 60rem the sections fold into this sheet. A popover needs no script: the button
            opens it, Escape or a tap outside closes it. */}
        <button type="button" className="nav-menu" popoverTarget={MENU_ID} aria-label={t.shell.openMenu}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </div>
      <div id={MENU_ID} className="sheet" popover="auto" role="dialog" aria-label={t.shell.menu}>
        <div className="sheet-head">
          <span>{t.shell.menu}</span>
          <button type="button" className="sheet-close" popoverTarget={MENU_ID} popoverTargetAction="hide" aria-label={t.shell.closeMenu}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <nav aria-label={t.shell.site}>
          <NavLinks items={everything} home={home} list />
        </nav>
        <LanguageLinks locale={locale} label={t.nav.language} paths={languagePaths} className="lang sheet-lang" />
      </div>
    </header>
  );
}
