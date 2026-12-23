import { metadata as seo } from '@/seo/metadata.ts';
import { PeoplePage } from '@/shell/stubs/PeoplePage.tsx';
export const metadata = seo('en', 'people');
export default function Page() { return <PeoplePage locale="en" />; }
