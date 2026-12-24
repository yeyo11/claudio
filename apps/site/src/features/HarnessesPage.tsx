import type { Locale } from '@/i18n/index.ts';
import { featuresCopy } from './copy.ts';
import { DeepPage } from './DeepPage.tsx';

/** The library Claudio starts with (packages/core/src/harnesses/libraries.ts) */
export const PUBLIC_LIBRARY = 'https://github.com/yeyo11/harnessed-library';

/** Harnesses, from docs/harnesses.md */
export function HarnessesPage({ locale }: { locale: Locale }) {
  return (
    <DeepPage
      locale={locale}
      route="harnesses"
      stepClips={['harnesses', 'harnesses', 'harnesses', 'harnesses', 'harnesses']}
      extra={{ href: PUBLIC_LIBRARY, label: featuresCopy(locale).harnesses.library }}
    />
  );
}
