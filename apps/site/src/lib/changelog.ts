import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capitalise } from './capitalise.ts';

export interface Release {
  version: string;
  /** ISO day, as release-please writes it */
  date: string;
  features: string[];
  fixes: number;
  breaking: boolean;
}

const HEADING = /^## \[?(\d+\.\d+\.\d+)\]?(?:\([^)]*\))? \((\d{4}-\d{2}-\d{2})\)/;

/** A changelog line without its issue and commit links, and without the scope's bold */
function plain(line: string): string {
  const words = line
    .replace(/^\* /, '')
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, '')
    // a link inside the words ("finishes [#214](…)") reads as its text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*\s*/g, '')
    .trim();
  // capitalised while its backticks still say where code starts
  return capitalise(words).replace(/`/g, '');
}

/**
 * The releases of the repository's CHANGELOG.md, newest first. The file is release-please's, so the
 * site never edits it: a release changes the site by being published.
 */
export function readReleases(): Release[] {
  const text = readFileSync(join(process.cwd(), '..', '..', 'CHANGELOG.md'), 'utf8');
  const releases: Release[] = [];
  let current: Release | undefined;
  let section = '';
  for (const line of text.split('\n')) {
    const heading = HEADING.exec(line);
    if (heading?.[1] && heading[2]) {
      current = { version: heading[1], date: heading[2], features: [], fixes: 0, breaking: false };
      releases.push(current);
      section = '';
      continue;
    }
    if (!current) continue;
    if (line.startsWith('### ')) {
      section = line.slice(4).toLowerCase();
      if (section.includes('breaking')) current.breaking = true;
      continue;
    }
    if (!line.startsWith('* ')) continue;
    if (section.startsWith('features')) current.features.push(plain(line));
    else if (section.startsWith('bug fixes')) current.fixes += 1;
  }
  return releases;
}
