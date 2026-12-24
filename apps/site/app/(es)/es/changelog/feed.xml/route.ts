import { readChangelog } from '@/changelog/data.ts';
import { renderFeed } from '@/changelog/feed.ts';

// Written once at build time into out/es/changelog/feed.xml
export const dynamic = 'force-static';

export const GET = () => new Response(renderFeed('es', readChangelog()), { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
