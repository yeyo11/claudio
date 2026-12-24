import { GuidePage, guideMetadata, guideParams } from '@/shell/stubs/GuidePage.tsx';

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => guideParams('es');
export const generateMetadata = async ({ params }: Props) => guideMetadata('es', (await params).slug);
export default async function Page({ params }: Props) { return <GuidePage locale="es" slug={(await params).slug} />; }
