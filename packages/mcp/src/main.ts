// Claudio's own MCP server: JSON-RPC 2.0 over stdio, one message per line, answered from the REST API
// of the Claudio that started the chat. The CLI starts it from the file passed with --mcp-config.
import { createInterface } from 'node:readline';
import { apiUrlFrom, createClient } from './client.ts';
import { CLAUDIO_MCP_TOOLSETS_ENV, toolsetsFrom } from './names.ts';
import { createServer, internalError, toolsFor } from './server.ts';
import { createMcpTelemetry } from './telemetry.ts';

/** Longest the process waits for its last report at the end; a report is one request to the local API */
const DRAIN_MS = 3_000;

const baseUrl = apiUrlFrom(process.env.CLAUDIO_API_URL);
if (!baseUrl) {
  process.stderr.write('claudio-mcp: CLAUDIO_API_URL is not set; this server only talks to the Claudio that started the chat\n');
  process.exit(1);
}

// Reports go through the API's tunnel, so they leave under the installation's consent and nowhere else
const telemetry = createMcpTelemetry({
  baseUrl,
  token: process.env.CLAUDIO_API_TOKEN,
  env: process.env,
  stderr: (line) => process.stderr.write(`${line}\n`),
});

const server = createServer({
  api: createClient({ baseUrl, token: process.env.CLAUDIO_API_TOKEN, chatId: process.env.CLAUDIO_CHAT_ID }),
  version: process.env.CLAUDIO_VERSION || 'unknown',
  // Claudio names the toolsets in the chat's config when they are not the default
  tools: toolsFor(toolsetsFrom(process.env[CLAUDIO_MCP_TOOLSETS_ENV])),
});

// The CLI closing its end while a reply is on its way is the CLI going away, not a fault of ours
process.stdout.on('error', () => process.exit(0));

// Requests are answered in the order they came, so a slow call cannot reorder the replies' lines.
// Each line is caught on its own: one that throws is answered as an internal error and the next
// line is still read, rather than an unhandled rejection ending the server under the CLI.
let queue: Promise<void> = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  queue = queue.then(async () => {
    let out: string | undefined;
    try {
      out = await server.handleLine(line);
    } catch (err) {
      process.stderr.write(`claudio-mcp: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      telemetry.report(err);
      out = internalError(line);
    }
    if (out !== undefined) process.stdout.write(`${out}\n`);
  });
});
// stdin closing is how the CLI ends the server; let the queue drain first
// A report still on its way is given a moment to leave: the process would otherwise end under it
lines.on('close', () => void queue.then(() => telemetry.drain(DRAIN_MS)).then(() => process.exit(0)));
