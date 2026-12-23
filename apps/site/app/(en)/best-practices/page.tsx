import { metadata as seo } from '@/seo/metadata.ts';
import { BestPracticesPage } from '@/guides/BestPracticesPage.tsx';
export const metadata = seo('en', 'bestPractices');
export default function Page() { return <BestPracticesPage locale="en" />; }
