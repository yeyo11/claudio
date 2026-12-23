import { intlLocale } from '@claudio/ui/i18n/language';
import type {
  HarnessApplication,
  HarnessApplicationState,
  HarnessClaimStatus,
  HarnessConsent,
  HarnessDeclinedItem,
  HarnessDeclinedRecord,
  HarnessExecutableItem,
  HarnessOp,
  HarnessPlan,
  HarnessPlanRequest,
  HarnessRecommendation,
  HarnessResolution,
  HarnessVersion,
  ProjectHarnesses,
} from '@claudio/shared';

// What the Harness tab and the apply review decide from the contract, without drawing anything
// (docs/plans/harnesses.md §10.3): the tree of targets, the words of a state, the three steps of a
// review, and what the person has accepted.

/** The repository's own root, as the lock and the plan name it */
export const ROOT_TARGET = '.';

export type HarnessTone = 'ok' | 'idle' | 'warn' | 'bad';

/** Status colours mean one thing each: an update waits for the person (idle), local changes warn */
export const STATE_TONE: Record<HarnessApplicationState, HarnessTone> = {
  'up-to-date': 'ok',
  'update-available': 'idle',
  drift: 'warn',
  revoked: 'bad',
};

/** `public/react-vite` is read as `react-vite`: the namespace is said once, beside the library */
export const harnessName = (id: string): string => id.slice(id.indexOf('/') + 1);

// ---------- the tab ----------

/** One row of the tree: the repository's root or a package, with what is applied and what fits */
export interface TargetNode {
  /** Repository-relative, `.` for the root */
  target: string;
  root: boolean;
  /** The package's own name (`@shop/web`); null for the root and for a target the lock names alone */
  name: string | null;
  /** The tool facts that hold there (`biome`, `vitest`…), as detection names them */
  facts: string[];
  workspaces: string[];
  applications: HarnessApplication[];
  recommendations: HarnessRecommendation[];
}

const byTarget = (a: { target: string }, b: { target: string }): number =>
  a.target === b.target ? 0 : a.target === ROOT_TARGET ? -1 : b.target === ROOT_TARGET ? 1 : a.target.localeCompare(b.target);

/**
 * The repository as a tree: the root first, then each package by path. A target the lock names that
 * detection did not (a package since removed, or detection that could not run) still gets its row,
 * so an applied harness is never hidden. A recommendation that is already applied is not offered.
 */
export function targetNodes(data: ProjectHarnesses): TargetNode[] {
  const nodes = new Map<string, TargetNode>();
  for (const found of data.targets) {
    nodes.set(found.target, {
      target: found.target,
      root: found.target === ROOT_TARGET,
      name: found.target === ROOT_TARGET ? null : found.name,
      facts: found.facts,
      workspaces: found.workspaces,
      applications: [],
      recommendations: found.recommendations,
    });
  }
  for (const app of data.applications) {
    let node = nodes.get(app.target);
    if (!node) {
      node = { target: app.target, root: app.target === ROOT_TARGET, name: null, facts: [], workspaces: [], applications: [], recommendations: [] };
      nodes.set(app.target, node);
    }
    node.applications.push(app);
  }
  const list = [...nodes.values()].sort(byTarget);
  for (const node of list) {
    node.applications.sort((a, b) => a.harness.localeCompare(b.harness));
    const applied = new Set(node.applications.map((a) => a.harness));
    node.recommendations = node.recommendations.filter((r) => !applied.has(r.harness));
  }
  return list;
}

export interface TabSummary {
  harnesses: number;
  targets: number;
  updates: number;
  drift: number;
  revoked: number;
}

export function summarize(data: ProjectHarnesses): TabSummary {
  const nodes = targetNodes(data);
  return {
    harnesses: data.applications.length,
    targets: nodes.length,
    // An application with local changes and a version waiting is both: the row offers the update, so the count tells of it
    updates: data.applications.filter((a) => a.updateAvailable && a.state !== 'revoked').length,
    drift: data.applications.filter((a) => a.state === 'drift').length,
    revoked: data.applications.filter((a) => a.state === 'revoked').length,
  };
}

/** What the tab's count and the bell tell: applications with a version waiting for the person */
export const updatesWaiting = (data: ProjectHarnesses | undefined): number => data?.applications.filter((a) => a.updateAvailable).length ?? 0;

/** The files an application wrote, each path once (a file holding a section and keys is one file) */
export const claimPaths = (app: HarnessApplication): string[] => [...new Set(app.claims.map((c) => c.path))].sort();

const EDITED: ReadonlySet<string> = new Set(['edited', 'deleted', 'markers-broken']);

