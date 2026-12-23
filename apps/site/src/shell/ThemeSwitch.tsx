'use client';

import { useEffect, useState } from 'react';
import { type Theme, THEME_KEY, THEMES } from './theme.ts';

const stored = (): Theme => {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'system' ? value : 'dark';
  } catch {
    return 'dark';
  }
};

/** Dark, light or the device's: three pressed-or-not buttons, the choice kept for the next visit */
export function ThemeSwitch({ label, names }: { label: string; names: Record<Theme, string> }) {
  const [theme, setTheme] = useState<Theme>('dark');

  // The script in <head> already applied the stored choice; this only shows which one it was
  useEffect(() => setTheme(stored()), []);

  const choose = (next: Theme) => {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      if (next === 'dark') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage refused (a private window): the choice lasts for this page only
    }
  };

  return (
    <div className="switch" role="group" aria-label={label}>
      {THEMES.map((t) => (
        <button key={t} type="button" aria-pressed={theme === t} onClick={() => choose(t)}>
          {names[t]}
        </button>
      ))}
    </div>
  );
}
