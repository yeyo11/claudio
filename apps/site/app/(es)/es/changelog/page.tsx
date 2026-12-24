import { metadata as seo } from '@/seo/metadata.ts';
import { ChangelogPage } from '@/shell/stubs/ChangelogPage.tsx';
export const metadata = seo('es', 'changelog');
export default function Page() { return <ChangelogPage locale="es" />; }
