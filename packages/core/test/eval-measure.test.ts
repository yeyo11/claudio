import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { EvalSampleOutcome, TranscriptEntry } from '@claudio/shared';
import { hookFires } from '../src/evals/hooks.ts';
import { meanDifference, measureArms, rateDifference, type MeasuredSample } from '../src/evals/measure.ts';
import { EvalRefError, harnessesAdded, instructionsAdded, refInfo, resolveRef } from '../src/evals/refs.ts';

// Measuring a harness (docs/evals.md, "Measuring a harness"): the statistics, the hook fires read
// from a transcript, and what a ref adds over the pin.

describe('measuring two arms', () => {
  it('a difference in pass rate is named only outside the noise and above the minimum', () => {
    assert.equal(rateDifference({ c: 0, n: 10 }, { c: 10, n: 10 }).verdict, 'higher');
    assert.equal(rateDifference({ c: 10, n: 10 }, { c: 0, n: 10 }).verdict, 'lower');
    const close = rateDifference({ c: 3, n: 5 }, { c: 4, n: 5 });
    assert.deepEqual([close.verdict, close.reason], ['no-measurable-difference', 'within-noise']);
    assert.ok(close.interval && close.interval.low < 0 && close.interval.high > 0);
    assert.ok(Math.abs((close.delta ?? 0) - 0.2) < 1e-9);
    const few = rateDifference({ c: 0, n: 4 }, { c: 4, n: 4 });
    assert.deepEqual([few.verdict, few.reason, few.delta], ['no-measurable-difference', 'small-n', 1], 'four samples a side say nothing, however far apart');
    assert.equal(rateDifference({ c: 0, n: 0 }, { c: 5, n: 5 }).delta, null);
  });

  it('a difference of means uses the spread of both arms', () => {
    assert.equal(meanDifference([1, 1, 2, 1, 1], [5, 6, 5, 6, 5]).verdict, 'higher');
    assert.equal(meanDifference([0.1, 0.3, 0.2, 0.25, 0.15], [0.2, 0.1, 0.3, 0.15, 0.25]).reason, 'within-noise');
    assert.equal(meanDifference([1, 2], [5, 6]).reason, 'small-n');
    assert.deepEqual(meanDifference([0, 0, 0, 0, 0], [0, 0, 0, 0, 0]).verdict, 'no-measurable-difference');
    assert.equal(meanDifference([0, 0, 0, 0, 0], [1, 1, 1, 1, 1]).verdict, 'higher', 'two arms that never vary differ exactly');
  });

  const sample = (caseId: string, variant: 'pinned' | 'ref', outcome: EvalSampleOutcome, over: Partial<MeasuredSample> = {}): MeasuredSample => ({
    caseId, variant, outcome, costUsd: 0.1, turns: 3, steps: 4, hookFires: 0, ...over,
  });
  const many = (n: number, make: (i: number) => MeasuredSample): MeasuredSample[] => Array.from({ length: n }, (_, i) => make(i));

  it('overall success needs the minimum on every case and arm, so one thin case holds it back', () => {
    const samples = [
      ...many(5, () => sample('a', 'pinned', 'failed')), ...many(5, () => sample('a', 'ref', 'passed')),
      ...many(5, () => sample('b', 'pinned', 'failed')), ...many(3, () => sample('b', 'ref', 'passed')),
      // Not scored: they say nothing about either arm
      sample('b', 'ref', 'infra'), sample('b', 'ref', 'limit'),
    ];
    const m = measureArms('pinned', 'ref', samples);
    assert.deepEqual([m.base.n, m.other.n], [10, 8]);
    assert.deepEqual(m.cases.map((c) => [c.caseId, c.success.verdict]), [['a', 'higher'], ['b', 'no-measurable-difference']]);
    assert.deepEqual([m.difference.success.verdict, m.difference.success.reason], ['no-measurable-difference', 'small-n']);
    assert.equal(m.cases[1]?.success.reason, 'small-n');
    samples.push(...many(2, () => sample('b', 'ref', 'passed')));
    assert.equal(measureArms('pinned', 'ref', samples).difference.success.verdict, 'higher');
  });

  it('reports cost, steps, turns and hook fires beside success, and the recoveries after a hook', () => {
    const samples = [
      ...many(6, (i) => sample('a', 'pinned', i < 3 ? 'passed' : 'failed', { costUsd: 0.1 + i / 100, steps: 4 })),
      ...many(6, (i) => sample('a', 'ref', i < 4 ? 'passed' : 'failed', { costUsd: 0.12 + i / 100, steps: 6, hookFires: i < 5 ? 1 : 0 })),
    ];
    const m = measureArms('pinned', 'ref', samples, { k: 2 });
    assert.equal(m.difference.success.verdict, 'no-measurable-difference', '3/6 against 4/6 is noise');
    assert.equal(m.difference.steps.verdict, 'higher');
    assert.equal(m.other.steps.mean, 6);
    assert.ok(m.other.costUsd.mean !== null && m.other.costUsd.interval !== null);
    assert.deepEqual([m.other.hooked, m.other.recovered], [5, 4]);
    assert.equal(m.k, 2);
    assert.equal(m.cases[0]?.base.passAtK, 1 - (3 / 6) * (2 / 5));
  });

  it('a sample without the new counts (stored before them) is left out of those means only', () => {
    const samples = [...many(5, () => sample('a', 'pinned', 'passed', { steps: null, hookFires: null })), ...many(5, () => sample('a', 'ref', 'passed'))];
    const m = measureArms('pinned', 'ref', samples);
    assert.deepEqual([m.base.n, m.base.steps.n, m.difference.steps.reason], [5, 0, 'small-n']);
  });
});

