import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontMatter } from '@/content/frontmatter.ts';
import { GUIDES_DIR, type GuideMeta, listGuides } from '@/content/guides.ts';
import { type Locale, REPO_URL } from '@/i18n/index.ts';

/**
 * What the reader is doing, in the order the index shows it. A guide says its group in its front
 * matter (`group: work`); the shell's reader keeps only the fields every content file has, so the
 * group is read here.
 */
export const GROUPS = ['start', 'work', 'with-others', 'safe'] as const;
export type GroupId = (typeof GROUPS)[number];

/** The key of a group's copy in src/i18n/guides.*.ts */
export const GROUP_COPY = { start: 'start', work: 'work', 'with-others': 'withOthers', safe: 'safe' } as const satisfies Record<GroupId, string>;

export interface CatalogGuide extends GuideMeta {
  group: GroupId;
}

const isGroup = (value: string): value is GroupId => (GROUPS as readonly string[]).includes(value);

export function groupOf(locale: Locale, slug: string): GroupId {
  const where = `content/guides/${locale}/${slug}.md`;
  const { data } = parseFrontMatter(readFileSync(join(GUIDES_DIR, locale, `${slug}.md`), 'utf8'), where);
  const group = data.group ?? '';
  if (!isGroup(group)) throw new Error(`${where}: group must be one of ${GROUPS.join(', ')}, got "${group}"`);
  return group;
}

/**
 * A language's guides in reading order: by group, then by their own order. Previous and next follow
 * this order too, so a reader who goes guide by guide meets them as the index lists them.
 */
export function catalog(locale: Locale): CatalogGuide[] {
  return listGuides(locale)
    .map((meta) => ({ ...meta, group: groupOf(locale, meta.slug) }))
    .sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.order - b.order || a.slug.localeCompare(b.slug));
}

export function grouped(locale: Locale): { group: GroupId; guides: CatalogGuide[] }[] {
  const all = catalog(locale);
  return GROUPS.map((group) => ({ group, guides: all.filter((g) => g.group === group) })).filter((g) => g.guides.length > 0);
}

/** The guides before and after one, in reading order */
export function neighbours(locale: Locale, slug: string): { previous?: CatalogGuide; next?: CatalogGuide } {
  const all = catalog(locale);
  const at = all.findIndex((g) => g.slug === slug);
  if (at < 0) return {};
  return { previous: all[at - 1], next: all[at + 1] };
}

/** GitHub's editor on the guide's own file, so a correction is one pull request away */
export const editUrl = (locale: Locale, slug: string) => `${REPO_URL}/edit/main/apps/site/content/guides/${locale}/${slug}.md`;

/** A repository document on GitHub */
export const repoFileUrl = (path: string) => `${REPO_URL}/blob/main/${path}`;
