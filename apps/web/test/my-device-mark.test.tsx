// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
// A device wears one glyph wherever it is named: the owner's run between two laptops (2026-12-20)
// showed a laptop on Tú's list and a desktop screen in the top bar for the same device.
import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeviceMark } from '@claudio/ui/components/marks';
import { MyDeviceMark } from '../src/components/devices/MyDeviceMark';
import { meKeys } from '../src/lib/api/me';

test("a device's mark carries the kind its list says, and an unknown one the generic screen", () => {
  const client = new QueryClient();
  client.setQueryData(meKeys.status, { availability: 'running', identity: { state: 'enrolled' } });
  client.setQueryData(meKeys.myDevices, [{ device: 'a1', name: 'PC-Rati', self: false, kind: 'laptop' }]);
  const draw = (device: string) =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MyDeviceMark device={device} name="PC-Rati" size={20} />
      </QueryClientProvider>,
    );
  assert.equal(draw('a1'), renderToStaticMarkup(<DeviceMark device="a1" name="PC-Rati" kind="laptop" size={20} />));
  assert.equal(draw('b2'), renderToStaticMarkup(<DeviceMark device="b2" name="PC-Rati" size={20} />));
});
