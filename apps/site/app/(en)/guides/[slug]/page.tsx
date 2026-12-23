import { GuidePage, guideMetadata, guideParams } from '@/shell/stubs/GuidePage.tsx';

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => guideParams('en');
export const generateMetadata = async ({ params }: Props) => guideMetadata('en', (await params).slug);
export default async function Page({ params }: Props) { return <GuidePage locale="en" slug={(await params).slug} />; }
