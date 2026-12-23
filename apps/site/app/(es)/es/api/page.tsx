import { ApiIndex } from '@/api/ApiIndex.tsx';
import { metadata as seo } from '@/seo/metadata.ts';
export const metadata = seo('es', 'api');
export default function Page() { return <ApiIndex locale="es" />; }
