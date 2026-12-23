import type { HarnessConsent, HarnessExecutableItem, HarnessParam, HarnessPlan, NewFromStarterRequest } from '@claudio/shared';
import { consentKey, consentsFor } from '../home/harness/model';

// What the New project wizard decides about a starter without drawing anything
// (docs/plans/harnesses.md §4.5 and §10.3): where it applies, the path it writes to, the answers it
// is asked, and what is sent at each of the server's three stages.

export type StarterParams = Record<string, string | number | boolean>;

/** The harness a new project starts from, with the answers that differ from its defaults */
export interface StarterChoice {
  /** `public/tanstack-start` */
  id: string;
  /** Null: the newest the library offers */
  version: string | null;
  params: StarterParams;
}

/**
 * A starter makes a directory, so it applies where the wizard makes one: a local origin with the
 * directory left empty. A clone or an existing directory already holds files, and a harness is
 * applied to those from the project's Harness tab.
 */
export const startsFromNothing = (draft: { source: 'local' | 'git'; path: string }): boolean => draft.source === 'local' && draft.path.trim() === '';

/** Where the starter writes: the folder the wizard would make, inside the workspace */
export function starterPath(workspaceDir: string, folder: string): string {
  return `${workspaceDir.replace(/\/+$/, '')}/${folder}`;
}

export const harnessParts = (id: string): { namespace: string; name: string } => {
  const cut = id.indexOf('/');
  return { namespace: id.slice(0, cut), name: id.slice(cut + 1) };
};

/** The request of the first stage, which the server answers with the command and does not run */
export function starterRequest(choice: StarterChoice, path: string): NewFromStarterRequest {
  return {
    harness: choice.id,
    path,
    ...(choice.version ? { version: choice.version } : {}),
    ...(Object.keys(choice.params).length > 0 ? { params: choice.params } : {}),
  };
}

/** The answer a parameter has now: the person's, or the harness's default */
export function paramValue(param: HarnessParam, params: StarterParams): string | number | boolean | null {
  return params[param.name] ?? param.default;
}

/** One answer changed; an answer equal to the default is dropped, so the request carries only what differs */
export function withParam(params: StarterParams, param: HarnessParam, value: string | number | boolean): StarterParams {
  const next = { ...params };
  if (value === param.default) delete next[param.name];
  else next[param.name] = value;
  return next;
}

/** `?harness=public/react-vite&version=1.2.0`, as the library's detail page links to the wizard */
export function choiceFromAddress(params: URLSearchParams): StarterChoice | null {
  const id = params.get('harness');
  if (!id || !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(id)) return null;
  return { id, version: params.get('version') || null, params: {} };
}

/** The wizard's address for a harness, for the library's "Create project" */
export function newProjectWithHarness(id: string, version: string | null): string {
  const query = new URLSearchParams({ harness: id });
  if (version) query.set('version', version);
  return `/projects/new?${query.toString()}`;
}

/** The consent the server wants for the command: bound to the hash the person read */
export const createConsent = (item: HarnessExecutableItem): HarnessConsent => ({ id: item.id, hash: item.hash, accepted: true });

/** The request that runs the command, after it was accepted */
export function runRequest(choice: StarterChoice, path: string, create: HarnessExecutableItem): NewFromStarterRequest {
  return { ...starterRequest(choice, path), consents: [createConsent(create)] };
}

/** The request that writes the harness, after the plan was read and its items answered */
export function writeRequest(choice: StarterChoice, path: string, create: HarnessExecutableItem, plan: HarnessPlan, accepted: ReadonlySet<string>): NewFromStarterRequest {
  return { ...starterRequest(choice, path), consents: [createConsent(create), ...consentsFor(plan, accepted)], planHash: plan.planHash };
}

/** The plan's items that ask and have no answer yet: the project is not created until there are none */
export const waitingOn = (plan: HarnessPlan, accepted: ReadonlySet<string>): number => plan.items.filter((item) => item.needsConsent && !accepted.has(consentKey(item))).length;
