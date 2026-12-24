// What the library page and the harness detail work out from the API's answers: the filters, the
// words about a version's wait, the permissions as rows, and the eval report's reading. Pure, so a
// test reads it without a page (test/harness-library.test.ts).
import type { HarnessApplication, HarnessCatalog, HarnessLibrary, HarnessPermissions, HarnessSummary, HarnessVersion, Project } from '@claudio/shared';
import { matchesText } from '../../lib/lists';

export const HARNESSES_PATH = '/harnesses';

/** A harness's own page: its library's namespace and its name, as the API's route names them */
export const harnessPath = (namespace: string, name: string): string => `${HARNESSES_PATH}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;

/** `public/react-vite` → its two halves; an id with no namespace is not one of ours */
export function splitHarnessId(id: string): { namespace: string; name: string } | null {
  const at = id.indexOf('/');
  if (at <= 0 || at === id.length - 1) return null;
  return { namespace: id.slice(0, at), name: id.slice(at + 1) };
}

/** A project's Harness tab (docs/plans/harnesses.md §10.3: `?view=harness` beside Resources) */
export const projectHarnessHref = (projectId: string): string => `/?project=${encodeURIComponent(projectId)}&view=harness`;

/** The library page's filters; an empty string is "all" */
export interface LibraryFilter {
  q: string;
  stack: string;
  /** A library's namespace */
  library: string;
}

export const NO_FILTER: LibraryFilter = { q: '', stack: '', library: '' };

export const isFiltered = (filter: LibraryFilter): boolean => filter.q.trim() !== '' || filter.stack !== '' || filter.library !== '';

/** Every stack tag the catalogue carries, one each, in the order a person scans: alphabetical, case aside */
export function stacksOf(harnesses: readonly HarnessSummary[]): string[] {
  const seen = new Map<string, string>();
  for (const harness of harnesses) for (const stack of harness.stacks) if (!seen.has(stack.toLowerCase())) seen.set(stack.toLowerCase(), stack);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function filterHarnesses(harnesses: readonly HarnessSummary[], filter: LibraryFilter): HarnessSummary[] {
  const stack = filter.stack.toLowerCase();
  return harnesses.filter(
    (harness) =>
      (stack === '' || harness.stacks.some((tag) => tag.toLowerCase() === stack)) &&
      (filter.library === '' || harness.namespace === filter.library) &&
      matchesText(filter.q, [harness.name, harness.id, harness.summary, ...harness.stacks, ...harness.maintainers]),
  );
}

/** `owner/repo` of a GitHub URL, the whole address for any other host: what a line about a library names */
export function libraryLabel(url: string): string {
  const github = /^(?:https?:\/\/|git@|ssh:\/\/git@)github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  return github?.[1] ?? url.replace(/^(?:https?|ssh|git):\/\//, '').replace(/\.git$/, '');
}

/** The newest version the person may apply today: `offered`, never one that waits or is revoked */
export const offeredVersion = (harness: Pick<HarnessSummary, 'versions' | 'latest'>): HarnessVersion | null =>
  harness.versions.find((version) => version.version === harness.latest && version.state === 'offered') ?? harness.versions.find((version) => version.state === 'offered') ?? null;

/** The version to show while every one of a harness's still waits: the newest (versions are newest first); null once one is offered */
export const waitingVersion = (harness: Pick<HarnessSummary, 'versions' | 'latest'>): HarnessVersion | null =>
  offeredVersion(harness) ? null : (harness.versions.find((version) => version.state === 'waiting') ?? null);

const DAY_MS = 86_400_000;

/** Whole days from `now` to `at`, rounded up so "offered in 1 day" is never "in 0 days"; null when it is past or unreadable */
export function daysUntil(at: string, now: number = Date.now()): number | null {
  const ms = Date.parse(at);
  if (Number.isNaN(ms) || ms <= now) return null;
  return Math.ceil((ms - now) / DAY_MS);
}

/** What a version's line says: when it is offered, or that it waits, or that it was revoked */
export type VersionWords =
  | { kind: 'offered'; publishedAt: string; offeredAt: string }
  | { kind: 'offered-at-once'; publishedAt: string }
  | { kind: 'waiting'; publishedAt: string; days: number }
  | { kind: 'revoked'; publishedAt: string; reason: string };

export function versionWords(version: HarnessVersion, now: number = Date.now()): VersionWords {
  if (version.state === 'revoked') return { kind: 'revoked', publishedAt: version.publishedAt, reason: version.revocation?.reason ?? '' };
  if (version.state === 'waiting') return { kind: 'waiting', publishedAt: version.publishedAt, days: daysUntil(version.offeredAt, now) ?? 1 };
  // A library with no wait offers a version the day it is published: "offered since" would repeat the date
  return Date.parse(version.offeredAt) - Date.parse(version.publishedAt) < DAY_MS
    ? { kind: 'offered-at-once', publishedAt: version.publishedAt }
    : { kind: 'offered', publishedAt: version.publishedAt, offeredAt: version.offeredAt };
}

/** Everything a harness declares it runs or touches, in the order of the risk it carries (docs/plans/harnesses.md §6.1) */
export type PermissionKind = 'hooks' | 'scripts' | 'create' | 'ci' | 'dependencies' | 'packageScripts' | 'settings' | 'allow' | 'network';

/** The kinds a harness actually declares, so a row never reads "0 hooks" */
export function declaredPermissions(permissions: HarnessPermissions): PermissionKind[] {
  const out: PermissionKind[] = [];
  if (permissions.hooks.length > 0) out.push('hooks');
  if (permissions.scripts.length > 0) out.push('scripts');
  if (permissions.create) out.push('create');
  if (permissions.ci.length > 0) out.push('ci');
  if (Object.values(permissions.dependencies).some((list) => list.length > 0)) out.push('dependencies');
  if (permissions.packageScripts.length > 0) out.push('packageScripts');
  if (permissions.settings.length > 0) out.push('settings');
  if (permissions.allow.length > 0) out.push('allow');
  if (permissions.network.length > 0) out.push('network');
  return out;
}

/** The dependencies flattened, `name@version` each, with the ecosystem they come from */
export const dependencyList = (permissions: HarnessPermissions): { ecosystem: string; spec: string }[] =>
  Object.entries(permissions.dependencies).flatMap(([ecosystem, specs]) => specs.map((spec) => ({ ecosystem, spec })));

/** An argv as the person would read it on a line; the engine never runs it through a shell, this is only for reading */
export const commandLine = (argv: readonly string[]): string => argv.map((part) => (/^[\w@%+=:,./{}-]+$/.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`)).join(' ');

