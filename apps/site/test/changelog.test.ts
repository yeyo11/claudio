import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { renderFeed } from '../src/changelog/feed.ts';
import { formatHash, matches, parseHash } from '../src/changelog/hash.ts';
import { MAX_WEEKS, mondayOf, weeklyEntries } from '../src/changelog/histogram.ts';
import { parseChangelog, parseEntry } from '../src/changelog/parse.ts';
import { ensureBuilt, readOut, SITE, tags } from './helpers.ts';

/** release-please's own format, three releases: breaking, fixes only, and the first one's heading */
const FIXTURE = `# Changelog

## [0.3.0](https://github.com/acme/app/compare/v0.2.1...v0.3.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* drop the old page ([#334](https://github.com/acme/app/issues/334))
* the setting is renamed, with no migration

### Features

* a channel for each shared project ([#339](https://github.com/acme/app/issues/339)) ([1aae5b6](https://github.com/acme/app/commit/1aae5b6128e60a687117a8c4a4d2f49e170e29bd))
* drop the old page ([#334](https://github.com/acme/app/issues/334)) ([3bef4b7](https://github.com/acme/app/commit/3bef4b78eb6ff42e5a4b0ea8b196c3b434750fa4))


### Bug fixes

* **core:** a \`.claude\` folder that is a file no longer fails the tabs ([#342](https://github.com/acme/app/issues/342)) ([0837446](https://github.com/acme/app/commit/08374464a92ebadeeb97089a520f0d1bf8c7c6ce))

## [0.2.1](https://github.com/acme/app/compare/v0.2.0...v0.2.1) (2026-12-21)


### Bug fixes

* **mesh:** refuse a rule that asks for more approvals ([15d0b06](https://github.com/acme/app/commit/15d0b06aaf8610d122e097f33475131bdbac3561))
* **web:** name the person by their own name ([15d0b06](https://github.com/acme/app/commit/15d0b06aaf8610d122e097f33475131bdbac3561))

## 0.1.0 (2026-10-16)


### ⚠ BREAKING CHANGES

* Chat.claudioAssistant replaces agentryAssistant.

### Features

* **accounts:** an expired sign-in is a state of the account ([c3480b0](https://github.com/acme/app/commit/c3480b0e03f3314793f3a8baae557b2205f4b4ef))

### Documentation

* a line with no links at all

## Changelog

This file is maintained by release-please. Do not edit it by hand.

* not an entry of any release
`;

test('the parser reads a release with breaking changes, its groups and its entries', () => {
  const [release] = parseChangelog(FIXTURE);
  assert.ok(release);
  assert.equal(release.version, '0.3.0');
  assert.equal(release.date, '2026-12-23');
  assert.equal(release.compare, 'https://github.com/acme/app/compare/v0.2.1...v0.3.0');
  assert.equal(release.breaking, true);
  assert.deepEqual(
    release.groups.map((g) => [g.key, g.entries.length]),
    [
      ['breaking', 2],
      ['features', 2],
      ['fixes', 1],
    ],
  );
  const fix = release.groups[2]?.entries[0];
  assert.deepEqual(fix, { text: 'a `.claude` folder that is a file no longer fails the tabs', scope: 'core', pr: 342, commit: '0837446' });
  // The breaking notes repeat a commit listed under its own group, so they are not counted twice
  assert.equal(release.count, 3);
});

test('a release with only fixes has no breaking mark and one group', () => {
  const release = parseChangelog(FIXTURE)[1];
  assert.ok(release);
  assert.equal(release.version, '0.2.1');
  assert.equal(release.breaking, false);
  assert.deepEqual(
    release.groups.map((g) => g.key),
    ['fixes'],
  );
  assert.equal(release.count, 2);
  // Two commits of one pull request-less change share a hash, and each is still its own entry
  assert.deepEqual(
    release.groups[0]?.entries.map((e) => e.commit),
    ['15d0b06', '15d0b06'],
  );
});

test("the first release's heading has no compare link, and the file's closing note is no release", () => {
  const releases = parseChangelog(FIXTURE);
  assert.equal(releases.length, 3);
  const first = releases[2];
  assert.ok(first);
  assert.equal(first.version, '0.1.0');
  assert.equal(first.date, '2026-10-16');
  assert.equal(first.compare, undefined);
  assert.equal(first.breaking, true);
  assert.deepEqual(
    first.groups.map((g) => [g.key, g.entries.length]),
    [
      ['breaking', 1],
      ['features', 1],
      ['docs', 1],
    ],
  );
  assert.equal(first.count, 2);
  assert.deepEqual(first.groups[2]?.entries[0], { text: 'a line with no links at all' });
});

