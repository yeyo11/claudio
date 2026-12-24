/** The directory this process's bundle would run from */
export const ROOT = '/opt/claudio/dist';

/** An error event with everything an SDK, or a mistake of ours, could put on it */
export const rawError = (): Record<string, unknown> => ({
  event_id: '0123456789abcdef0123456789abcdef',
  platform: 'node',
  level: 'error',
  timestamp: 1_797_000_000.1234,
  release: 'claudio@0.25.0',
  environment: 'production',
  dist: 'one',
  server_name: 'host',
  message: 'a message of its own',
  logentry: { message: 'formatted %s', params: ['value'] },
  transaction: '/chats/abc',
  logger: 'root',
  modules: { fastify: '5.0.0' },
  tags: { distribution: 'desktop', component: 'server', shell: '0.24.0', payload: '0.25.0', route: 'GET /chats/:id', area: 'chats', status: 500, forwarded: true, other: 'tag' },
  user: { id: 'their-own', email: 'mail', username: 'name', ip_address: '{{auto}}', geo: { city: 'city' } },
  request: { url: 'url', method: 'GET', headers: { authorization: 'Bearer', cookie: 'c=1' }, cookies: { c: '1' }, data: { prompt: 'text' }, query_string: 'q=1', env: { HOME: 'home' } },
  extra: { argv: ['node', 'server'], state: { chat: { title: 'title' } } },
  contexts: {
    os: { name: 'Linux', version: '7.0.0-48-generic', kernel_version: '7.0.0-48-generic', build: '1', arch: 'x64' },
    runtime: { name: 'node', version: 'v24.22.1', raw_description: 'raw' },
    device: { name: 'device', arch: 'x64', memory_size: 1 },
    app: { app_start_time: 'then', app_name: 'name' },
    trace: { trace_id: '0123456789abcdef0123456789abcdef', span_id: '0123456789abcdef', data: { url: 'url' } },
    state: { type: 'redux', value: { a: 'b' } },
  },
  exception: {
    values: [
      {
        type: 'Error',
        code: 'ENOENT',
        value: "ENOENT: no such file or directory, open '/etc/x'",
        stacktrace: { frames: [{ filename: 'node:internal/fs/promises', function: 'open', lineno: 639, colno: 25, in_app: false }] },
      },
      {
        type: 'TypeError',
        value: 'the wrapper around it',
        module: 'module',
        thread_id: 1,
        mechanism: { type: 'generic', handled: false, data: { a: 'b' } },
        stacktrace: {
          frames: [
            { filename: '/srv/other/tool.js', abs_path: '/srv/other/tool.js', function: 'run', lineno: 3, colno: 4, in_app: true, vars: { secret: 'value' }, context_line: 'const a = 1', pre_context: ['before'], post_context: ['after'] },
            { filename: `${ROOT}/server.mjs`, abs_path: `${ROOT}/server.mjs`, module: 'server', function: 'Chats.start', lineno: 1200, colno: 7, in_app: true, vars: { prompt: 'value' } },
          ],
        },
      },
    ],
  },
  threads: { values: [{ id: 1, name: 'main', stacktrace: { frames: [{ filename: 'x' }] } }] },
  breadcrumbs: [
    { type: 'default', category: 'log', level: 'warning', timestamp: 1_797_000_000, message: 'slow request', data: { url: 'url' } },
    { category: 'navigation', timestamp: 1_797_000_001, message: '/chats/:id', data: { from: '/chats/a', to: '/chats/b' } },
    { category: 'fetch', message: 'GET somewhere', data: { url: 'url' } },
    { category: 'console', message: 'printed' },
  ],
  fingerprint: ['theirs'],
  debug_meta: { images: [{ type: 'sourcemap', debug_id: '550e8400-e29b-41d4-a716-446655440000', code_file: `${ROOT}/server.mjs`, debug_file: '/build/server.mjs.map' }], sdk_info: { sdk_name: 'sdk' } },
  sdk: { name: 'sentry.javascript', integrations: ['one'], packages: [{ name: 'npm' }], settings: { infer_ip: 'auto' } },
  spans: [],
  attachments: [{ filename: 'chat.jsonl', data: 'text' }],
  measurements: { lcp: { value: 1 } },
  sdkProcessingMetadata: { request: { url: 'url' } },
});

export const rawTransaction = (): Record<string, unknown> => ({
  event_id: 'abcdef0123456789abcdef0123456789',
  type: 'transaction',
  platform: 'node',
  transaction: 'GET /chats/:id',
  transaction_info: { source: 'url' },
  start_timestamp: 1_797_000_000,
  timestamp: 1_797_000_000.25,
  release: 'claudio@0.25.0',
  environment: 'production',
  tags: { component: 'server', route: 'GET /chats/:id', status: 200 },
  user: { id: 'their-own', ip_address: 'ip' },
  request: { url: 'url', headers: { host: 'host' } },
  contexts: { trace: { trace_id: '0123456789abcdef0123456789abcdef', span_id: '0123456789abcdef', op: 'http.server', status: 'ok', description: 'text', data: { 'http.url': 'url' }, origin: 'manual' } },
  spans: [
    { span_id: 'fedcba9876543210', trace_id: '0123456789abcdef0123456789abcdef', parent_span_id: '0123456789abcdef', op: 'task', status: 'ok', start_timestamp: 1_797_000_000.1, timestamp: 1_797_000_000.2, description: 'SELECT * FROM chats', data: { 'db.statement': 'SELECT' }, tags: { a: 'b' } },
    { span_id: 'fedcba9876543211', trace_id: '0123456789abcdef0123456789abcdef', op: 'db.query', start_timestamp: 1_797_000_000.1, timestamp: 1_797_000_000.2, description: 'SELECT' },
  ],
  measurements: { ttfb: { value: 3 } },
});