// ---- The eval report -----------------------------------------------------------------------

/**
 * The measures a harness card can draw, and which way is better. A report names them by `id`; one
 * with another id is left out rather than guessed at.
 */
export const REPORT_METRICS = {
  resolved: { better: 'higher' },
  checks: { better: 'higher' },
  cost: { better: 'lower' },
  steps: { better: 'lower' },
} as const;

export type ReportMetricId = keyof typeof REPORT_METRICS;

/** `with` and `without` are the harness arm and the baseline, the same tasks and samples for both (docs/plans/harnesses.md §9) */
export interface ReportMetric {
  id: ReportMetricId;
  with: number;
  without: number;
  /** `resolved`: how many tasks there were */
  of: number | null;
  /** The spread two runs of one arm differ by; absent when the report has no estimate */
  noise: number | null;
}

export interface ReportView {
  tasks: number | null;
  samples: number | null;
  model: string | null;
  measuredAt: string | null;
  version: string | null;
  metrics: ReportMetric[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const isMetricId = (value: unknown): value is ReportMetricId => typeof value === 'string' && Object.hasOwn(REPORT_METRICS, value);

/**
 * Reads `evals/report.json` as the library committed it. Its shape belongs to the measuring
 * (docs/evals.md); this reads the part a card draws, `{ tasks, samples, model, measuredAt, metrics:
 * [{ id, with, without, of?, noise? }] }`, and returns null for a report with nothing it can draw, so
 * the page says so instead of showing an empty section.
 */
export function readReport(raw: Record<string, unknown> | null): ReportView | null {
  if (!raw || !Array.isArray(raw.metrics)) return null;
  const metrics: ReportMetric[] = [];
  for (const entry of raw.metrics as unknown[]) {
    if (!isRecord(entry) || !isMetricId(entry.id)) continue;
    const withHarness = num(entry.with);
    const without = num(entry.without);
    if (withHarness === null || without === null) continue;
    metrics.push({ id: entry.id, with: withHarness, without, of: num(entry.of), noise: num(entry.noise) });
  }
  if (metrics.length === 0) return null;
  return { tasks: num(raw.tasks), samples: num(raw.samples), model: str(raw.model), measuredAt: str(raw.measuredAt), version: str(raw.version), metrics };
}

export type Verdict = 'better' | 'worse' | 'none' | 'unknown';

/**
 * What the difference between the arms comes to. Under the noise it is "no measurable difference",
 * never a win (docs/plans/harnesses.md §9); a report with no noise estimate claims nothing either way.
 */
export function verdictOf(metric: ReportMetric): { verdict: Verdict; diff: number } {
  const diff = metric.with - metric.without;
  if (metric.noise === null) return { verdict: 'unknown', diff };
  if (Math.abs(diff) <= metric.noise) return { verdict: 'none', diff };
  const higherIsBetter = REPORT_METRICS[metric.id].better === 'higher';
  return { verdict: diff > 0 === higherIsBetter ? 'better' : 'worse', diff };
}

/** How much of its bar a value fills: both arms share one scale, so the bars compare */
export function barShares(metric: ReportMetric): { with: number; without: number } {
  const scale = metric.id === 'checks' ? 1 : metric.id === 'resolved' && metric.of ? metric.of : Math.max(metric.with, metric.without, Number.EPSILON);
  const share = (value: number) => Math.max(0, Math.min(100, Math.round((value / scale) * 100)));
  return { with: share(metric.with), without: share(metric.without) };
}

// ---- The catalogue's own state -------------------------------------------------------------

/** A library that answered with an error is listed, never silently missing */
export const unreadableLibraries = (catalog: HarnessCatalog): HarnessCatalog['libraries'] => catalog.libraries.filter((library) => library.error !== null);

/** Whether a harness comes from the public library: the one reviewed by the owner and maintainers */
export const isPublic = (namespace: string, libraries: readonly Pick<HarnessLibrary, 'namespace' | 'public'>[]): boolean => libraries.some((library) => library.namespace === namespace && library.public);

// ---- The libraries setting -----------------------------------------------------------------

export const DEFAULT_WAIT_DAYS = 7;
export const MAX_WAIT_DAYS = 365;

/** What the add form accepts: an address git can fetch, never one that starts with a dash or names a transport helper (`ext::`) */
export function libraryUrlProblem(url: string, existing: readonly Pick<HarnessLibrary, 'url'>[]): 'empty' | 'unsafe' | 'duplicate' | null {
  const value = url.trim();
  if (value === '') return 'empty';
  if (value.startsWith('-') || /^ext::/i.test(value) || /\s/.test(value)) return 'unsafe';
  if (existing.some((library) => library.url.toLowerCase() === value.toLowerCase())) return 'duplicate';
  return null;
}

// ---- Resources: which harness owns a file ---------------------------------------------------

/** The harness whose application wrote a file, and at which version */
export interface HarnessOwner {
  harness: string;
  version: string;
}

/** The repository's top level: the project's directory without the part below the checkout (`subdir`) */
export function repositoryRoot(project: Pick<Project, 'path' | 'repo'>): string {
  const subdir = project.repo?.subdir ?? '';
  return subdir === '' ? project.path : project.path.slice(0, Math.max(0, project.path.length - subdir.length)).replace(/\/+$/, '');
}

/**
 * The files each application owns, by repository-relative path. A seed is the team's from the first
 * write and a deleted file is gone, so neither carries the mark; where two applications claim a path
 * (the plan refuses that) the first stands.
 */
export function ownersByPath(applications: readonly HarnessApplication[]): ReadonlyMap<string, HarnessOwner> {
  const owners = new Map<string, HarnessOwner>();
  for (const application of applications) {
    for (const claim of application.claims) {
      if (claim.kind !== 'file' || claim.state === 'deleted' || owners.has(claim.path)) continue;
      owners.set(claim.path, { harness: application.harness, version: application.version });
    }
  }
  return owners;
}

/** `path` as the repository names it, or null for a file that is not under `root` */
export function relativeTo(root: string, path: string): string | null {
  const base = root.endsWith('/') ? root : `${root}/`;
  return path.startsWith(base) ? path.slice(base.length) : null;
}
