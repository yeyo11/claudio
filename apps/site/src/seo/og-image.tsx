import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { dictionary, type Locale, SITE_URL } from '@/i18n/index.ts';
import { OG_SIZE } from './metadata.ts';

/**
 * The dark theme's colours, read from the tokens themselves: the picture is drawn by Satori, which
 * knows no CSS custom properties, and a copy of the values here would drift from the theme.
 */
function nightShift() {
  const css = readFileSync(join(process.cwd(), '..', '..', 'packages', 'ui', 'src', 'styles', 'tokens.css'), 'utf8');
  // The first :root block is the dark theme, the default one
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  const value = (name: string): string => {
    const found = new RegExp(`^\\s*--${name}:\\s*([^;]+);`, 'm').exec(root)?.[1]?.trim();
    if (!found) throw new Error(`tokens.css has no --${name} in its dark theme`);
    const ref = /^var\(--([\w-]+)\)$/.exec(found)?.[1];
    return ref ? value(ref) : found;
  };
  return { bg: value('bg'), text: value('text'), muted: value('text-muted'), accent: value('accent'), accent2: value('accent-2') };
}

/** The picture a link to the site shows: the logo, the headline and the address, in Night Shift */
export function ogImage(locale: Locale): ImageResponse {
  const t = dictionary(locale);
  const c = nightShift();
  const symbol = readFileSync(join(process.cwd(), 'public', 'brand', 'claudio-symbol.svg')).toString('base64');
  return new ImageResponse(
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: 80, background: c.bg, color: c.text }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <img src={`data:image/svg+xml;base64,${symbol}`} width={59} height={60} alt="" />
        <span style={{ fontSize: 44, letterSpacing: -1 }}>Claudio</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
        <span style={{ fontSize: 84, lineHeight: 1.04, letterSpacing: -3, maxWidth: 980 }}>{t.hero.title}</span>
        <span style={{ fontSize: 30, color: c.muted }}>{SITE_URL.replace('https://', '')}</span>
      </div>
      <div style={{ display: 'flex', height: 6, width: 240, borderRadius: 3, background: `linear-gradient(90deg, ${c.accent}, ${c.accent2})` }} />
    </div>,
    { ...OG_SIZE },
  );
}
