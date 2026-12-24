/**
 * The front matter of a content file: flat `key: value` lines between two `---` lines. Only what a
 * guide needs (strings and numbers), so no YAML library joins the site for four fields.
 */
export interface FrontMatter {
  data: Record<string, string>;
  body: string;
}

export function parseFrontMatter(source: string, file = 'a content file'): FrontMatter {
  const text = source.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) throw new Error(`${file} has no front matter: it must start with a --- line`);
  const end = text.indexOf('\n---', 4);
  if (end < 0) throw new Error(`${file}: the front matter is never closed with a --- line`);
  const data: Record<string, string> = {};
  for (const [i, raw] of text.slice(4, end).split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!match?.[1]) throw new Error(`${file}: front matter line ${i + 2} is not "key: value": ${raw}`);
    data[match[1]] = unquote(match[2] ?? '');
  }
  const after = text.indexOf('\n', end + 4);
  return { data, body: after < 0 ? '' : text.slice(after + 1) };
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.startsWith('"') ? (JSON.parse(v) as string) : v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}
