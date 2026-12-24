import { metadata as seo } from '@/seo/metadata.ts';
import { HarnessesPage } from '@/shell/stubs/HarnessesPage.tsx';
export const metadata = seo('es', 'harnesses');
export default function Page() { return <HarnessesPage locale="es" />; }
