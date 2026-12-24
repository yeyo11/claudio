import { metadata as seo } from '@/seo/metadata.ts';
import { GuidesIndex } from '@/shell/stubs/GuidesIndex.tsx';
export const metadata = seo('es', 'guides');
export default function Page() { return <GuidesIndex locale="es" />; }
