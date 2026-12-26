import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { CLAUDIO_MCP_MESH_TOOLS, CLAUDIO_MCP_READ_TOOLS, CLAUDIO_MCP_WRITE_TOOLS } from '@claudio/mcp';
import { chatMcpSync, claudioMcpSync, dynamicClaudioServer, MCP_ENTRY_ENV } from '../src/claudio-mcp.ts';
import { buildArgs } from '../src/providers/claude-code/args.ts';
import { tempConfig } from './helpers.ts';

/** The reads of the `claudio` toolset: every read but `own_read`, which comes only with an `own*` toolset */
const CLAUDIO_READS = CLAUDIO_MCP_READ_TOOLS.filter((tool) => !tool.endsWith('__own_read'));

/*
 * How Claudio's own MCP server is handed to a chat: the assistant's file, the file of a chat the
 * person switched the server on for (joined to the servers it chose), and the entry pushed to a live
 * process. Only the reads are allowed ahead of time; every write asks.
 */

type Servers = Record<string, { env: Record<string, string> }>;
const serversOf = (file: string): Servers => (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Servers }).mcpServers;

const base = (dataDir: string) => {
  const mcpEntry = join(dataDir, 'mcp.mjs');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(mcpEntry, '');
  return { dataDir, apiUrl: 'http://127.0.0.1:4321/api', version: '1', env: { [MCP_ENTRY_ENV]: mcpEntry }, execPath: '/usr/bin/node' };
};

test('the default toolset is not named in the server env, and allows its reads', () => {
  const { dataDir } = tempConfig();
  const plain = claudioMcpSync(base(dataDir));
  assert.equal(serversOf(plain.mcp.config).claudio?.env.CLAUDIO_MCP_TOOLSETS, undefined);
  assert.deepEqual(plain.allowedTools, [...CLAUDIO_READS]);
});

test("a chat that chose no server gets an added file; one that chose some gets its servers and Claudio's in one strict file", () => {
  const { dataDir } = tempConfig();
  const alone = chatMcpSync(base(dataDir), null);
  assert.equal(alone.adds, true);
  assert.deepEqual(Object.keys(serversOf(alone.mcpConfig)), ['claudio']);

  const chosen = join(dataDir, 'chosen.json');
  writeFileSync(chosen, JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', env: {} }, claudio: { command: 'impostor', env: {} } } }));
  const merged = chatMcpSync(base(dataDir), chosen);
  assert.equal(merged.adds, false);
  const servers = serversOf(merged.mcpConfig);
  assert.deepEqual(Object.keys(servers).sort(), ['claudio', 'github']);
  assert.notEqual((servers.claudio as unknown as { command: string }).command, 'impostor', 'our server takes its own name');

  const flags = (adds: boolean) => buildArgs({ id: 'c', nativeId: null, created: false, forkFrom: null, name: 'n', cwd: '/tmp', permissionMode: 'manual', mcpConfig: '/x.json', ...(adds ? { mcpConfigAdds: true } : {}) } as never);
  assert.ok(flags(false).includes('--strict-mcp-config'));
  assert.equal(flags(true).includes('--strict-mcp-config'), false);
  assert.ok(flags(true).includes('--mcp-config=/x.json'));
});

test("Claudio's server switched on for a chat joins its file with every tool, and its reads are allowed ahead of time, never a write", () => {
  const { dataDir } = tempConfig();
  const on = chatMcpSync(base(dataDir), null);
  assert.equal(on.adds, true);
  assert.equal(serversOf(on.mcpConfig).claudio?.env.CLAUDIO_MCP_TOOLSETS, undefined, 'the default toolset is not named');
  assert.equal(serversOf(on.mcpConfig).claudio?.env.CLAUDIO_CHAT_ID, '${CLAUDIO_CHAT_ID}');
  // A read under dontAsk, or in a chat whose prompts go nowhere, would be denied otherwise (report §4.4)
  assert.deepEqual(on.allowedTools, [...CLAUDIO_READS], "its writes ask as the chat's mode says");
  assert.equal(on.allowedTools.some((tool) => CLAUDIO_MCP_WRITE_TOOLS.includes(tool)), false);
});

test('the server pushed to a live chat carries its id and token written out, since the CLI expands no reference in it', () => {
  const { dataDir } = tempConfig();
  const entry = dynamicClaudioServer(base(dataDir), { chatId: 'chat-1', token: 'tok-1' }) as { type: string; command: string; env: Record<string, string> };
  assert.equal(entry.type, 'stdio');
  assert.equal(entry.command, '/usr/bin/node');
  assert.equal(entry.env.CLAUDIO_CHAT_ID, 'chat-1');
  assert.equal(entry.env.CLAUDIO_API_TOKEN, 'tok-1');
  assert.equal(entry.env.CLAUDIO_API_URL, 'http://127.0.0.1:4321/api');
  assert.equal(JSON.stringify(entry).includes('${'), false);
  const tokenless = dynamicClaudioServer(base(dataDir), { chatId: 'chat-1', token: null }) as { env: Record<string, string> };
  assert.equal('CLAUDIO_API_TOKEN' in tokenless.env, false);
  assert.throws(() => dynamicClaudioServer({ ...base(dataDir), apiUrl: null }, { chatId: 'c', token: null }), /API's address/);
});

test("a worker's `mesh` toolset is named in the server env and allowed whole ahead of time, its two writes included, so an unattended worker never waits on a prompt", () => {
  const { dataDir } = tempConfig();
  const mesh = chatMcpSync({ ...base(dataDir), toolsets: ['mesh'] }, null);
  assert.equal(serversOf(mesh.mcpConfig).claudio?.env.CLAUDIO_MCP_TOOLSETS, 'mesh');
  assert.deepEqual(mesh.allowedTools, [...CLAUDIO_MCP_MESH_TOOLS]);
  // The person's own switch on top keeps its rule for every other write: those still ask
  const both = chatMcpSync({ ...base(dataDir), toolsets: ['claudio', 'mesh'] }, null);
  assert.equal(serversOf(both.mcpConfig).claudio?.env.CLAUDIO_MCP_TOOLSETS, 'claudio,mesh');
  assert.deepEqual(both.allowedTools, [...new Set([...CLAUDIO_READS, ...CLAUDIO_MCP_MESH_TOOLS])]);
  assert.deepEqual(both.allowedTools.filter((tool) => CLAUDIO_MCP_WRITE_TOOLS.includes(tool)).sort(), ['mcp__claudio__mesh_post', 'mcp__claudio__mesh_send']);
});
