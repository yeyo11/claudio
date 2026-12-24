import type { ApiCopy } from '@/i18n/api.en.ts';
import { bodySchema, type Operation, refName, type Schema } from './spec.ts';

/**
 * A route's documentation and the schemas of a tag's page, written as HTML text at build time.
 *
 * The busiest tags name a few hundred schemas. Drawn as React elements, every one of them is in the
 * page twice: once as HTML and once more, about twice as long, in the payload Next inlines for
 * hydration, which put the Chats page at 2.3 MB. Nothing here is interactive (the folds are
 * `<details>`), so it goes into the page as one string, which the payload carries once and short.
 */

type Labels = ApiCopy['tag'];

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The element a component is drawn in on a tag's page */
export const schemaId = (name: string) => `schema-${name}`;

const literal = (value: unknown) => esc(JSON.stringify(value));

/** `code`, **strong** and the `{@link Name}` the TypeScript comments carry into the schemas */
export function inlineHtml(text: string): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|\{@link\s+([^}\s]+)\s*\}/g)) {
    const at = match.index ?? 0;
    out += esc(text.slice(last, at));
    const [, code, strong, link] = match;
    if (code !== undefined) out += `<code>${esc(code)}</code>`;
    else if (strong !== undefined) out += `<strong>${esc(strong)}</strong>`;
    else if (link !== undefined) out += `<code>${esc(link)}</code>`;
    last = at + match[0].length;
  }
  return out + esc(text.slice(last));
}

/** A description of the document, in English whatever the page's language */
export function proseHtml(text: string | undefined): string {
  if (!text?.trim()) return '';
  const paras = text
    .trim()
    .split(/\n{2,}/)
    .map((p) => inlineHtml(p.replace(/\s*\n\s*/g, ' ')));
  // Attributes without quotes where a value allows it: the page carries this text twice, the second
  // time with every quote escaped (see above)
  return paras.length === 1 ? `<p lang=en>${paras[0]}</p>` : `<div lang=en>${paras.map((p) => `<p>${p}</p>`).join('')}</div>`;
}

/** Whether a schema is an object written in place, whose fields are drawn under the one that holds it */
const inlineObject = (s: Schema | undefined): s is Schema & { properties: Record<string, Schema> } => !!s && !s.$ref && !!s.properties;

/**
 * A schema as a type expression, TypeScript-like because the components are generated from
 * TypeScript. With `link`, a component's name links to where the page draws it, and is recorded in
 * `named` so the page knows which ones to draw.
 */
export function typeHtml(schema: Schema | undefined, named?: Set<string>): string {
  if (!schema) return 'unknown';
  if (schema.$ref) {
    const name = refName(schema.$ref);
    if (!named) return esc(name);
    named.add(name);
    return `<a href="#${schemaId(name)}">${esc(name)}</a>`;
  }
  if (schema.const !== undefined) return literal(schema.const);
  if (schema.enum) return schema.enum.map(literal).join(' | ');
  const union = schema.anyOf ?? schema.oneOf;
  if (union) return union.map((s) => typeHtml(s, named)).join(' | ');
  if (schema.allOf) return schema.allOf.map((s) => typeHtml(s, named)).join(' &amp; ');
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  if (schema.type === 'array') {
    const items = typeHtml(schema.items, named);
    return schema.items && (schema.items.anyOf ?? schema.items.oneOf ?? schema.items.enum) ? `(${items})[]` : `${items}[]`;
  }
  if (!schema.properties && schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    return `Record&lt;string, ${typeHtml(schema.additionalProperties, named)}&gt;`;
  }
  return esc(schema.type ?? (schema.properties ? 'object' : 'unknown'));
}

function fieldsHtml(schema: Schema & { properties: Record<string, Schema> }, labels: Labels, named: Set<string>, depth: number): string {
  const required = new Set(schema.required ?? []);
  const entries = Object.entries(schema.properties);
  if (entries.length === 0) return `<p class=api-muted>${esc(labels.noFields)}</p>`;
  const rows = entries.map(([name, field]) => {
    const nested = inlineObject(field) ? field : field.type === 'array' && inlineObject(field.items) ? field.items : undefined;
    const marks = `${required.has(name) ? ` <small>${esc(labels.required)}</small>` : ''}${field.deprecated ? ` <small>${esc(labels.deprecated)}</small>` : ''}`;
    return `<li><p><code>${esc(name)}</code> <code>${typeHtml(field, named)}</code>${marks}</p>${proseHtml(field.description)}${nested && depth < 4 ? fieldsHtml(nested, labels, named, depth + 1) : ''}</li>`;
  });
  return `<ul class=api-fields>${rows.join('')}</ul>`;
}

