import assert from 'node:assert/strict';
import test from 'node:test';
import { setActiveServer } from '@claudio/ui/lib/server-scope';

// The index is built when its module loads, and the scope is fixed for a page: this file pins a
// device's scope before the module is first imported, so it is the only one that sees that scope.
test('in another device’s scope, search and the palette do not offer this device’s own door', async () => {
  setActiveServer(`d:${'ab'.repeat(32)}`);
  const { SETTINGS_INDEX } = await import('../src/pages/config/settingsIndex.ts');
  const sections = new Set(SETTINGS_INDEX.map((entry) => entry.section));
  assert.equal(sections.has('remote'), false);
  assert.equal(sections.has('access'), false);
  // Nor what that device refuses to another device (docs/devices-ui.md)
  assert.equal(sections.has('guards'), false);
  assert.equal(sections.has('hosts'), false);
  // What describes the other device itself stays searchable
  assert.equal(sections.has('secrets'), true);
  assert.equal(sections.has('appearance'), true);
  setActiveServer(null);
});
