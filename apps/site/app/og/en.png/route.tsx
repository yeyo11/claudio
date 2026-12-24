import { ogImage } from '@/seo/og-image.tsx';

// Drawn once at build time into out/og/en.png
export const dynamic = 'force-static';
export const GET = () => ogImage('en');
