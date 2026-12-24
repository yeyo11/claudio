import { ChangelogPage, changelogMetadata } from '@/changelog/ChangelogPage.tsx';

export const metadata = changelogMetadata('es');
export default function Page() {
  return <ChangelogPage locale="es" />;
}
