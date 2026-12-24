import { InstallPage } from '@/install/InstallPage.tsx';
import { metadata as seo } from '@/seo/metadata.ts';

export const metadata = seo('en', 'install');
export default function Page() {
  return <InstallPage locale="en" />;
}
