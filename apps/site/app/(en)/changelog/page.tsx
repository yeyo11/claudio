import { ChangelogPage, changelogMetadata } from '@/changelog/ChangelogPage.tsx';

export const metadata = changelogMetadata('en');
export default function Page() {
  return <ChangelogPage locale="en" />;
}
