import type { TelemetryEnvironment } from '@claudio/shared';
import { CHECKED_AT_EGRESS, type FactsSource } from './facts.ts';
import { appFile, EXTERNAL, frameFile } from './frames.ts';
import { looksSecret, UUID } from './patterns.ts';
import { createScrubber, isSystemName } from './scrub.ts';

/*
 * The one shape in which anything leaves an installation. An event is rebuilt from nothing: every
 * field below is read by name, checked, and written into a new object, so what nobody thought of
 * (a request, a header, a local variable, whatever an SDK's next version adds) is absent because
 * nothing copies it. A field that fails its check is left out, never repaired.
 */

export const DISTRIBUTIONS = ['desktop', 'docker', 'docker-headless', 'source'] as const;
export const COMPONENTS = ['server', 'web', 'desktop-shell', 'desktop-daemon', 'mcp'] as const;
export const ENVIRONMENTS = ['production', 'edge', 'development'] as const satisfies readonly TelemetryEnvironment[];
export type { TelemetryEnvironment };
export const AREAS = [
  'accounts',
  'assistant',
  'chats',
  'config',
  'decisions',
  'documents',
  'evals',
  'flow',
  'harnesses',
  'hosts',
  'launcher',
  'mcp',
  'mesh',
  'openai',
  'orchestrations',
  'projects',
  'schedules',
  'server',
  'settings',
  'setup',
  'terminal',
  'updates',
  'usage',
  'work-items',
] as const;
export const LEVELS = ['fatal', 'error', 'warning', 'info'] as const;
export const BREADCRUMB_CATEGORIES = ['log', 'navigation'] as const;
export const OPERATIONS = ['http.server', 'ui.load', 'ui.navigation', 'task'] as const;
/** Who else changed the nodes React owns, on a page's DOM `NotFoundError` (`browser.ts`, `domConflict`) */
const DOM_CONFLICTS = ['translator', 'unknown'] as const;
const PLATFORMS = ['node', 'javascript'] as const;
const OS_NAMES = ['Linux', 'macOS', 'Windows', 'Android', 'iOS', 'ChromeOS'] as const;
const RUNTIME_NAMES = ['node', 'Electron', 'Chrome', 'Edge', 'Firefox', 'Safari'] as const;
const ARCHITECTURES = ['x64', 'arm64', 'arm', 'ia32'] as const;
const SPAN_STATUSES = ['ok', 'cancelled', 'internal_error', 'invalid_argument', 'deadline_exceeded', 'not_found', 'permission_denied', 'resource_exhausted', 'unauthenticated', 'unavailable', 'unknown_error'] as const;

export type Distribution = (typeof DISTRIBUTIONS)[number];
export type Component = (typeof COMPONENTS)[number];
export type TelemetryArea = (typeof AREAS)[number];

export const MAX_BREADCRUMBS = 30;
const MAX_EXCEPTIONS = 5;
const MAX_FRAMES = 50;
const MAX_IMAGES = 100;
const MAX_SPANS = 50;

export interface TelemetryFrame {
  filename: string;
  function?: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}

export interface TelemetryException {
  type: string;
  code?: string;
  value?: string;
  stacktrace?: { frames: TelemetryFrame[] };
}

export interface TelemetryBreadcrumb {
  category: (typeof BREADCRUMB_CATEGORIES)[number];
  message: string;
  level?: (typeof LEVELS)[number];
  timestamp?: number;
}

export interface TelemetryTags {
  distribution?: Distribution;
  component?: Component;
  shell?: string;
  payload?: string;
  route?: string;
  area?: TelemetryArea;
  status?: number;
  code?: string;
  forwarded?: 'true';
  dom_conflict?: (typeof DOM_CONFLICTS)[number];
}

export interface TelemetryContexts {
  os?: { name: string; version?: string; arch?: string };
  runtime?: { name: string; version?: string };
}

/**
 * A constant, the same in every event. Without it Sentry fills `user.ip_address` of a page's event from
 * the connection it arrives on, which is this installation's own.
 */
const SDK = { name: 'claudio', version: '1', settings: { infer_ip: 'never' } } as const;

interface Common {
  /** 32 hex digits, which Sentry asks for and which says nothing */
  event_id: string;
  /** How Sentry reads the stack; `other` would leave the source maps unused */
  platform: (typeof PLATFORMS)[number];
  timestamp?: number;
  release?: string;
  environment?: TelemetryEnvironment;
  tags: TelemetryTags;
  sdk: typeof SDK;
}

