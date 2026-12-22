import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choosePieces, pieceMotion, type PiecesEnv } from '../src/components/pieces/policy.ts';
import { pictureOf } from '../src/components/pieces/pictures.ts';

// A desktop with a hardware GPU, which every row below changes in one way
const HARDWARE: PiecesEnv = {
  flag: null,
  jsdom: false,
  webgl2: true,
  gpu: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL ES 3.2)',
  cores: 12,
  memory: 8,
  sessionStatic: false,
  sessionType: undefined,
};
const env = (change: Partial<PiecesEnv>): PiecesEnv => ({ ...HARDWARE, ...change });

// The renderer strings S0 read (report chat-steps-s0 §4.1)
const SWIFTSHADER = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';

test('plan §3.6: the flag wins over everything, both ways', () => {
  assert.equal(choosePieces(env({ flag: 'static' })), 'static');
  assert.equal(choosePieces(env({ flag: '3d', gpu: SWIFTSHADER })), '3d');
  assert.equal(choosePieces(env({ flag: '3d', sessionStatic: true, cores: 2 })), '3d');
  // anything else in the flag is no flag
  assert.equal(choosePieces(env({ flag: 'webgpu' })), '3d');
});

test('plan §3.6: no WebGL2 context, or jsdom, is static', () => {
  assert.equal(choosePieces(env({ webgl2: false, gpu: null })), 'static');
  assert.equal(choosePieces(env({ jsdom: true })), 'static');
});

test('plan §3.6: a software GL is static, whatever it calls itself', () => {
  for (const gpu of [SWIFTSHADER, 'llvmpipe (LLVM 19.1.1, 256 bits)', 'softpipe', 'virgl (Mesa)', 'Google SwiftShader', 'Microsoft Basic Render Driver (software)'])
    assert.equal(choosePieces(env({ gpu })), 'static', gpu);
  // a browser that hides the renderer string is not taken for software
  assert.equal(choosePieces(env({ gpu: null })), '3d');
});

test('plan §3.6: two cores or two gigabytes is static', () => {
  assert.equal(choosePieces(env({ cores: 2 })), 'static');
  assert.equal(choosePieces(env({ memory: 2 })), 'static');
  assert.equal(choosePieces(env({ memory: 0.5 })), 'static');
  assert.equal(choosePieces(env({ cores: 4, memory: 4 })), '3d');
  // a browser that does not say is not held against
  assert.equal(choosePieces(env({ cores: undefined, memory: undefined })), '3d');
});

test('plan §3.6: Electron on a Wayland session is 3D like everywhere else (S0 soak)', () => {
  assert.equal(choosePieces(env({ sessionType: 'wayland' })), '3d');
  assert.equal(choosePieces(env({ sessionType: 'x11' })), '3d');
});

test('plan §3.4: the watchdog or two lost contexts keep the tab static', () => {
  assert.equal(choosePieces(env({ sessionStatic: true })), 'static');
});

test('plan §3.6: otherwise 3D', () => {
  assert.equal(choosePieces(HARDWARE), '3d');
});

test('plan §3.6: subtle, off and reduced motion draw still; a hidden tab too', () => {
  assert.equal(pieceMotion('full', false), 'loop');
  assert.equal(pieceMotion('subtle', false), 'still');
  assert.equal(pieceMotion('off', false), 'still');
  assert.equal(pieceMotion('full', true), 'still');
  assert.equal(pieceMotion(undefined, false), 'still');
});

test('a state shows its picture: a wait is the lit doors on any kind, and only a check has a verdict', () => {
  assert.deepEqual(pictureOf('build', 'live'), { kind: 'build', pose: 'live' });
  assert.deepEqual(pictureOf('build', 'wait'), { kind: 'wait', pose: 'live' });
  assert.deepEqual(pictureOf('understand', 'ok'), { kind: 'understand', pose: 'done' });
  assert.deepEqual(pictureOf('build', 'bad'), { kind: 'build', pose: 'done' });
  assert.deepEqual(pictureOf('wait', 'still'), { kind: 'wait', pose: 'done' });
  assert.deepEqual(pictureOf('test', 'ok'), { kind: 'test', pose: 'ok' });
  assert.deepEqual(pictureOf('test', 'bad'), { kind: 'test', pose: 'bad' });
  assert.deepEqual(pictureOf('test', 'still'), { kind: 'test', pose: 'done' });
});
