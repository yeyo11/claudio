import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ReleaseEntry, parseChangelog } from './parse.ts';

/** The repository's CHANGELOG.md: the only place a version, a date or an entry is written */
export const CHANGELOG_PATH = join(process.cwd(), '..', '..', 'CHANGELOG.md');

/** Every release, newest first. Read at build time, so the next build carries the next release. */
export function readChangelog(): ReleaseEntry[] {
  return parseChangelog(readFileSync(CHANGELOG_PATH, 'utf8'));
}

/** A release's anchor on the page: `v0.24.0` */
export const releaseId = (version: string) => `v${version}`;