/** The claims the team changed since the harness wrote them */
export const changedClaims = (app: HarnessApplication): HarnessClaimStatus[] => app.claims.filter((c) => EDITED.has(c.state));

export const changedPaths = (app: HarnessApplication): string[] => [...new Set(changedClaims(app).map((c) => c.path))].sort();

/** A target's summary when it is folded: what is applied there, in one line */
export function foldedState(node: TargetNode): HarnessApplicationState | null {
  const order: HarnessApplicationState[] = ['revoked', 'drift', 'update-available', 'up-to-date'];
  return order.find((s) => node.applications.some((a) => a.state === s)) ?? null;
}

/** The version of a harness in the catalogue, for the dates an offer is judged by */
export const versionOf = (versions: readonly HarnessVersion[] | undefined, version: string | null): HarnessVersion | null => versions?.find((v) => v.version === version) ?? null;

// ---------- where the screens lead ----------

/** The project's page on its Harness tab: where the review leaves from and returns to */
export const harnessTabPath = (projectId: string): string => `/?project=${encodeURIComponent(projectId)}&view=harness`;

/** The library, filtered for a project and a target, as the tab's "Apply here" opens it */
export function libraryPath(projectId: string, target: string): string {
  return `/harnesses?${new URLSearchParams({ project: projectId, target }).toString()}`;
}

/** One harness's page in the library: `public/react-vite` is at `/harnesses/public/react-vite` */
export const libraryHarnessPath = (id: string): string => {
  const cut = id.indexOf('/');
  return `/harnesses/${encodeURIComponent(id.slice(0, cut))}/${encodeURIComponent(id.slice(cut + 1))}`;
};

/** The file whose `workspaces` entry defines the packages, for "the root and each package of …" */
export function workspaceFile(workspaces: readonly string[]): string | null {
  const first = workspaces[0];
  if (!first) return null;
  const files: Record<string, string> = { pnpm: 'pnpm-workspace.yaml', cargo: 'Cargo.toml', go: 'go.work', npm: 'package.json', yarn: 'package.json', bun: 'package.json' };
  return files[first] ?? null;
}

// ---------- where a review is, in the address ----------

export type ReviewStep = 1 | 2 | 3;

export const asReviewStep = (value: string | null): ReviewStep => (value === '2' ? 2 : value === '3' ? 3 : 1);

const OPS: readonly HarnessOp[] = ['apply', 'update', 'remove'];

export interface ReviewRequest {
  op: HarnessOp;
  harness: string;
  version?: string;
  target: string;
  params?: Record<string, string | number | boolean>;
  /** A remove that also deletes the seeds still as they were written */
  seeds?: boolean;
  /** An update of an application whose old version cannot be rendered again */
  adopt?: boolean;
}

/** The review's page for one operation; other screens (the library, a starter's detail) link here too */
export function reviewPath(projectId: string, request: ReviewRequest): string {
  // `project` is the shell's scope (the crumb and the selector read it), the route's own id is the one that counts
  const query = new URLSearchParams({ project: projectId, op: request.op, harness: request.harness, target: request.target });
  if (request.version) query.set('version', request.version);
  if (request.params && Object.keys(request.params).length > 0) query.set('params', JSON.stringify(request.params));
  if (request.seeds) query.set('seeds', '1');
  if (request.adopt) query.set('adopt', '1');
  return `/projects/${encodeURIComponent(projectId)}/harnesses/review?${query.toString()}`;
}

const isParamValue = (value: unknown): value is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof value);

/** The operation an address names, or null when it names none a plan can be asked for */
export function parseReview(params: URLSearchParams): ReviewRequest | null {
  const op = OPS.find((o) => o === params.get('op'));
  const harness = params.get('harness');
  if (!op || !harness) return null;
  const request: ReviewRequest = { op, harness, target: params.get('target') || ROOT_TARGET };
  const version = params.get('version');
  if (version) request.version = version;
  const raw = params.get('params');
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const answers = Object.entries(parsed).filter((entry): entry is [string, string | number | boolean] => isParamValue(entry[1]));
        if (answers.length > 0) request.params = Object.fromEntries(answers);
      }
    } catch {
      // An address someone edited by hand: the harness's own defaults apply
    }
  }
  if (params.get('seeds') === '1') request.seeds = true;
  if (params.get('adopt') === '1') request.adopt = true;
  return request;
}

/** The declined ids as a request names them: sorted, so the same answers are the same plan */
export const declinedList = (declined: ReadonlySet<string>): string[] => [...declined].sort();

