import { localePath, type Locale, REPO_URL, SITE_URL } from '@/i18n/index.ts';
import { releaseId } from './data.ts';
import { fill } from './format.ts';
import type { Entry, ReleaseEntry } from './parse.ts';
import { changelogText } from './text.ts';

export const FEED_PATH = '/changelog/feed.xml';

/** The feed's address in a language; the page links it and the metadata advertises it */
export const feedPath = (locale: Locale) => localePath(locale, FEED_PATH);
export const feedUrl = (locale: Locale) => `${SITE_URL}${feedPath(locale)}`;
export const releaseUrl = (locale: Locale, version: string) => `${SITE_URL}${localePath(locale, '/changelog/')}#${releaseId(version)}`;

const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** RFC 822, the date format RSS asks for, at the start of the release's day in UTC */
export const rfc822 = (iso: string) => new Date(`${iso}T00:00:00Z`).toUTCString();

function entryHtml(entry: Entry): string {
  const text = escapeXmlInHtml(entry.text);
  const scope = entry.scope ? `<code>${escapeXmlInHtml(entry.scope)}</code> ` : '';
  const ref = entry.pr !== undefined ? ` (<a href="${REPO_URL}/pull/${entry.pr}">#${entry.pr}</a>)` : entry.commit ? ` (<a href="${REPO_URL}/commit/${entry.commit}">${entry.commit.slice(0, 7)}</a>)` : '';
  return `<li>${scope}${text}${ref}</li>`;
}

/** Text that goes inside an HTML fragment, which is itself escaped once more as the item's description */
const escapeXmlInHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A release as the HTML a feed reader shows: its groups with their entries */
function releaseHtml(locale: Locale, release: ReleaseEntry): string {
  const t = changelogText(locale);
  return release.groups
    .map((group) => {
      const title = group.key === 'other' ? group.heading : t.groups[group.key];
      return `<h3>${escapeXmlInHtml(title)}</h3><ul>${group.entries.map(entryHtml).join('')}</ul>`;
    })
    .join('');
}

/**
 * The changelog as an RSS 2.0 feed, one item per release, newest first. Written at build time from
 * the same parse as the page, so the next release is in it as soon as the site is built again. The
 * dates are the releases' own, so the feed does not change between two builds of the same file.
 */
export function renderFeed(locale: Locale, releases: readonly ReleaseEntry[]): string {
  const t = changelogText(locale);
  const newest = releases[0];
  const items = releases
    .map((release) => {
      const link = releaseUrl(locale, release.version);
      return [
        '    <item>',
        `      <title>${escapeXml(fill(t.feed.item, { version: release.version }))}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="false">claudio-${escapeXml(release.version)}</guid>`,
        `      <pubDate>${rfc822(release.date)}</pubDate>`,
        `      <description>${escapeXml(releaseHtml(locale, release))}</description>`,
        '    </item>',
      ].join('\n');
    })
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${escapeXml(t.feed.title)}</title>`,
    `    <link>${escapeXml(`${SITE_URL}${localePath(locale, '/changelog/')}`)}</link>`,
    `    <description>${escapeXml(t.feed.description)}</description>`,
    `    <language>${locale}</language>`,
    ...(newest ? [`    <lastBuildDate>${rfc822(newest.date)}</lastBuildDate>`] : []),
    `    <atom:link href="${escapeXml(feedUrl(locale))}" rel="self" type="application/rss+xml"/>`,
    items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}
