import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MarkdownDocument } from '@tanstack/markdown';
import { LOCALES, type Locale } from '@/i18n/index.ts';
import { parseFrontMatter } from './frontmatter.ts';
import { headingsOf, parseContent, type Heading } from './markdown.ts';

/** content/guides/<locale>/<slug>.md, read at build time: the site has no server to read them later */
export const GUIDES_DIR = join(process.cwd(), 'content', 'guides');

export interface GuideMeta {
  slug: string;
  locale: Locale;
  title: string;
  description: string;
  /** Where it goes in the list, lowest first */
  order: number;
  /** ISO day of its last real change */
  updated: string;
}

export interface Guide extends GuideMeta {
  doc: MarkdownDocument;
  headings: Heading[];
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function read(locale: Locale, slug: string): { meta: GuideMeta; body: string } {
  const file = join(GUIDES_DIR, locale, `${slug}.md`);
  const where = `content/guides/${locale}/${slug}.md`;
  const { data, body } = parseFrontMatter(readFileSync(file, 'utf8'), where);
  const missing = ['title', 'description', 'order', 'updated'].filter((k) => !data[k]);
  if (missing.length > 0) throw new Error(`${where}: the front matter lacks ${missing.join(', ')}`);
  const order = Number(data.order);
  if (!Number.isFinite(order)) throw new Error(`${where}: order must be a number, got ${data.order}`);
  if (!DAY.test(data.updated ?? '')) throw new Error(`${where}: updated must be a day as YYYY-MM-DD, got ${data.updated}`);
  return { meta: { slug, locale, title: data.title ?? '', description: data.description ?? '', order, updated: data.updated ?? '' }, body };
}

/** The guides written in a language, in their order */
export function listGuides(locale: Locale): GuideMeta[] {
  const dir = join(GUIDES_DIR, locale);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const slug = name.slice(0, -3);
      if (!SLUG.test(slug)) throw new Error(`content/guides/${locale}/${name}: a guide's file name is its address, in lowercase words joined by hyphens`);
      return read(locale, slug).meta;
    })
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

export function readGuide(locale: Locale, slug: string): Guide {
  const { meta, body } = read(locale, slug);
  const doc = parseContent(body);
  return { ...meta, doc, headings: headingsOf(doc) };
}

/** The languages a guide is written in, so its hreflang set names only pages that exist */
export const guideLocales = (slug: string): Locale[] => LOCALES.filter((l) => existsSync(join(GUIDES_DIR, l, `${slug}.md`)));