export function planRequest(review: ReviewRequest, resolutions: readonly HarnessResolution[], declined: ReadonlySet<string> = new Set()): HarnessPlanRequest {
  return {
    op: review.op,
    harness: review.harness,
    target: review.target,
    ...(review.version ? { version: review.version } : {}),
    ...(review.params ? { params: review.params } : {}),
    ...(review.seeds ? { seeds: true } : {}),
    ...(review.adopt ? { adopt: true } : {}),
    ...(resolutions.length > 0 ? { resolutions: [...resolutions] } : {}),
    ...(declined.size > 0 ? { declined: declinedList(declined) } : {}),
  };
}

// ---------- the review: what runs ----------

/** Where an executable item acts, the way the permissions manifest groups them (plan §6.1) */
export type ItemGroupId = 'machine' | 'ci' | 'deps';

export const ITEM_GROUPS: readonly ItemGroupId[] = ['machine', 'ci', 'deps'];

const CI_PATH = /^(?:\.github\/workflows\/|\.gitlab-ci\.ya?ml$|\.circleci\/)/;

/** What follows the first colon of an id (`file:apps/web/ci.yml` → the path, `script:format` → `format`) */
export const itemSubject = (item: Pick<HarnessExecutableItem, 'id'>): string => {
  const cut = item.id.indexOf(':');
  return cut < 0 ? item.id : item.id.slice(cut + 1);
};

export function itemGroup(item: HarnessExecutableItem): ItemGroupId {
  if (item.kind === 'dependency' || item.kind === 'package-script') return 'deps';
  if (CI_PATH.test(itemSubject(item))) return 'ci';
  return 'machine';
}

export interface ItemGroup {
  id: ItemGroupId;
  items: HarnessExecutableItem[];
}

export function groupItems(items: readonly HarnessExecutableItem[]): ItemGroup[] {
  return ITEM_GROUPS.map((id) => ({ id, items: items.filter((item) => itemGroup(item) === id) })).filter((group) => group.items.length > 0);
}

/** Consent is bound to the hash the person read, so a plan that moved under them asks again */
export const consentKey = (item: Pick<HarnessExecutableItem, 'id' | 'hash'>): string => `${item.id}@${item.hash}`;

/** The items that wait for an answer: one the lock already holds at this hash is not asked again */
export const asked = (plan: HarnessPlan): HarnessExecutableItem[] => plan.items.filter((item) => item.needsConsent);

/** What the person declined in this review: the plan was made again without them, so they are in its `declined` list */
export const declinedByPerson = (plan: HarnessPlan): HarnessDeclinedItem[] => plan.declined.filter((item) => item.reason === 'declined');

/** A declined item as the list of what runs shows it: it was asked, and its answer is "leave out" */
export const asItem = (item: HarnessDeclinedItem): HarnessExecutableItem => ({ id: item.id, kind: item.kind, harness: item.harness, content: item.content, hash: item.hash, why: item.why, needsConsent: true });

export interface Tally {
  /** Every item the person answers: those still in the plan that ask, and those they declined */
  asked: number;
  accepted: number;
  declined: number;
}

export function tally(plan: HarnessPlan, accepted: ReadonlySet<string>): Tally {
  const list = asked(plan);
  const declined = declinedByPerson(plan).length;
  return { asked: list.length + declined, accepted: list.filter((item) => accepted.has(consentKey(item))).length, declined };
}

/** Items that ask and have no answer: neither accepted nor declined (a declined one is no longer in the plan's items) */
export const notAccepted = (plan: HarnessPlan, accepted: ReadonlySet<string>): HarnessExecutableItem[] => asked(plan).filter((item) => !accepted.has(consentKey(item)));

export type ItemAnswer = 'accept' | 'decline';

/** The person's answer for one item, or null: silence is never consent, and never a decline either */
export function answerOf(item: Pick<HarnessExecutableItem, 'id' | 'hash'>, accepted: ReadonlySet<string>, declined: ReadonlySet<string>): ItemAnswer | null {
  if (declined.has(item.id)) return 'decline';
  return accepted.has(consentKey(item)) ? 'accept' : null;
}

/** One answer per item: accepting takes it out of the declined, declining drops its accept */
export function withAnswer(
  held: { accepted: ReadonlySet<string>; declined: ReadonlySet<string> },
  item: Pick<HarnessExecutableItem, 'id' | 'hash'>,
  answer: ItemAnswer,
): { accepted: ReadonlySet<string>; declined: ReadonlySet<string> } {
  const accepted = new Set(held.accepted);
  const declined = new Set(held.declined);
  for (const key of accepted) if (key.startsWith(`${item.id}@`)) accepted.delete(key);
  if (answer === 'accept') {
    declined.delete(item.id);
    accepted.add(consentKey(item));
  } else declined.add(item.id);
  return { accepted, declined };
}

