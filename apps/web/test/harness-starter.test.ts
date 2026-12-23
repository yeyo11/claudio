import assert from 'node:assert/strict';
import test from 'node:test';
import type { HarnessApplication, HarnessExecutableItem, HarnessParam, HarnessPlan } from '@claudio/shared';
import { checksFromAddress, distinctApplications, groupChecks, verifyChecksHref } from '../src/pages/home/harness/checks';
import { consentKey } from '../src/pages/home/harness/model';
import {
  choiceFromAddress,
  createConsent,
  harnessParts,
  newProjectWithHarness,
  paramValue,
  runRequest,
  startsFromNothing,
  starterPath,
  starterRequest,
  waitingOn,
  withParam,
  writeRequest,
} from '../src/pages/projects/starter';
import { stepsFor } from '../src/pages/projects/wizard';

// What the New project wizard decides about a starter, and the checks a harness offers as
// verification (docs/plans/harnesses.md §4.5, §10.3): the model, without drawing anything.

const create: HarnessExecutableItem = { id: 'create:tienda', kind: 'create', harness: 'public/tanstack-start', content: 'pnpm create @tanstack/start@1.120.3 tienda', hash: `sha256:${'a'.repeat(64)}`, why: null, needsConsent: true };
const hook: HarnessExecutableItem = { id: 'file:.claude/hooks/typecheck.sh', kind: 'file', harness: 'public/tanstack-start', content: 'exit 2', hash: `sha256:${'b'.repeat(64)}`, why: null, needsConsent: true };
const plan = { planHash: `sha256:${'c'.repeat(64)}`, items: [hook, { ...hook, id: 'dependency:vitest', needsConsent: false }] } as unknown as HarnessPlan;

test('a starter applies where the wizard makes the directory: a local origin with nothing typed', () => {
  assert.equal(startsFromNothing({ source: 'local', path: '' }), true);
  assert.equal(startsFromNothing({ source: 'local', path: '   ' }), true);
  assert.equal(startsFromNothing({ source: 'local', path: '/work/shop' }), false);
  assert.equal(startsFromNothing({ source: 'git', path: '' }), false);
});

test('the harness step is a step of the phone wizard only where a starter applies', () => {
  assert.deepEqual(stepsFor({ source: 'local', path: '' }), ['origin', 'harness', 'template', 'modules', 'summary']);
  assert.deepEqual(stepsFor({ source: 'local', path: '/work/shop' }), ['origin', 'template', 'modules', 'summary']);
  assert.deepEqual(stepsFor({ source: 'git', path: '' }), ['origin', 'template', 'modules', 'summary']);
});

test('the starter writes into the workspace folder the wizard would make', () => {
  assert.equal(starterPath('/home/me/Claudio/workspace', 'tienda'), '/home/me/Claudio/workspace/tienda');
  assert.equal(starterPath('/home/me/Claudio/workspace/', 'tienda'), '/home/me/Claudio/workspace/tienda');
});

test('a harness id is read as its namespace and its name', () => {
  assert.deepEqual(harnessParts('public/tanstack-start'), { namespace: 'public', name: 'tanstack-start' });
});

test('the first stage asks for the command with only what differs from the harness defaults', () => {
  assert.deepEqual(starterRequest({ id: 'public/tanstack-start', version: null, params: {} }, '/w/tienda'), { harness: 'public/tanstack-start', path: '/w/tienda' });
  assert.deepEqual(starterRequest({ id: 'public/tanstack-start', version: '1.5.0', params: { testRunner: 'jest' } }, '/w/tienda'), {
    harness: 'public/tanstack-start',
    path: '/w/tienda',
    version: '1.5.0',
    params: { testRunner: 'jest' },
  });
});

test('an answer equal to the default is dropped, so the request never carries what the harness already says', () => {
  const param: HarnessParam = { name: 'testRunner', type: 'enum', description: 'The test runner', default: 'vitest', values: ['vitest', 'jest'] };
  assert.equal(paramValue(param, {}), 'vitest');
  assert.deepEqual(withParam({}, param, 'jest'), { testRunner: 'jest' });
  assert.equal(paramValue(param, { testRunner: 'jest' }), 'jest');
  assert.deepEqual(withParam({ testRunner: 'jest' }, param, 'vitest'), {});
});