/** What a schema holds: its fields, the shapes it may take, or the values it allows */
export function schemaHtml(schema: Schema | undefined, labels: Labels, named: Set<string>): string {
  if (!schema) return '';
  const union = schema.anyOf ?? schema.oneOf;
  let body: string;
  if (inlineObject(schema)) body = fieldsHtml(schema, labels, named, 0);
  else if (union && union.length > 1) {
    const variants = union.map((v) => `<li><p><code>${typeHtml(v, named)}</code></p>${v.$ref ? '' : proseHtml(v.description)}${inlineObject(v) ? fieldsHtml(v, labels, named, 1) : ''}</li>`);
    body = `<p class=api-muted>${esc(labels.oneOf)}</p><ul class="api-fields api-variants">${variants.join('')}</ul>`;
  } else if (schema.enum && schema.enum.length > 1) {
    body = `<p class=api-muted>${esc(labels.values)}</p><p class=api-values>${schema.enum.map((v) => `<code>${literal(v)}</code>`).join('')}</p>`;
  } else body = `<p class=api-type><code>${typeHtml(schema, named)}</code></p>`;
  return `<div class=api-schema>${proseHtml(schema.description)}${body}</div>`;
}

/** A fold: closed until the reader opens it */
const fold = (summary: string, content: string, id?: string) => `<details class=api-fold${id ? ` id="${id}"` : ''}><summary>${summary}</summary>${content}</details>`;

/**
 * A route's body or response. A component is drawn once, in the page's schemas section, and the
 * route's fold borrows that drawing when it is opened (ApiFolds), so a shape twenty routes answer
 * with is not in the page twenty times; without a script the fold links to it. A shape written in
 * the route itself is drawn in place.
 */
function bodyFold(head: string, schema: Schema | undefined, labels: Labels, named: Set<string>): string {
  if (schema?.$ref) {
    const name = refName(schema.$ref);
    named.add(name);
    return `<details class=api-fold data-schema="${esc(name)}"><summary>${head}</summary><p class=api-fold-link><a href="#${schemaId(name)}">${esc(name)}</a></p></details>`;
  }
  return fold(head, schemaHtml(schema, labels, named));
}

/**
 * Everything of a route between its title and its example: the summary, the description, the
 * parameters, the request body and each response, the bodies folded. The components these name
 * inside their fields are added to `named`.
 */
export function operationHtml(op: Operation, labels: Labels, named: Set<string>): string {
  let html = `<p class=api-summary><span lang=en>${esc(op.summary)}</span>${op.deprecated ? ` <small>${esc(labels.deprecated)}</small>` : ''}</p>`;
  html += proseHtml(op.description);
  const params = op.parameters ?? [];
  if (params.length > 0) {
    const rows = params.map(
      (p) =>
        `<li><p><code>${esc(p.name)}</code> <code>${typeHtml(p.schema, named)}</code> <small>${esc(labels.in[p.in])}</small>${p.required ? ` <small>${esc(labels.required)}</small>` : ''}</p>${proseHtml(p.description)}</li>`,
    );
    html += `<h3>${esc(labels.parameters)}</h3><ul class=api-fields>${rows.join('')}</ul>`;
  }
  const body = bodySchema(op.requestBody?.content);
  if (body) {
    html += `<h3>${esc(labels.requestBody)}</h3>`;
    html += bodyFold(`<code>${typeHtml(body.schema)}</code> <span class=api-muted>${esc(body.type)}</span>`, body.schema, labels, named);
  }
  const responses = Object.entries(op.responses ?? {});
  if (responses.length > 0) {
    const items = responses.map(([status, response]) => {
      const content = bodySchema(response.content);
      const type = content ? ` <code class=api-muted>${content.type === 'application/json' ? typeHtml(content.schema) : esc(content.type)}</code>` : '';
      const head = `<code class=api-status>${esc(status)}</code> <span lang=en>${inlineHtml(response.description ?? '')}</span>${type}`;
      return content?.schema ? bodyFold(head, content.schema, labels, named) : `<p class="api-fold api-fold-plain">${head}</p>`;
    });
    html += `<h3>${esc(labels.responses)}</h3><div class=api-folds>${items.join('')}</div>`;
  }
  return html;
}

/**
 * The schemas section of a tag's page: every component the routes name, and the ones those name in
 * turn, once each, folded.
 */
export function schemasHtml(start: Set<string>, components: Record<string, Schema>, labels: Labels): string {
  const drawn = new Map<string, string>();
  const queue = [...start];
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    if (drawn.has(name)) continue;
    const more = new Set<string>();
    drawn.set(name, fold(`<code>${esc(name)}</code>`, schemaHtml(components[name], labels, more), schemaId(name)));
    for (const next of more) if (!drawn.has(next)) queue.push(next);
  }
  return [...drawn.keys()]
    .sort()
    .map((name) => drawn.get(name) ?? '')
    .join('');
}
