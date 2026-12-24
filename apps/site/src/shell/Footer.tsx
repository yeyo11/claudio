import { discussionsOn } from '@/guides/discussions.ts';
import { dictionary, type Locale, localePath, REPO_URL } from '@/i18n/index.ts';
import { type NavItem, NavLinks } from './NavLinks.tsx';
import { routeLabel, routePath, SITE_NAV } from './routes.ts';
import { ThemeSwitch } from './ThemeSwitch.tsx';

/** Every page of the site, the theme, and the line that says Claudio is not Anthropic's */
export async function Footer({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const discussions = await discussionsOn();
  const links: NavItem[] = [
    ...SITE_NAV.map((key) => ({ href: routePath(key, locale), label: routeLabel(t, key) })),
    { href: REPO_URL, label: t.nav.github },
    discussions ? { href: `${REPO_URL}/discussions`, label: t.shell.discussions } : { href: `${REPO_URL}/issues`, label: t.shell.issues },
  ];
  return (
    <footer className="footer">
      <nav className="footer-nav" aria-label={t.shell.site}>
        <NavLinks items={links} home={localePath(locale)} list />
      </nav>
      <div className="footer-base">
        <img src="/brand/claudio-symbol.svg" alt="" width={24} height={24} />
        <p>{t.footer.disclaimer}</p>
        <ThemeSwitch label={t.shell.theme.label} names={{ dark: t.shell.theme.dark, light: t.shell.theme.light, system: t.shell.theme.system }} />
        <a href={`${REPO_URL}/blob/main/LICENSE`} className="link footer-licence">
          {t.footer.licence}
        </a>
      </div>
    </footer>
  );
}
