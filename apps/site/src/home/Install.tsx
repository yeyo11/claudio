'use client';

import { useId, useState } from 'react';
import type { Dictionary } from '@/i18n/index.ts';
import { APT_PAGE, INSTALL_COMMANDS } from '@/lib/install.ts';
import { CopyButton } from '@/lib/CopyButton.tsx';

/** The install block: a tab per way, and `more`, the install page with every other way */
export function Install({ t, hero, more }: { t: Dictionary['install']; hero: Dictionary['hero']; more: string }) {
  const [active, setActive] = useState(t.tabs[0]?.id ?? 'script');
  const id = useId();

  return (
    <section className="install" id="install" aria-labelledby="install-title">
      <header className="section-head">
        <h2 id="install-title">{t.title}</h2>
        <p>{t.lead}</p>
      </header>

      <div className="terminal">
        <div
          className="terminal-tabs"
          role="tablist"
          aria-label={t.title}
          onKeyDown={(event) => {
            // the keys of a tab list: the arrows move one tab and wrap, Home and End go to the ends
            const index = t.tabs.findIndex((x) => x.id === active);
            const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: t.tabs.length - 1 };
            const to = moves[event.key];
            if (to === undefined) return;
            event.preventDefault();
            const next = t.tabs[(to + t.tabs.length) % t.tabs.length];
            if (!next) return;
            setActive(next.id);
            document.getElementById(`${id}-${next.id}`)?.focus();
          }}
        >
          {t.tabs.map((x) => (
            <button
              key={x.id}
              id={`${id}-${x.id}`}
              type="button"
              role="tab"
              aria-selected={x.id === active}
              aria-controls={`${id}-${x.id}-panel`}
              tabIndex={x.id === active ? 0 : -1}
              onClick={() => setActive(x.id)}
            >
              {x.label}
            </button>
          ))}
        </div>
        {/* Every way's panel is drawn in one grid cell and only the chosen one is shown, so the block
            is as tall as its tallest way and changing tab never moves the page under it */}
        <div className="terminal-panels">
          {t.tabs.map((x) => {
            const command = INSTALL_COMMANDS[x.id] ?? '';
            const on = x.id === active;
            return (
              <div key={x.id} className="terminal-panel" id={`${id}-${x.id}-panel`} role="tabpanel" aria-labelledby={`${id}-${x.id}`} data-active={on || undefined} inert={!on}>
                <div className="terminal-body">
                  {/* a long command scrolls sideways, so a keyboard reaches it as it reaches a guide's code */}
                  <pre tabIndex={on ? 0 : -1} role="group" aria-label={`${t.commandLabel}: ${x.label}`}>
                    <code>{command}</code>
                  </pre>
                  <CopyButton text={command} label={hero.copyLabel} copy={hero.copy} copied={hero.copied} failed={hero.copyFailed} />
                </div>
                <p className="terminal-note">
                  {x.note}{' '}
                  {x.id === 'apt' && (
                    <a href={APT_PAGE} className="link">
                      {APT_PAGE.replace('https://', '')}
                    </a>
                  )}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      <p className="install-more">
        <a href={more} className="link">
          {t.more}
        </a>
      </p>
    </section>
  );
}