describe('hook fires in a transcript', () => {
  const entry = (role: 'user' | 'assistant', blocks: TranscriptEntry['blocks'], uuid = Math.random().toString(36)): TranscriptEntry => ({
    uuid, role, timestamp: null, model: null, isSidechain: false, parentToolUseId: null, blocks,
  });

  it('counts each block the CLI hands the model for a hook, and nothing else', () => {
    const entries: TranscriptEntry[] = [
      entry('user', [{ type: 'text', text: 'Stop hook feedback is what we test here' }]),
      entry('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm lint' } }]),
      entry('user', [{ type: 'tool_result', toolUseId: 't1', content: 'PreToolUse:Bash hook error: [sh gate.sh]: run the tests first', isError: true }]),
      entry('assistant', [{ type: 'tool_use', id: 't2', name: 'Edit', input: {} }]),
      entry('user', [{ type: 'tool_result', toolUseId: 't2', content: 'The file was updated.\nPostToolUse:Edit hook blocking error from command: "sh fmt.sh": not formatted', isError: false }]),
      entry('assistant', [{ type: 'tool_use', id: 't3', name: 'Read', input: {} }]),
      entry('user', [{ type: 'tool_result', toolUseId: 't3', content: 'docs say: the PreToolUse hook error format is…', isError: false }]),
      entry('assistant', [{ type: 'text', text: 'Done.' }]),
      entry('user', [{ type: 'text', text: 'Stop hook feedback:\n[sh typecheck.sh]: 2 errors' }]),
    ];
    assert.equal(hookFires(entries), 3, 'PreToolUse, PostToolUse and Stop; not the prompt, not prose that names a hook');
    assert.equal(hookFires([]), 0);
  });
});

describe('what a ref adds over the pin', () => {
  let repo: string;
  let base: string;
  let head: string;
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
  const lock = (apps: Array<{ harness: string; version: string; tree: string }>) =>
    JSON.stringify({ lockVersion: 1, applications: apps.map((a) => ({ ...a, part: 'package', target: 'apps/web', source: { library: 'lib', tree: a.tree } })) });

  before(() => {
    repo = mkdtempSync(join(tmpdir(), 'claudio-measure-'));
    git('init', '-q');
    writeFileSync(join(repo, 'AGENTS.md'), 'team line\n');
    writeFileSync(join(repo, 'harnessed.lock.json'), lock([{ harness: 'public/kept', version: '1.0.0', tree: 't1' }]));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'AGENTS.md'), 'team line\n<!-- harnessed:begin public/web#instructions -->\nUse vitest.\n<!-- harnessed:end public/web#instructions -->\n');
    mkdirSync(join(repo, 'apps', 'web', '.claude', 'rules'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'web', 'CLAUDE.md'), '@AGENTS.md\n');
    writeFileSync(join(repo, 'apps', 'web', '.claude', 'rules', 'harnessed-web.md'), '+++ looks like a header\n');
    writeFileSync(join(repo, 'README.md'), 'not instructions\nat all\n');
    writeFileSync(join(repo, 'harnessed.lock.json'), lock([{ harness: 'public/kept', version: '1.0.0', tree: 't1' }, { harness: 'public/web', version: '2.0.0', tree: 't2' }]));
    git('add', '.');
    git('commit', '-q', '-m', 'chore(harness): apply public/web 2.0.0');
    head = git('rev-parse', 'HEAD');
    git('branch', 'harnessed/apply-web-abc1234');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it('resolves a branch to its full SHA and refuses what is not a plain name', () => {
    assert.equal(resolveRef(repo, 'harnessed/apply-web-abc1234'), head);
    assert.equal(resolveRef(repo, head.slice(0, 12)), head);
    for (const [ref, code] of [['-c', 'ref-invalid'], ['HEAD~1..HEAD', 'ref-invalid'], ['a b', 'ref-invalid'], ['missing', 'ref-missing']] as const) {
      assert.throws(() => resolveRef(repo, ref), (err: unknown) => err instanceof EvalRefError && err.code === code, ref);
    }
  });

  it('counts the instruction lines the ref adds, in every package, and estimates their tokens', () => {
    const added = instructionsAdded(repo, base, head);
    // Three in AGENTS.md, one in the package's CLAUDE.md, one in its rule (a `+++` line inside a hunk is content)
    assert.deepEqual([added.files, added.lines], [3, 5]);
    const chars = ['<!-- harnessed:begin public/web#instructions -->', 'Use vitest.', '<!-- harnessed:end public/web#instructions -->', '@AGENTS.md', '+++ looks like a header']
      .reduce((n, l) => n + l.length, 0);
    assert.equal(added.tokens, Math.ceil(chars / 4));
    assert.deepEqual(instructionsAdded(repo, head, head), { files: 0, lines: 0, tokens: 0 });
  });

  it('lists only the applications the ref adds or changes', () => {
    assert.deepEqual(harnessesAdded(repo, base, head), [{ id: 'public/web', version: '2.0.0', part: 'package', target: 'apps/web', library: 'lib', tree: 't2' }]);
    const info = refInfo(repo, 'harnessed/apply-web-abc1234', head, base);
    assert.deepEqual([info.onPin, info.ahead, info.base], [true, 1, base]);
    assert.deepEqual([refInfo(repo, 'x', base, head).onPin], [false]);
  });
});