test('an entry with a pull request and a commit, without a scope, keeps both', () => {
  assert.deepEqual(parseEntry('* a channel for each shared project ([#339](https://x/issues/339)) ([1aae5b6](https://x/commit/1aae5b6128e60a687117a8c4a4d2f49e170e29bd))'), { text: 'a channel for each shared project', pr: 339, commit: '1aae5b6' });
});

test('a heading is a release only when it is a version with a date', () => {
  assert.deepEqual(parseChangelog('## Unreleased\n\n### Features\n\n* a thing\n'), []);
});

test('the filters round-trip through the hash, and a release anchor is not a filter', () => {
  assert.deepEqual(parseHash('#group=fixes&q=mesh%20approval'), { group: 'fixes', query: 'mesh approval' });
  assert.deepEqual(parseHash('#q=%23342'), { group: 'all', query: '#342' });
  assert.equal(parseHash('#v0.24.0'), undefined);
  assert.equal(parseHash(''), undefined);
  assert.equal(formatHash({ group: 'all', query: '' }), '');
  assert.deepEqual(parseHash(`#${formatHash({ group: 'features', query: 'a b' })}`), { group: 'features', query: 'a b' });
  // An unknown group falls back to showing everything
  assert.equal(parseHash('#group=nonsense')?.group, 'all');
  assert.equal(matches('core a channel #339', 'CHANNEL core'), true);
  assert.equal(matches('core a channel #339', 'channel web'), false);
});

test('a release published later is in the page data and the feed with no other edit', () => {
  const next = `## [0.4.0](https://github.com/acme/app/compare/v0.3.0...v0.4.0) (2027-01-05)\n\n\n### Features\n\n* something new ([#400](https://github.com/acme/app/issues/400)) ([abcdef1](https://github.com/acme/app/commit/abcdef1))\n\n`;
  const releases = parseChangelog(next + FIXTURE.replace('# Changelog\n\n', ''));
  assert.equal(releases.length, 4);
  assert.equal(releases[0]?.version, '0.4.0');
  assert.ok(renderFeed('en', releases).includes('<title>Release 0.4.0</title>'));
  assert.ok(renderFeed('es', releases).includes('<title>Versión 0.4.0</title>'));
});

test('the histogram counts what the file holds, week by week', () => {
  const releases = parseChangelog(FIXTURE);
  const histogram = weeklyEntries(releases);
  assert.equal(histogram.releases, 3);
  assert.equal(histogram.entries, releases.reduce((sum, r) => sum + r.count, 0));
  // Every week between the first release and the last is a bar, with zeros where nothing shipped
  assert.equal(histogram.weeks[0]?.start, '2026-10-12');
  assert.equal(histogram.weeks.at(-1)?.start, '2026-12-21');
  assert.equal(histogram.weeks.length, 11);
  assert.equal(histogram.weeks.reduce((sum, w) => sum + w.entries, 0), histogram.entries);
  // 0.2.1 (a Monday) and 0.3.0 (the Wednesday after) share the last week: 2 + 3 entries
  assert.equal(histogram.max, 5);
  assert.deepEqual(histogram.weeks.at(-1)?.releases.map((r) => r.version), ['0.3.0', '0.2.1']);
  assert.equal(histogram.from, '2026-10-16');
  assert.equal(histogram.to, '2026-12-23');
});

test('the histogram stops at a year and weeks start on Monday', () => {
  assert.equal(mondayOf('2026-12-21'), '2026-12-21');
  assert.equal(mondayOf('2026-12-27'), '2026-12-21');
  assert.equal(mondayOf('2026-12-28'), '2026-12-28');
  const old = `## 0.1.0 (2025-01-06)\n\n### Features\n\n* an old one ([abcdef1](https://x/commit/abcdef1))\n\n## [0.2.0](https://x/compare/a...b) (2026-12-23)\n\n### Features\n\n* a new one ([abcdef2](https://x/commit/abcdef2))\n`;
  const histogram = weeklyEntries(parseChangelog(old));
  assert.equal(histogram.weeks.length, MAX_WEEKS);
  // The release before the window is not counted, so the numbers beside the drawing add up to its bars
  assert.equal(histogram.releases, 1);
  assert.equal(histogram.entries, 1);
  assert.deepEqual(weeklyEntries([]).weeks, []);
});

