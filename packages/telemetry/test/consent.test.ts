import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciVariable, countsUsage, resolveConsent, resolveDsn, sendsErrors } from '../src/index.ts';

const dsn = 'https://abc123@o1.ingest.example/42';

test('errors are reported by default, and usage is counted only when a person asked for it', () => {
  const consent = resolveConsent({ env: {}, dsn });
  assert.deepEqual(consent, { level: 'errors', source: 'default' });
  assert.equal(sendsErrors(consent.level), true);
  assert.equal(countsUsage(consent.level), false);
  assert.deepEqual(resolveConsent({ env: {}, stored: 'all', dsn }), { level: 'all', source: 'file' });
  assert.equal(countsUsage('all'), true);
  assert.equal(sendsErrors('off'), false);
});

test('the environment wins over what was chosen in the UI, in both directions', () => {
  assert.deepEqual(resolveConsent({ env: { CLAUDIO_TELEMETRY: 'off' }, stored: 'all', dsn }), { level: 'off', source: 'env', forcedBy: 'env', variable: 'CLAUDIO_TELEMETRY' });
  assert.equal(resolveConsent({ env: { CLAUDIO_TELEMETRY: ' ALL ' }, stored: 'off', dsn }).level, 'all');
  // Compose passes an unset variable through as an empty one
  assert.equal(resolveConsent({ env: { CLAUDIO_TELEMETRY: '', DO_NOT_TRACK: '', CI: '' }, stored: 'all', dsn }).level, 'all');
});

test('a value of CLAUDIO_TELEMETRY nobody foresaw is a refusal, never the default', () => {
  for (const value of ['0', 'false', 'no', 'none', 'disabled', 'error', 'nunca']) assert.equal(resolveConsent({ env: { CLAUDIO_TELEMETRY: value }, dsn }).level, 'off', value);
  for (const value of ['1', 'true', 'on']) assert.equal(resolveConsent({ env: { CLAUDIO_TELEMETRY: value }, dsn }).level, 'errors', value);
});

test('DO_NOT_TRACK turns everything off unless it is 0 or false, whatever else is set', () => {
  for (const value of ['1', 'true', 'yes', 'anything']) {
    assert.deepEqual(resolveConsent({ env: { DO_NOT_TRACK: value, CLAUDIO_TELEMETRY: 'all' }, stored: 'all', dsn }), { level: 'off', source: 'env', forcedBy: 'do-not-track', variable: 'DO_NOT_TRACK' }, value);
  }
  for (const value of ['0', 'false', 'FALSE']) assert.equal(resolveConsent({ env: { DO_NOT_TRACK: value }, dsn }).level, 'errors', value);
});

test('a CI run sends nothing, even one that asks for it', () => {
  assert.deepEqual(resolveConsent({ env: { GITHUB_ACTIONS: 'true', CLAUDIO_TELEMETRY: 'errors' }, dsn }), { level: 'off', source: 'env', forcedBy: 'ci', variable: 'GITHUB_ACTIONS' });
  assert.equal(ciVariable({ CI: '1' }), 'CI');
  assert.equal(ciVariable({ CI: 'false' }), undefined);
  assert.equal(ciVariable({}), undefined);
});

test('without a DSN nothing is sent, whatever was chosen', () => {
  for (const stored of ['errors', 'all'] as const) assert.deepEqual(resolveConsent({ env: { CLAUDIO_TELEMETRY: 'all' }, stored, dsn: undefined }), { level: 'off', source: 'default', forcedBy: 'no-dsn' });
});

test("an operator's own DSN replaces the built-in one, and a broken one never falls back to it", () => {
  assert.equal(resolveDsn({}, dsn), dsn);
  assert.equal(resolveDsn({}, undefined), undefined);
  assert.equal(resolveDsn({}, ''), undefined);
  assert.equal(resolveDsn({ CLAUDIO_TELEMETRY_DSN: 'http://key@127.0.0.1:9000/1' }, dsn), 'http://key@127.0.0.1:9000/1');
  for (const broken of ['nonsense', 'https://sentry.example/42', 'https://key@sentry.example/', 'file:///etc/1']) assert.equal(resolveDsn({ CLAUDIO_TELEMETRY_DSN: broken }, dsn), undefined, broken);
});