export interface TelemetryErrorEvent extends Common {
  type?: undefined;
  level: (typeof LEVELS)[number];
  contexts: TelemetryContexts;
  user?: { id: string };
  exception: { values: TelemetryException[] };
  breadcrumbs?: TelemetryBreadcrumb[];
  fingerprint: string[];
  debug_meta?: { images: { type: 'sourcemap'; debug_id: string; code_file: string }[] };
}

export interface TelemetrySpan {
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  op: (typeof OPERATIONS)[number];
  start_timestamp: number;
  timestamp: number;
  status?: string;
}

export interface TelemetryTransaction extends Common {
  type: 'transaction';
  transaction: string;
  transaction_info: { source: 'route' };
  start_timestamp: number;
  timestamp: number;
  contexts: TelemetryContexts & { trace: { trace_id: string; span_id: string; op: (typeof OPERATIONS)[number]; status?: string } };
  spans: TelemetrySpan[];
}

export type TelemetryEvent = TelemetryErrorEvent | TelemetryTransaction;

/** What the process knows about itself. It wins over what an event says, which another process may have written. */
export interface TelemetryIdentity {
  release?: string | undefined;
  environment?: string | undefined;
  distribution?: string | undefined;
  component?: string | undefined;
  shell?: string | undefined;
  payload?: string | undefined;
}

export interface RebuildOptions {
  facts: FactsSource;
  /** Where this process's own files are: the directory of the bundle, or the web's origin */
  roots?: readonly string[];
  identity?: TelemetryIdentity;
  /** This installation's id, for error events; the one an event carries is never read */
  installId?: string | undefined;
}

export type Rebuild = (raw: unknown) => TelemetryEvent | null;

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? (value as Fields) : {});
const items = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T | undefined => allowed.find((one) => one === value);
const matching = (shape: RegExp, value: unknown): string | undefined => (typeof value === 'string' && shape.test(value) ? value : undefined);
const whole = (value: unknown, min: number, max: number): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined);

/** Seconds, to the millisecond: this century only, so the number is a time and nothing else */
const time = (value: unknown): number | undefined => (typeof value === 'number' && value > 1.7e9 && value < 4.1e9 ? Math.round(value * 1000) / 1000 : undefined);

/** Without the fields that failed their check, so the event reads as it will be sent */
function present<T extends object>(object: T): T {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as T;
}

const VERSION = String.raw`\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)(?:\.\d{1,3})?)?`;
const PLAIN_VERSION = new RegExp(`^${VERSION}$`);
const RELEASE = new RegExp(String.raw`^claudio@${VERSION}(?:\+[0-9a-f]{7,40})?$`);
const HEX_32 = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const NODE_CODE = /^ERR_[A-Z][A-Z0-9_]{1,60}$/;
/** Node's documented codes that start with neither `E` nor `ERR_`. 0.24.0 failed with the first */
const NODE_NAMES: ReadonlySet<string> = new Set(['MODULE_NOT_FOUND', 'ABORT_ERR']);
const CLAUDIO_CODE = /^[a-z][a-z0-9]{0,30}(?:[.-][a-z0-9]{1,30}){0,8}$/;
const ERROR_TYPE = /^[A-Z][A-Za-z0-9]{0,40}$/;
/** `new Chats.#start`, `async Object.<anonymous>`, `run [as next]`: names joined by dots, each of which could be a name in a source file */
const NAME = String.raw`(?:[A-Za-z_$#][\w$]{0,60}|<[a-z_]{1,30}>)`;
const FUNCTION = new RegExp(String.raw`^(?:(?:async|new) )?${NAME}(?:\.${NAME}){0,5}(?: \[as ${NAME}\])?$`);
const METHOD = '(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)';
const ROUTE = new RegExp(String.raw`^(?:${METHOD} )?/(?:[\w:.*?-]+(?:/[\w:.*?-]+)*)?$`);

