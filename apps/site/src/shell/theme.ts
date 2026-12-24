/**
 * The reader's theme. Dark unless they pick another; `system` follows the device only when they pick
 * it. tokens.css already answers `data-theme="system"` with the device's preference, so the choice is
 * written to the attribute as it is and no script has to listen for the device changing.
 */
export const THEMES = ['dark', 'light', 'system'] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_KEY = 'claudio-site-theme';

/**
 * Runs in <head> before the body is painted, so a stored light theme never flashes dark first. It
 * also marks that scripts run (`data-js`), which the hero's poster waits on.
 */
export const THEME_SCRIPT = `(function(d){d.dataset.js='';try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(t==='light'||t==='system')d.dataset.theme=t}catch(e){}})(document.documentElement)`;
