/**
 * CHANGELOG.md is release-please's: it writes one `## [x.y.z](compare-url) (date)` heading per
 * release (the first one, `## 0.1.0 (date)`, has no link), `###` groups under it, and one
 * `* [**scope:** ]text ([#pr](url)) ([sha](url))` line per commit. This reads exactly that and
 * nothing else, so a release published tomorrow shows up on the next build with no hand edit.
 */

/** The groups the file is known to use, in the order the page shows them; any other heading keeps its own words */
export type GroupKey = 'breaking' | 'features' | 'fixes' | 'performance' | 'refactoring' | 'docs' | 'build' | 'other';

export interface Entry {
  /** What the commit says, without its scope, links or the bold around the scope */
  text: string;
  /** `core`, `web`…: the commit's scope, when it has one */
  scope?: string;
  /** The pull request's number; an entry from a direct commit has none */
  pr?: number;
  /** The commit's short hash, which links the entries that have no pull request */
  commit?: string;
}

export interface Group {
  key: GroupKey;
  /** The heading as the file writes it: the label of a group this site has no translation for */
  heading: string;
  entries: Entry[];
}

export interface ReleaseEntry {
  version: string;
  /** ISO day, as release-please writes it */
  date: string;
  /** The compare link of the heading, when it has one */
  compare?: string;
  breaking: boolean;
  groups: Group[];
  /** Every entry of the release but the breaking notes, which repeat a commit listed under its own group */
  count: number;
}

/** `## [0.24.0](compare-url) (2026-12-23)` and `## 0.1.0 (2026-10-16)` */
const HEADING = /^## (?:\[(\d+\.\d+\.\d+[\w.-]*)\]\(([^)]*)\)|(\d+\.\d+\.\d+[\w.-]*)) \((\d{4}-\d{2}-\d{2})\)\s*$/;

const GROUP_KEYS: [RegExp, GroupKey][] = [
  [/breaking/i, 'breaking'],
  [/^features?$/i, 'features'],
  [/^bug fixes$/i, 'fixes'],
  [/^performance/i, 'performance'],
  [/^refactor/i, 'refactoring'],
  [/^documentation$/i, 'docs'],
  [/^build/i, 'build'],
];

export function groupKey(heading: string): GroupKey {
  return GROUP_KEYS.find(([pattern]) => pattern.test(heading))?.[1] ?? 'other';
}

/** `* **core:** text ([#344](…)) ([8dbef80](…))` → its parts */
export function parseEntry(line: string): Entry {
  let rest = line.replace(/^[*-]\s+/, '').trim();
  const scope = /^\*\*([^*]+?):\*\*\s*/.exec(rest);
  if (scope) rest = rest.slice(scope[0].length);

  let pr: number | undefined;
  let commit: string | undefined;
  // The trailing `([ref](url))` links: the pull request's number and the commit's hash
  const trailing = /(?:\s*\(\[([^\]]+)\]\([^)]*\)\))+\s*$/.exec(rest);
  if (trailing) {
    for (const link of trailing[0].matchAll(/\(\[([^\]]+)\]\([^)]*\)\)/g)) {
      const ref = link[1] ?? '';
      const number = /^#(\d+)$/.exec(ref);
      if (number?.[1]) pr = Number(number[1]);
      else if (/^[0-9a-f]{7,40}$/.test(ref)) commit = ref;
    }
    rest = rest.slice(0, trailing.index).trim();
  }
  return { text: rest, ...(scope?.[1] ? { scope: scope[1] } : {}), ...(pr !== undefined ? { pr } : {}), ...(commit ? { commit } : {}) };
}

/** The releases of a CHANGELOG.md, newest first as the file lists them */
export function parseChangelog(text: string): ReleaseEntry[] {
  const releases: ReleaseEntry[] = [];
  let current: ReleaseEntry | undefined;
  let group: Group | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      const heading = HEADING.exec(line);
      const version = heading?.[1] ?? heading?.[3];
      // Any other `##` ends the release before it: the file's own closing note is not an entry
      current = undefined;
      group = undefined;
      if (heading && version && heading[4]) {
        current = { version, date: heading[4], ...(heading[2] ? { compare: heading[2] } : {}), breaking: false, groups: [], count: 0 };
        releases.push(current);
      }
      continue;
    }
    if (!current) continue;
    if (line.startsWith('### ')) {
      const title = line.slice(4).replace(/^⚠\s*/, '').trim();
      const key = groupKey(title);
      group = { key, heading: title, entries: [] };
      current.groups.push(group);
      if (key === 'breaking') current.breaking = true;
      continue;
    }
    if (group && /^[*-]\s+\S/.test(line)) {
      group.entries.push(parseEntry(line));
      if (group.key !== 'breaking') current.count += 1;
    }
  }
  return releases;
}