function newEventId(): string {
  // Not randomUUID: a browser only has it on https, and a phone reaches the server over the LAN on http
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** `Linux 7.0.0-48-generic` says which machine it is; `7` says enough */
const major = (value: unknown): string | undefined => (typeof value === 'string' || typeof value === 'number' ? /^v?(\d{1,3})(?![\d])/.exec(String(value))?.[1] : undefined);

export function createRebuilder({ facts, roots = [], identity = {}, installId }: RebuildOptions): Rebuild {
  const scrub = createScrubber({ facts, roots });
  const known = facts === CHECKED_AT_EGRESS ? undefined : { codes: new Set(facts.codes), prefixes: new Set(facts.codePrefixes), types: new Set(facts.errorTypes), routes: new Set(facts.routes) };

  const errorType = (value: unknown): string => {
    const type = matching(ERROR_TYPE, value);
    // The name is a property anybody can set, so it has to be a class the source knows
    return type !== undefined && (known === undefined || known.types.has(type)) ? type : 'Error';
  };

  const errorCode = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined;
    if (isSystemName(value) || NODE_NAMES.has(value) || NODE_CODE.test(value)) return value;
    if (!CLAUDIO_CODE.test(value)) return undefined;
    if (known === undefined || known.codes.has(value)) return value;
    // `terminal.<reason>`: the code is put together at run time, both halves are in the source
    const dot = value.indexOf('.');
    return known.prefixes.has(value.slice(0, dot)) && known.codes.has(value.slice(dot + 1)) ? value : undefined;
  };

  /** A route as its template. `/api` is where the server mounts them all; the list has them without it */
  const route = (value: unknown): string | undefined => {
    const template = matching(ROUTE, value);
    return template !== undefined && (known === undefined || known.routes.has(template.replace(/^([A-Z]+ )\/api(?=\/)/, '$1'))) ? template : undefined;
  };

  const frame = (raw: unknown): TelemetryFrame => {
    const { filename, abs_path, function: name, lineno, colno, in_app } = fields(raw);
    const file = typeof filename === 'string' ? filename : typeof abs_path === 'string' ? abs_path : '';
    const rewritten = frameFile(file, roots);
    // The code of a file that is not ours has names we cannot vouch for
    const called = rewritten === EXTERNAL ? undefined : matching(FUNCTION, name);
    return present<TelemetryFrame>({
      filename: rewritten,
      ...(called !== undefined && !looksSecret(called) ? { function: called } : {}),
      ...(rewritten === EXTERNAL ? {} : present({ lineno: whole(lineno, 0, 1e7), colno: whole(colno, 0, 1e8) })),
      in_app: rewritten.startsWith('app:///') && !rewritten.includes('/node_modules/') && in_app !== false,
    });
  };

  const exception = (raw: unknown): TelemetryException => {
    const { type, code, value, stacktrace } = fields(raw);
    const frames = items(fields(stacktrace).frames).slice(-MAX_FRAMES).map(frame);
    return present<TelemetryException>({
      type: errorType(type),
      ...present({ code: errorCode(code) }),
      ...(typeof value === 'string' && value !== '' ? { value: scrub(value) } : {}),
      ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
    });
  };

  const breadcrumb = (raw: unknown): TelemetryBreadcrumb | undefined => {
    const { category, message, level, timestamp } = fields(raw);
    const kind = oneOf(BREADCRUMB_CATEGORIES, category);
    if (kind === undefined || typeof message !== 'string') return undefined;
    const text = kind === 'navigation' ? route(message) : scrub(message);
    if (text === undefined || text === '') return undefined;
    return present<TelemetryBreadcrumb>({ category: kind, message: text, ...present({ level: oneOf(LEVELS, level), timestamp: time(timestamp) }) });
  };

  const image = (raw: unknown): { type: 'sourcemap'; debug_id: string; code_file: string }[] => {
    const { type, debug_id, code_file } = fields(raw);
    const id = matching(UUID, debug_id);
    // The very name its frames carry: that is how Sentry pairs a frame with its map
    const file = typeof code_file === 'string' ? appFile(code_file, roots) : undefined;
    return type === 'sourcemap' && id !== undefined && file !== undefined ? [{ type, debug_id: id, code_file: file }] : [];
  };

  const tags = (raw: Fields, code: string | undefined): TelemetryTags => {
    const said = fields(raw.tags);
    const status = whole(Number(said.status), 100, 599);
    return present<TelemetryTags>(
      present({
        distribution: oneOf(DISTRIBUTIONS, identity.distribution ?? said.distribution),
        component: oneOf(COMPONENTS, identity.component ?? said.component),
        shell: matching(PLAIN_VERSION, identity.shell ?? said.shell),
        payload: matching(PLAIN_VERSION, identity.payload ?? said.payload),
        route: route(said.route),
        area: oneOf(AREAS, said.area),
        status,
        code,
        forwarded: String(said.forwarded) === 'true' ? 'true' : undefined,
        dom_conflict: oneOf(DOM_CONFLICTS, said.dom_conflict),
      }) as TelemetryTags,
    );
  };

  const contexts = (raw: Fields): TelemetryContexts => {
    const { os, runtime } = fields(raw.contexts);
    const osName = oneOf(OS_NAMES, fields(os).name);
    const runtimeName = oneOf(RUNTIME_NAMES, fields(runtime).name);
    return {
      ...(osName ? { os: { name: osName, ...present({ version: major(fields(os).version), arch: oneOf(ARCHITECTURES, fields(os).arch) }) } as NonNullable<TelemetryContexts['os']> } : {}),
      ...(runtimeName ? { runtime: { name: runtimeName, ...present({ version: major(fields(runtime).version) }) } as NonNullable<TelemetryContexts['runtime']> } : {}),
    };
  };

  const common = (raw: Fields, code?: string): Common =>
    present<Common>({
      event_id: matching(HEX_32, raw.event_id) ?? newEventId(),
      platform: oneOf(PLATFORMS, raw.platform) ?? 'javascript',
      ...present({
        timestamp: time(raw.timestamp),
        release: matching(RELEASE, identity.release ?? raw.release),
        environment: oneOf(ENVIRONMENTS, identity.environment ?? raw.environment),
      }),
      tags: tags(raw, code),
      sdk: SDK,
    });

  const errorEvent = (raw: Fields): TelemetryErrorEvent | null => {
    const values = items(fields(raw.exception).values).slice(-MAX_EXCEPTIONS).map(exception);
    // Sentry keeps the causes first and the error that was caught last
    const caught = values.at(-1);
    if (caught === undefined) return null;
    const breadcrumbs = items(raw.breadcrumbs).slice(-MAX_BREADCRUMBS).map(breadcrumb).filter((crumb) => crumb !== undefined);
    const images = items(fields(raw.debug_meta).images).slice(0, MAX_IMAGES).flatMap(image);
    const id = matching(UUID, installId);
    return {
      ...common(raw, caught.code),
      level: oneOf(LEVELS, raw.level) ?? 'error',
      contexts: contexts(raw),
      ...(id !== undefined ? { user: { id } } : {}),
      exception: { values },
      ...(breadcrumbs.length > 0 ? { breadcrumbs } : {}),
      fingerprint: fingerprint(caught),
      ...(images.length > 0 ? { debug_meta: { images } } : {}),
    };
  };

  const span = (raw: unknown): TelemetrySpan[] => {
    const { span_id, trace_id, parent_span_id, op, start_timestamp, timestamp, status } = fields(raw);
    const checked = { span_id: matching(SPAN_ID, span_id), trace_id: matching(HEX_32, trace_id), op: oneOf(OPERATIONS, op), start_timestamp: time(start_timestamp), timestamp: time(timestamp) };
    if (Object.values(checked).includes(undefined)) return [];
    return [{ ...(checked as TelemetrySpan), ...present({ parent_span_id: matching(SPAN_ID, parent_span_id), status: oneOf(SPAN_STATUSES, status) }) }];
  };

  const transaction = (raw: Fields): TelemetryTransaction | null => {
    const name = route(raw.transaction);
    const [root] = span({ ...fields(fields(raw.contexts).trace), start_timestamp: raw.start_timestamp, timestamp: raw.timestamp });
    if (name === undefined || root === undefined) return null;
    return {
      ...common(raw),
      type: 'transaction',
      transaction: name,
      transaction_info: { source: 'route' },
      start_timestamp: root.start_timestamp,
      timestamp: root.timestamp,
      contexts: { ...contexts(raw), trace: { trace_id: root.trace_id, span_id: root.span_id, op: root.op, ...(root.status !== undefined ? { status: root.status } : {}) } },
      spans: items(raw.spans).slice(0, MAX_SPANS).flatMap(span),
    };
  };

  return (raw) => {
    try {
      const event = fields(raw);
      if (event.type === 'transaction') return transaction(event);
      return event.type === undefined ? errorEvent(event) : null;
    } catch {
      // A getter that throws, a proxy: an event that cannot be read is not sent
      return null;
    }
  };
}

/**
 * What makes two reports the same one, for Sentry's grouping and for the cap on repeated reports. In
 * a web chunk only the file's own name counts: its hash and its functions' names change in every build.
 */
export function fingerprint({ type, code, stacktrace }: TelemetryException): string[] {
  const top = stacktrace?.frames.findLast((frame) => frame.in_app);
  const web = top?.filename.startsWith('app:///assets/') === true;
  const where = top === undefined ? '' : web ? top.filename.replace(/-[\w-]{8}\.js$/, '.js') : `${top.filename}:${top.function ?? ''}`;
  return [type, code ?? '', where];
}

/** `toTelemetryEvent` of the plan, for one event; a process that rebuilds many keeps a `createRebuilder` */
export const toTelemetryEvent = (raw: unknown, options: RebuildOptions): TelemetryEvent | null => createRebuilder(options)(raw);
