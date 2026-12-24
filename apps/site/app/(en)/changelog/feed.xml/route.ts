import { readChangelog } from '@/changelog/data.ts';
import { renderFeed } from '@/changelog/feed.ts';

// Written once at build time into out/changelog/feed.xml
export const dynamic = 'force-static';

export const GET = () => new Response(renderFeed('en', readChangelog()), { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
