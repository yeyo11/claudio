import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The API's OpenAPI 3.1 document, as `pnpm --filter @claudio/api openapi:export` writes it. It is
 * committed beside this file and a test compares it with a fresh export, so the reference is drawn
 * from the routes as they are; nothing on the site is written about a route by hand.
 *
 * Read from disk at build time rather than imported: a 2.5 MB JSON module would be typed whole by
 * the compiler and bundled into every page that touches it.
 */
export const OPENAPI_FILE = join(process.cwd(), 'src', 'api', 'openapi.json');

export interface Schema {
  $ref?: string;
  type?: string | string[];
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  additionalProperties?: boolean | Schema;
  minItems?: number;
  maxItems?: number;
  deprecated?: boolean;
}

export interface Parameter {
  name: string;
  in: 'path' | 'query' | 'header' | 'cookie';
  required?: boolean;
  description?: string;
  schema?: Schema;
}

interface Media {
  schema?: Schema;
}

export interface Response {
  description?: string;
  content?: Record<string, Media>;
}

interface RawOperation {
  summary: string;
  description?: string;
  tags: string[];
  deprecated?: boolean;
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content?: Record<string, Media> };
  responses?: Record<string, Response>;
}

interface Document {
  info: { title: string; version: string; description?: string };
  tags: { name: string; description?: string }[];
  paths: Record<string, Record<string, RawOperation>>;
  components: { schemas: Record<string, Schema> };
}

export interface Operation extends RawOperation {
  method: string;
  path: string;
  /** Its element's id on its tag's page, unique across the document */
  anchor: string;
  /** The slug of its first tag: the page it is drawn on */
  tag: string;
}

export interface Tag {
  name: string;
  slug: string;
  description?: string;
  operations: Operation[];
}

/** The order the reference lists methods in, within one path */
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

let cached: { doc: Document; tags: Tag[]; operations: Operation[] } | undefined;