// What the build wrote, from the repository's real CHANGELOG.md
const changelog = readFileSync(join(SITE, '..', '..', 'CHANGELOG.md'), 'utf8');
const versionHeadings = changelog.split('\n').filter((line) => /^## (?:\[\d+\.\d+\.\d+|\d+\.\d+\.\d+ \()/.test(line));

/** Whether an XML document is well formed: balanced tags, escaped text, one root */
function wellFormed(xml: string): string[] {
  const problems: string[] = [];
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '').replace(/<!--[\s\S]*?-->/g, '');
  const stack: string[] = [];
  let roots = 0;
  let last = 0;
  const text = (chunk: string) => {
    if (/<|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(chunk)) problems.push(`bad text: ${chunk.slice(0, 40)}`);
    if (stack.length === 0 && chunk.trim()) problems.push('text outside the root');
  };
  for (const match of body.matchAll(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g)) {
    text(body.slice(last, match.index));
    last = match.index + match[0].length;
    const [, closing, name = '', , selfClosing] = match;
    if (closing) {
      if (stack.pop() !== name) problems.push(`</${name}> closes the wrong element`);
    } else if (!selfClosing) {
      if (stack.length === 0) roots += 1;
      stack.push(name);
    } else if (stack.length === 0) {
      roots += 1;
    }
  }
  text(body.slice(last));
  if (stack.length > 0) problems.push(`unclosed: ${stack.join(', ')}`);
  if (roots !== 1) problems.push(`${roots} root elements`);
  return problems;
}

before(ensureBuilt);

for (const [locale, prefix] of [
  ['en', ''],
  ['es', 'es/'],
] as const) {
  test(`${locale}: the page lists one entry per version heading of CHANGELOG.md, each with its anchor`, () => {
    assert.ok(versionHeadings.length > 30, 'the repository changelog should have its releases');
    const html = readOut(`${prefix}changelog/index.html`);
    const articles = [...html.matchAll(/<article\b[^>]*\bdata-cl-release[^>]*>/g)];
    assert.equal(articles.length, versionHeadings.length);
    const ids = articles.map((a) => /\bid="(v[^"]+)"/.exec(a[0])?.[1]);
    const versions = versionHeadings.map((line) => `v${/(\d+\.\d+\.\d+)/.exec(line)?.[1]}`);
    assert.deepEqual(ids, versions);
    // The newest is first, as the file lists them
    assert.equal(ids[0], versions[0]);
  });

  test(`${locale}: the entries are marked as English, and each links its pull request by number`, () => {
    const html = readOut(`${prefix}changelog/index.html`);
    assert.ok(/class="cl-text" lang="en"/.test(html));
    assert.ok(/href="https:\/\/github\.com\/yeyo11\/claudio\/pull\/\d+"/.test(html));
    // A release with breaking changes carries the word
    assert.ok(/class="cl-breaking"/.test(html));
    // The year's chart has its text summary and its table alternative
    assert.ok(/<svg[^>]*role="img"/.test(html));
    assert.ok(/<details class="hist-table"/.test(html));
  });

  test(`${locale}: the feed is well-formed XML with one item per release, and the page links it`, () => {
    const xml = readOut(`${prefix}changelog/feed.xml`);
    assert.deepEqual(wellFormed(xml), []);
    assert.equal((xml.match(/<item>/g) ?? []).length, versionHeadings.length);
    assert.equal((xml.match(/<guid /g) ?? []).length, versionHeadings.length);
    const first = /(\d+\.\d+\.\d+)/.exec(versionHeadings[0] ?? '')?.[1];
    assert.ok(xml.includes(`/changelog/#v${first}</link>`));

    const html = readOut(`${prefix}changelog/index.html`);
    const alternate = tags(html, 'link').find((l) => l.rel === 'alternate' && l.type === 'application/rss+xml');
    assert.ok(alternate, 'a <link rel="alternate"> for the feed');
    assert.ok(alternate.href?.endsWith(`/${prefix}changelog/feed.xml`));
    assert.ok(tags(html, 'a').some((a) => a.href === `/${prefix}changelog/feed.xml`));
  });
}
