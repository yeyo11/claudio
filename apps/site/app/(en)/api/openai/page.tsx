import { metadata as seo } from '@/seo/metadata.ts';
import { OpenAiPage } from '@/shell/stubs/OpenAiPage.tsx';
export const metadata = seo('en', 'openai');
export default function Page() { return <OpenAiPage locale="en" />; }
