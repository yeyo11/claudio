import { OpenAiPage } from '@/api/OpenAiPage.tsx';
import { metadata as seo } from '@/seo/metadata.ts';
export const metadata = seo('es', 'openai');
export default function Page() { return <OpenAiPage locale="es" />; }