test('the library opens the wizard on a harness through the address, and only on a well-formed id', () => {
  assert.equal(newProjectWithHarness('public/react-vite', '1.2.0'), '/projects/new?harness=public%2Freact-vite&version=1.2.0');
  assert.equal(newProjectWithHarness('public/react-vite', null), '/projects/new?harness=public%2Freact-vite');
  assert.deepEqual(choiceFromAddress(new URLSearchParams('harness=public/react-vite&version=1.2.0')), { id: 'public/react-vite', version: '1.2.0', params: {} });
  assert.deepEqual(choiceFromAddress(new URLSearchParams('harness=public/react-vite')), { id: 'public/react-vite', version: null, params: {} });
  assert.equal(choiceFromAddress(new URLSearchParams('harness=../etc/passwd')), null);
  assert.equal(choiceFromAddress(new URLSearchParams('harness=react-vite')), null);
  assert.equal(choiceFromAddress(new URLSearchParams('')), null);
});

test('running the command carries the consent bound to the hash the person read', () => {
  const choice = { id: 'public/tanstack-start', version: null, params: {} };
  assert.deepEqual(createConsent(create), { id: 'create:tienda', hash: create.hash, accepted: true });
  assert.deepEqual(runRequest(choice, '/w/tienda', create).consents, [{ id: 'create:tienda', hash: create.hash, accepted: true }]);
  assert.equal(runRequest(choice, '/w/tienda', create).planHash, undefined, 'the first call has no plan yet');
});

test('writing the harness carries the plan hash and an answer for each item that asked', () => {
  const choice = { id: 'public/tanstack-start', version: null, params: {} };
  const request = writeRequest(choice, '/w/tienda', create, plan, new Set([consentKey(hook)]));
  assert.equal(request.planHash, plan.planHash);
  assert.deepEqual(request.consents, [
    { id: 'create:tienda', hash: create.hash, accepted: true },
    { id: hook.id, hash: hook.hash, accepted: true },
  ]);
  // An item the person did not accept is sent as refused, never left out
  assert.equal(writeRequest(choice, '/w/tienda', create, plan, new Set()).consents?.[1]?.accepted, false);
});

test('the project is not created while an item that runs has no answer', () => {
  assert.equal(waitingOn(plan, new Set()), 1, 'the item already settled in the lock is not asked again');
  assert.equal(waitingOn(plan, new Set([consentKey(hook)])), 0);
});

const app = (over: Partial<HarnessApplication> = {}): HarnessApplication =>
  ({ harness: 'public/react-vite', version: '1.2.0', part: 'package', target: 'apps/web', ...over }) as HarnessApplication;

test('a check set up by several harnesses is one row, naming them', () => {
  const rows = groupChecks([
    { harness: 'public/monorepo-pnpm', commands: ['pnpm lint', 'pnpm typecheck', 'pnpm test'] },
    { harness: 'public/react-vite', commands: ['pnpm test', '  ', 'pnpm lint'] },
  ]);
  assert.deepEqual(rows, [
    { command: 'pnpm lint', harnesses: ['monorepo-pnpm', 'react-vite'] },
    { command: 'pnpm typecheck', harnesses: ['monorepo-pnpm'] },
    { command: 'pnpm test', harnesses: ['monorepo-pnpm', 'react-vite'] },
  ]);
  assert.deepEqual(groupChecks([]), []);
});

test('a harness applied to two packages is read once per version and part', () => {
  const list = distinctApplications([app({ target: 'apps/web' }), app({ target: 'apps/admin' }), app({ version: '1.3.0' }), app({ part: 'root' })]);
  assert.equal(list.length, 3);
});

test('the checks travel to the orchestration form in the address, one per command, and come back as they went', () => {
  const href = verifyChecksHref('p1', ['pnpm lint', 'pnpm test -- --run']);
  const [path, query] = href.split('?') as [string, string];
  assert.equal(path, '/orchestration');
  const params = new URLSearchParams(query);
  assert.equal(params.get('new'), '1');
  assert.equal(params.get('project'), 'p1');
  assert.deepEqual(checksFromAddress(params), ['pnpm lint', 'pnpm test -- --run']);
  assert.deepEqual(checksFromAddress(new URLSearchParams('new=1&verify=&verify=%20')), []);
});
