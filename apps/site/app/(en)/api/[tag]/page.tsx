import { tagMetadata } from '@/api/meta.ts';
import { TagPage, tagParams } from '@/api/TagPage.tsx';

type Props = { params: Promise<{ tag: string }> };

export const dynamicParams = false;
export const generateStaticParams = tagParams;
export const generateMetadata = async ({ params }: Props) => tagMetadata('en', (await params).tag);
export default async function Page({ params }: Props) { return <TagPage locale="en" slug={(await params).tag} />; }
