import { metadata as seo } from '@/seo/metadata.ts';
import { BestPracticesPage } from '@/guides/BestPracticesPage.tsx';
export const metadata = seo('es', 'bestPractices');
export default function Page() { return <BestPracticesPage locale="es" />; }
