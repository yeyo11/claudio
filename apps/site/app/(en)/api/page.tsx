import { metadata as seo } from '@/seo/metadata.ts';
import { ApiReference } from '@/shell/stubs/ApiReference.tsx';
export const metadata = seo('en', 'api');
export default function Page() { return <ApiReference locale="en" />; }
