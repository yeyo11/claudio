/**
 * Syntax colour for the code of a guide, in the tokens' muted palette (`--sx-*`): keywords, strings,
 * numbers, names and comments, nothing finer. packages/ui's highlighter paints with the GitHub
 * themes' colours (and loads its languages lazily, for a browser), while a guide is drawn once at
 * build time and has to sit with the rest of the site, so this small one covers what guides show:
 * shell, JSON, YAML, TOML and TypeScript or JavaScript.
 */
export type Role = 'kw' | 'str' | 'num' | 'com' | 'fn' | 'type';
export interface Token {
  text: string;
  role?: Role;
}

type Family = 'shell' | 'json' | 'yaml' | 'toml' | 'script';

const FAMILIES: Record<string, Family> = {
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shell: 'shell',
  console: 'shell',
  json: 'json',
  jsonc: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ts: 'script',
  tsx: 'script',
  typescript: 'script',
  js: 'script',
  jsx: 'script',
  mjs: 'script',
  javascript: 'script',
};

const SHELL_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac', 'function', 'export', 'local', 'return', 'sudo', 'cd', 'echo', 'read']);
const SCRIPT_WORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'of', 'in', 'new', 'class', 'extends', 'import', 'from', 'export', 'default',
  'async', 'await', 'type', 'interface', 'true', 'false', 'null', 'undefined', 'typeof', 'as', 'try', 'catch', 'throw',
]);
const LITERALS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off']);

/** One pattern per family, alternatives in priority order; the named group says the role */
const PATTERNS: Record<Family, RegExp> = {
  shell: /(?<com>(?:^|(?<=\s))#.*$)|(?<str>"(?:\\.|[^"\\])*"|'[^']*')|(?<type>\$\{?[\w]+\}?)|(?<kw>(?<![\w-])--?[\w-]+)|(?<word>[A-Za-z_][\w.-]*)|(?<num>\b\d+\b)/gm,
  json: /(?<fn>"(?:\\.|[^"\\])*"(?=\s*:))|(?<str>"(?:\\.|[^"\\])*")|(?<num>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(?<lit>\b(?:true|false|null)\b)/g,
  yaml: /(?<com>(?:^|(?<=\s))#.*$)|(?<fn>^\s*(?:- )?[\w.-]+(?=:(?:\s|$)))|(?<str>"(?:\\.|[^"\\])*"|'[^']*')|(?<num>(?<![\w.-])-?\d+(?:\.\d+)?(?![\w.-]))|(?<lit>\b(?:true|false|null|yes|no|on|off)\b)/gm,
  toml: /(?<com>(?:^|(?<=\s))#.*$)|(?<type>^\s*\[[^\]]+\])|(?<fn>^\s*[\w.-]+(?=\s*=))|(?<str>"(?:\\.|[^"\\])*"|'[^']*')|(?<num>(?<![\w.-])-?\d+(?:\.\d+)?(?![\w.-]))|(?<lit>\b(?:true|false)\b)/gm,
  script: /(?<com>\/\/.*$|\/\*[\s\S]*?\*\/)|(?<str>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(?<num>\b\d+(?:\.\d+)?\b)|(?<word>[A-Za-z_$][\w$]*)/gm,
};

function roleOf(groups: Record<string, string | undefined>, family: Family, before: string, after: string): Role | undefined {
  if (groups.com) return 'com';
  if (groups.str) return 'str';
  if (groups.num) return 'num';
  if (groups.fn) return 'fn';
  if (groups.type) return 'type';
  if (groups.kw) return 'kw';
  if (groups.lit) return LITERALS.has(groups.lit) ? 'kw' : undefined;
  const word = groups.word;
  if (!word) return undefined;
  if (family === 'shell') {
    if (SHELL_WORDS.has(word)) return 'kw';
    // A command is the first word of a line or of a pipeline step
    if (before.trimEnd() === '' || /[|;&]$/.test(before.trimEnd())) return 'fn';
    return undefined;
  }
  if (SCRIPT_WORDS.has(word)) return 'kw';
  if (/^\s*\(/.test(after)) return 'fn';
  if (/^[A-Z]/.test(word)) return 'type';
  return undefined;
}

/** A block's code as coloured runs. An unknown language comes back as one plain run. */
export function highlight(code: string, lang = ''): Token[] {
  const family = FAMILIES[lang.toLowerCase()];
  if (!family) return [{ text: code }];
  const pattern = new RegExp(PATTERNS[family].source, PATTERNS[family].flags);
  const tokens: Token[] = [];
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    const text = match[0];
    if (!text) continue;
    const at = match.index ?? 0;
    const lineStart = code.lastIndexOf('\n', at - 1) + 1;
    const role = roleOf(match.groups ?? {}, family, code.slice(lineStart, at), code.slice(at + text.length, at + text.length + 40));
    if (!role) continue;
    if (at > last) tokens.push({ text: code.slice(last, at) });
    tokens.push({ text, role });
    last = at + text.length;
  }
  if (last < code.length) tokens.push({ text: code.slice(last) });
  return tokens;
}
