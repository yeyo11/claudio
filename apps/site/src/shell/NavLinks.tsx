'use client';

import { usePathname } from 'next/navigation';

export interface NavItem {
  href: string;
  label: string;
}

/**
 * Links that mark where the reader is: the page itself as `page`, the section it belongs to as
 * `true`. The address is known while the page is rendered at build time, so the mark is in the HTML.
 */
export function NavLinks({ items, home, list = false }: { items: NavItem[]; home: string; list?: boolean }) {
  const raw = usePathname() ?? '/';
  const pathname = raw.endsWith('/') ? raw : `${raw}/`;
  const links = items.map((item) => {
    const external = !item.href.startsWith('/');
    const current = external ? undefined : pathname === item.href ? 'page' : item.href !== home && pathname.startsWith(item.href) ? 'true' : undefined;
    const link = (
      <a key={item.href} href={item.href} aria-current={current}>
        {item.label}
      </a>
    );
    return list ? <li key={item.href}>{link}</li> : link;
  });
  return list ? <ul>{links}</ul> : links;
}
