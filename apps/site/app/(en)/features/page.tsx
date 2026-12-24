import { metadata as seo } from '@/seo/metadata.ts';
import { FeaturesPage } from '@/features/FeaturesPage.tsx';
export const metadata = seo('en', 'features');
export default function Page() { return <FeaturesPage locale="en" />; }