/** A tag's address within /api/: `Projects & sessions` → `projects-sessions` */
export const tagSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const anchorOf = (method: string, path: string) =>
  `${method}-${path.replace(/^\/api\//, '').replace(/[{}]/g, '')}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-$/, '');

function load() {
  if (cached) return cached;
  const doc = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as Document;
  const operations: Operation[] = [];
  for (const [path, methods] of Object.entries(doc.paths)) {
    const entries = Object.entries(methods).sort(([a], [b]) => METHODS.indexOf(a) - METHODS.indexOf(b));
    for (const [method, op] of entries) {
      const first = op.tags[0];
      if (!first) throw new Error(`${method.toUpperCase()} ${path} has no tag`);
      operations.push({ ...op, method, path, anchor: anchorOf(method, path), tag: tagSlug(first) });
    }
  }
  // The document's own order of tags, which is the API's order of sections; a tag only routes use
  // still gets its page. A tag no route carries has nothing to draw, so it has no page.
  const names = [...doc.tags.map((t) => t.name), ...new Set(operations.map((o) => o.tags[0] ?? ''))];
  const tags: Tag[] = [];
  for (const name of new Set(names)) {
    const slug = tagSlug(name);
    const ops = operations.filter((o) => o.tag === slug);
    if (ops.length === 0) continue;
    tags.push({ name, slug, description: doc.tags.find((t) => t.name === name)?.description, operations: ops });
  }
  cached = { doc, tags, operations };
  return cached;
}

export const apiTags = (): Tag[] => load().tags;
export const allOperations = (): Operation[] => load().operations;
export const components = (): Record<string, Schema> => load().doc.components.schemas;

/** A tag's page, within the reference, without the language's prefix */
export const tagPath = (slug: string) => `/api/${slug}/`;

/** Every tag's page, for the sitemap and the tests that list the site's pages */
export const apiTagPaths = (): string[] => apiTags().map((t) => tagPath(t.slug));

export function apiTag(slug: string): Tag {
  const found = load().tags.find((t) => t.slug === slug);
  if (!found) throw new Error(`the OpenAPI document has no tag whose slug is ${slug}`);
  return found;
}

/** The name of the component a `$ref` points at */
export const refName = (ref: string) => ref.slice(ref.lastIndexOf('/') + 1);

/** Every component a value names, directly or through the components it names */
export function referencedSchemas(value: unknown, into = new Set<string>()): Set<string> {
  const schemas = components();
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const item of v) walk(item);
      return;
    }
    for (const [key, child] of Object.entries(v)) {
      if (key === '$ref' && typeof child === 'string') {
        const name = refName(child);
        if (into.has(name)) continue;
        into.add(name);
        walk(schemas[name]);
      } else walk(child);
    }
  };
  walk(value);
  return into;
}

/** The schema a request or response sends as JSON (or as an event stream) */
export function bodySchema(content: Record<string, Media> | undefined): { type: string; schema?: Schema } | undefined {
  if (!content) return undefined;
  const [type, media] = Object.entries(content)[0] ?? [];
  return type ? { type, schema: media?.schema } : undefined;
}

/** A schema with every `$ref` at its top followed: what a body's shape is */
export function resolved(schema: Schema | undefined): Schema | undefined {
  let current = schema;
  for (let hops = 0; current?.$ref && hops < 20; hops++) current = components()[refName(current.$ref)];
  return current;
}

/** A value of the right shape for a placeholder: never an example value nobody wrote */
function placeholder(schema: Schema | undefined, depth = 0): unknown {
  const s = resolved(schema);
  if (!s || depth > 2) return null;
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum[0];
  const variant = s.anyOf ?? s.oneOf;
  if (variant?.length) return placeholder(variant.find((v) => v.type !== 'null') ?? variant[0], depth);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  if (type === 'string') return 'string';
  if (type === 'number' || type === 'integer') return 0;
  if (type === 'boolean') return false;
  if (type === 'array') return [];
  if (type === 'object' || s.properties) {
    const out: Record<string, unknown> = {};
    for (const name of s.required ?? []) out[name] = placeholder(s.properties?.[name], depth + 1);
    return out;
  }
  return null;
}

/** A shell-safe single-quoted word */
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * The call as curl, against the API of the Claudio that runs the reader's chat (`$CLAUDIO_API_URL`
 * already ends in `/api`) with the bearer token. Path parameters stay as the path names them; a body
 * holds only its required fields, with placeholders of their type.
 */
export function curlExample(op: Operation): string {
  const params = op.parameters ?? [];
  const query = params
    .filter((p) => p.in === 'query' && p.required)
    .map((p) => `${p.name}={${p.name}}`)
    .join('&');
  const url = `$CLAUDIO_API_URL${op.path.replace(/^\/api/, '')}${query ? `?${query}` : ''}`;
  const stream = Object.values(op.responses ?? {}).some((r) => r.content && 'text/event-stream' in r.content);
  const body = bodySchema(op.requestBody?.content);
  const lines = [`curl ${stream ? '-N' : '-s'}${op.method === 'get' || (op.method === 'post' && body) ? '' : ` -X ${op.method.toUpperCase()}`} "${url}"`];
  lines.push(`-H "Authorization: Bearer $CLAUDIO_API_TOKEN"`);
  for (const p of params.filter((p) => p.in === 'header' && p.required)) lines.push(`-H ${quote(`${p.name}: {${p.name}}`)}`);
  if (body) {
    lines.push(`-H 'content-type: ${body.type}'`);
    lines.push(`-d ${quote(JSON.stringify(placeholder(body.schema) ?? {}))}`);
  }
  return lines.join(' \\\n  ');
}

/**
 * What the reference's search box reads: one row per route, `[method, path, summary, tag, anchor]`.
 * Rows rather than objects keep the file small enough to fetch on the first keystroke.
 */
export type SearchRow = [method: string, path: string, summary: string, tag: string, anchor: string];

export function searchIndex(): { routes: SearchRow[] } {
  return {
    routes: allOperations().map((o) => [o.method.toUpperCase(), o.path, o.summary, o.tag, o.anchor]),
  };
}

/** Where the index is served: one file for every language, as the summaries are in English */
export const SEARCH_INDEX_PATH = '/api/search.json';
