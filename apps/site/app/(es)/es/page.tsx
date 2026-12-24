import { Home } from '@/home/Home.tsx';
import { JsonLd, softwareApplication } from '@/seo/jsonld.tsx';
import { metadata as seo } from '@/seo/metadata.ts';

export const metadata = seo('es', 'home');

export default function Page() {
  return (
    <>
      <JsonLd data={softwareApplication('es')} />
      <Home locale="es" />
    </>
  );
}