/** What one declined item takes out of the branch: itself and what only exists for it */
export interface LeftOut {
  /** Null for what the declines took together, tied to no one of them */
  item: HarnessDeclinedItem | null;
  with: HarnessDeclinedItem[];
}

/**
 * Step 3's "left out", one entry per declined item (declined now or earlier) with what goes with it:
 * the script only a declined hook runs, the hook entry that runs a declined script.
 */
export function leftOut(plan: HarnessPlan): LeftOut[] {
  const heads = plan.declined.filter((item) => item.reason === 'declined' || item.reason === 'declined-earlier');
  const ids = new Set(heads.map((item) => item.id));
  const followers = plan.declined.filter((item) => item.reason === 'only-for' || item.reason === 'with');
  const out: LeftOut[] = heads.map((item) => ({ item, with: followers.filter((f) => f.because === item.id) }));
  const loose = followers.filter((f) => f.because === null || !ids.has(f.because));
  if (loose.length > 0) out.push({ item: null, with: loose });
  return out;
}

/** How many things stay out of the branch, each item once */
export const leftOutCount = (plan: HarnessPlan): number => plan.declined.length;

export interface Blocker {
  kind: 'conflicts' | 'steps' | 'not-answered';
  count: number;
}

/** Why Create branch is not offered yet, the first reason first */
export function blockers(plan: HarnessPlan, accepted: ReadonlySet<string>): Blocker[] {
  const out: Blocker[] = [];
  if (plan.conflicts.length > 0) out.push({ kind: 'conflicts', count: plan.conflicts.length });
  const stopped = plan.steps.filter((s) => s.stop !== null).length;
  if (stopped > 0) out.push({ kind: 'steps', count: stopped });
  // Silence is never consent: an item with no answer stops the branch, as the engine would
  const waiting = notAccepted(plan, accepted).length;
  if (waiting > 0) out.push({ kind: 'not-answered', count: waiting });
  return out;
}

/** The lock's declined items of an application, the ones the person declined first and what went with each beside it */
export function declinedRecords(app: HarnessApplication): { record: HarnessDeclinedRecord; with: HarnessDeclinedRecord[] }[] {
  const heads = app.declined.filter((d) => d.onlyFor === null);
  const out = heads.map((record) => ({ record, with: app.declined.filter((d) => d.onlyFor === record.id) }));
  const ids = new Set(heads.map((d) => d.id));
  for (const record of app.declined) if (record.onlyFor !== null && !ids.has(record.onlyFor)) out.push({ record, with: [] });
  return out;
}

/** What `execute` is told: an answer for each item that asked, bound to the hash shown */
export function consentsFor(plan: HarnessPlan, accepted: ReadonlySet<string>): HarnessConsent[] {
  return asked(plan).map((item) => ({ id: item.id, hash: item.hash, accepted: accepted.has(consentKey(item)) }));
}

/** The sentence a branch's commit begins with, as the engine words it */
export const commitSubject = (plan: HarnessPlan): string => `chore(harness): ${plan.subject}`;

/** Files of the plan the person does not read as a harness's own work: the lock */
export const LOCK_FILE = 'harnessed.lock.json';

export interface PlanTotals {
  files: number;
  additions: number;
  deletions: number;
  runs: number;
}

export function planTotals(plan: HarnessPlan): PlanTotals {
  return {
    files: plan.files.length,
    additions: plan.files.reduce((sum, f) => sum + f.additions, 0),
    deletions: plan.files.reduce((sum, f) => sum + f.deletions, 0),
    runs: plan.items.length,
  };
}

/** The library a short sha stands for: the first 7 hex of a commit */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** `sha256:3f9a0c…` as the first 6 and last 4 of the digest, for a line of facts */
export function shortHash(hash: string): string {
  const digest = hash.replace(/^sha256:/, '');
  return digest.length > 12 ? `${digest.slice(0, 6)}…${digest.slice(-4)}` : digest;
}

/** The resolutions after the person answers one claim again: one answer per claim */
export function withResolution(held: readonly HarnessResolution[], next: HarnessResolution): HarnessResolution[] {
  return [...held.filter((r) => r.claim !== next.claim), next];
}

/** `https://github.com/yeyo11/harnessed-library.git` is read as `yeyo11/harnessed-library` */
export function libraryName(library: { url: string; namespace: string }): string {
  const match = /[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(library.url);
  return match?.[1] ?? library.namespace;
}

/** "9 Dec" / "9 dic": a day without its year, as the offer line of the reference reads */
export function shortDay(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '—' : new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'short' }).format(ms);
}
