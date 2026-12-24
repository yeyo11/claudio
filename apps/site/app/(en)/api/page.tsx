import { ApiIndex } from '@/api/ApiIndex.tsx';
import { metadata as seo } from '@/seo/metadata.ts';
export const metadata = seo('en', 'api');
export default function Page() { return <ApiIndex locale="en" />; }
