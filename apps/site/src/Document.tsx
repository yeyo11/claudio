import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@claudio/ui/styles/tokens.css';
import './styles/site.css';
import type { ReactNode } from 'react';
import type { Locale } from './i18n/index.ts';
import { THEME_SCRIPT } from './shell/theme.ts';

/** What every page of a language shares: the `lang`, the theme and the fonts */

/**
 * Whether the home's 3D scene may run, decided before the first paint so the hero never changes its
 * layout once it is on screen: `data-hero="scene"` on a machine with a real GPU, and nothing where
 * WebGL2 is missing, drawn in software (SwiftShader, llvmpipe), on a device short of memory or under
 * Save-Data. Without it the hero is flat, with its poster, which is also what a reader without
 * JavaScript gets.
 *
 * It runs on the home only: no other page has a scene to ask about. And where the hero is flat it
 * asks for the poster at once, in the reader's theme: the poster is the largest thing on that screen,
 * and an image the page finds only when it lays the hero out arrived two seconds late (Lighthouse,
 * phone profile). Under Save-Data the poster is left to load when the page reaches it.
 */
const HERO_SCRIPT = `(function(){var d=document,e=d.documentElement,n=navigator,c=n.connection,s=!!(c&&c.saveData);if(!/^\\/(?:[a-z]{2}\\/)?$/.test(location.pathname))return;function gpu(){try{if(s)return false;if(n.deviceMemory&&n.deviceMemory<4)return false;var g=d.createElement('canvas').getContext('webgl2',{failIfMajorPerformanceCaveat:true});if(!g)return false;var x=g.getExtension('WEBGL_debug_renderer_info'),r=x?String(g.getParameter(x.UNMASKED_RENDERER_WEBGL)):'';var l=g.getExtension('WEBGL_lose_context');if(l)l.loseContext();return !/swiftshader|llvmpipe|software|basic render/i.test(r)}catch(_){return false}}if(gpu()){e.dataset.hero='scene';return}if(s)return;try{var t=e.dataset.theme,light=t==='light'||(t==='system'&&matchMedia('(prefers-color-scheme: light)').matches),k=d.createElement('link');k.rel='preload';k.as='image';k.href='/media/hero-poster-'+(light?'light':'dark')+'.webp';k.fetchPriority='high';d.head.appendChild(k)}catch(_){}})()`;

export function Document({ locale, children }: { locale: Locale; children: ReactNode }) {
  return (
    // Dark is the site's theme unless the reader chooses another. The inline script applies a
    // stored choice before the first paint, which is why React must not mind the attribute changing
    <html lang={locale} data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: HERO_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
