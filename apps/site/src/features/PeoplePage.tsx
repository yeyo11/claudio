import type { Locale } from '@/i18n/index.ts';
import { DeepPage } from './DeepPage.tsx';

/** People and shared projects, from docs/people.md and the mesh documents it links */
export function PeoplePage({ locale }: { locale: Locale }) {
  return <DeepPage locale={locale} route="people" stepClips={['people', 'people', 'people', 'people', 'devices']} />;
}
