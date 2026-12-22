import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionTypeOf } from '../src/session-type.ts';

test('a Wayland login session reads as wayland, and an X11 one as x11', () => {
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'wayland' }, []), 'wayland');
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'x11' }, []), 'x11');
});

test('without a session type, the desktop reads as x11, the safe default for the 3D pieces', () => {
  assert.equal(sessionTypeOf({}, []), 'x11');
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'tty' }, []), 'x11');
});

test('an ozone platform the launch names wins over the login session', () => {
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform=x11']), 'x11');
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'x11' }, ['--ozone-platform=wayland']), 'wayland');
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'x11', ELECTRON_OZONE_PLATFORM_HINT: 'wayland' }, []), 'wayland');
});

test('an automatic ozone hint is not a choice, so the login session decides', () => {
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform=auto']), 'wayland');
  assert.equal(sessionTypeOf({ XDG_SESSION_TYPE: 'x11', ELECTRON_OZONE_PLATFORM_HINT: 'auto' }, []), 'x11');
});
