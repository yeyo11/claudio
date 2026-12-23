import { metadata as seo } from '@/seo/metadata.ts';
import { InstallPage } from '@/shell/stubs/InstallPage.tsx';
export const metadata = seo('en', 'install');
export default function Page() { return <InstallPage locale="en" />; }
