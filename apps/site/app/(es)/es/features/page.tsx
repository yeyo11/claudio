import { metadata as seo } from '@/seo/metadata.ts';
import { FeaturesPage } from '@/features/FeaturesPage.tsx';
export const metadata = seo('es', 'features');
export default function Page() { return <FeaturesPage locale="es" />; }
