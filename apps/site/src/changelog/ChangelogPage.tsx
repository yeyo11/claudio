import type { Metadata } from 'next';
import { type Locale } from '@/i18n/index.ts';
import { metadata as seo } from '@/seo/metadata.ts';
import { Page } from '@/shell/Page.tsx';
import './changelog.css';
import { readChangelog } from './data.ts';
import { feedPath, feedUrl } from './feed.ts';
import { Filters, type Totals } from './Filters.tsx';
import { weeklyEntries } from './histogram.ts';
import { Histogram } from './Histogram.tsx';
import { Releases } from './Releases.tsx';
import { changelogText } from './text.ts';

/** The page's metadata: the shell's, and the feed advertised as an alternate for readers and crawlers */
export function changelogMetadata(locale: Locale): Metadata {
  const base = seo(locale, 'changelog');
  return { ...base, alternates: { ...base.alternates, types: { 'application/rss+xml': feedUrl(locale) } } };
}

/**
 * Every release of CHANGELOG.md, newest first: the year as a histogram, the filters, and one entry
 * per release. Nothing about a version is written here: a release published tomorrow appears on the
 * next build.
 */
export function ChangelogPage({ locale }: { locale: Locale }) {
  const t = changelogText(locale);
  const releases = readChangelog();
  const inGroup = (key: string) => releases.reduce((sum, r) => sum + (r.groups.find((g) => g.key === key)?.entries.length ?? 0), 0);
  const totals: Totals = {
    all: releases.reduce((sum, r) => sum + r.count, 0),
    features: inGroup('features'),
    fixes: inGroup('fixes'),
    releases: releases.length,
  };

  return (
    <Page locale={locale} route="changelog">
      <p className="cl-meta">
        <a className="link" href={feedPath(locale)} type="application/rss+xml">
          {t.feed.link}
        </a>
        {locale !== 'en' && <span lang={locale}> {t.release.entriesNote}</span>}
      </p>
      <Histogram locale={locale} data={weeklyEntries(releases)} />
      <Filters locale={locale} t={{ filters: t.filters, count: t.count }} totals={totals} />
      <Releases locale={locale} releases={releases} />
    </Page>
  );
}
