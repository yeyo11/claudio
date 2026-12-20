import type { DeviceKind } from '@claudio/ui/components/marks';

/**
 * This device's kind, the only one the web knows: the desktop app draws a screen; the others have not
 * said (docs/me-page.md, Known gaps). The same rule as Tú's `selfKind`, kept here so the shell's
 * device pieces do not import a page.
 */
export function thisDeviceKind(): DeviceKind {
  return typeof window !== 'undefined' && window.claudioDesktop ? 'desktop' : 'unknown';
}
