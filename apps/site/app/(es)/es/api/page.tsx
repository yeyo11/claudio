import { metadata as seo } from '@/seo/metadata.ts';
import { ApiReference } from '@/shell/stubs/ApiReference.tsx';
export const metadata = seo('es', 'api');
export default function Page() { return <ApiReference locale="es" />; }
