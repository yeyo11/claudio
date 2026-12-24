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
 */
const HERO_SCRIPT = `(function(){try{var n=navigator,c=n.connection;if(c&&c.saveData)return;if(n.deviceMemory&&n.deviceMemory<4)return;var g=document.createElement('canvas').getContext('webgl2',{failIfMajorPerformanceCaveat:true});if(!g)return;var e=g.getExtension('WEBGL_debug_renderer_info'),r=e?String(g.getParameter(e.UNMASKED_RENDERER_WEBGL)):'';var l=g.getExtension('WEBGL_lose_context');if(l)l.loseContext();if(/swiftshader|llvmpipe|software|basic render/i.test(r))return;document.documentElement.dataset.hero='scene'}catch(_){}})()`;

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
