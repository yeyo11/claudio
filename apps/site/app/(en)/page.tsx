import { Home } from '@/home/Home.tsx';
import { JsonLd, softwareApplication } from '@/seo/jsonld.tsx';
import { metadata as seo } from '@/seo/metadata.ts';

export const metadata = seo('en', 'home');

export default function Page() {
  return (
    <>
      <JsonLd data={softwareApplication('en')} />
      <Home locale="en" />
    </>
  );
}
