import { CHECKED_AT_EGRESS, HOLE, type FactsSource } from './facts.ts';
import { appFile } from './frames.ts';
import { SECRET_PREFIX } from './patterns.ts';

/**
 * Makes a message safe to send. A message mixes Claudio's wording with whatever it was about (a path,
 * a repository, a sentence somebody typed), and no list of forbidden shapes covers the second. So the
 * text is never filtered: it is matched against the templates of Claudio's own messages, and what is
 * printed is the template's wording, with each value replaced by its kind. Text no template explains
 * keeps its punctuation and small numbers, and every word in it becomes `<w>`.
 *
 * Keeping "known words" instead was tried and leaks: prompts are made of ordinary words
 * (docs/plans/telemetry.md, S4).
 */
export type Scrub = (text: string) => string;

export const MAX_MESSAGE = 300;
/** Bounds the work on a text somebody else wrote; no message of ours comes near it */
const MAX_INPUT = 2000;
/** A message in a message in a message: `chat … failed: git: ENOENT: …, open '…'` */
const MAX_DEPTH = 4;

/** Names from a closed list the system defines, which say what failed and nothing about whom */
const SYSTEM_NAMES = new Set(
  (
    'E2BIG EACCES EADDRINUSE EADDRNOTAVAIL EAGAIN EAI_AGAIN EALREADY EBADF EBUSY ECANCELED ECHILD ECONNABORTED ECONNREFUSED ECONNRESET EEXIST EFAULT EFBIG ' +
    'EHOSTDOWN EHOSTUNREACH EINTR EINVAL EIO EISCONN EISDIR ELOOP EMFILE EMLINK EMSGSIZE ENAMETOOLONG ENETDOWN ENETUNREACH ENFILE ENOBUFS ENODEV ENOENT ' +
    'ENOEXEC ENOMEM ENOSPC ENOSYS ENOTCONN ENOTDIR ENOTEMPTY ENOTFOUND ENOTSOCK ENOTSUP ENXIO EPERM EPIPE EPROTO ERANGE EROFS ESPIPE ESRCH ESTALE ETIMEDOUT ETXTBSY EXDEV ' +
    'SIGABRT SIGBUS SIGFPE SIGHUP SIGILL SIGINT SIGKILL SIGPIPE SIGQUIT SIGSEGV SIGSYS SIGTERM SIGTRAP SIGUSR1 SIGUSR2 SIGXCPU SIGXFSZ'
  ).split(' '),
);

export const isSystemName = (text: string): boolean => SYSTEM_NAMES.has(text);

const KINDS = 'url|email|ip|path|id|n|str|secret|json|w';

/**
 * One pass over a text, so what one rule wrote is never read by the next. The order is the
 * precedence: a URL holds a path, a path can hold an address, and a word is what nothing else claims.
 */
const TOKENS = new RegExp(
  [
    `(?<kept><(?:${KINDS}|external)>)`,
    `(?<quoted>(?<![\\p{L}\\p{N}])(?:'[^'\\n]*'|"[^"\\n]*"|\`[^\`\\n]*\`)(?![\\p{L}\\p{N}]))`,
    `(?<json>\\{\\s*(?:"[^\\n]*|\\})|\\[\\s*["{][^\\n]*)`,
    `(?<url>[A-Za-z][A-Za-z0-9+.-]{1,20}:\\/\\/[^\\s'"\`<>]*)`,
    `(?<email>[\\p{L}\\p{N}._%+-]+@[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)+)`,
    `(?<path>~[\\/\\\\][^\\s'"\`<>,;)]*|(?:[A-Za-z]:|[^\\s'"\`<>,;:()=\\/\\\\]*)(?:[\\/\\\\][^\\s'"\`<>,;:()\\/\\\\]+){2,}[\\/\\\\]?)`,
    `(?<ip>(?<![\\p{L}\\p{N}.])\\d{1,3}(?:\\.\\d{1,3}){3}(?::\\d+)?(?![\\p{L}\\p{N}])|\\[?(?<![\\p{L}\\p{N}:])(?:[0-9A-Fa-f]{0,4}:){2,7}(?::[0-9A-Fa-f]{0,4}|[0-9A-Fa-f]{1,4})(?:%\\w+)?\\]?)`,
    `(?<id>(?<![\\p{L}\\p{N}])(?=[A-Fa-f-]*\\d)[0-9A-Fa-f]{8,}(?:-[0-9A-Fa-f]{4,})*(?![\\p{L}\\p{N}_-]))`,
    `(?<secret>(?<![\\p{L}\\p{N}])${SECRET_PREFIX}[\\w.=/+-]*|(?=[\\w+/=-]*\\d)(?=[\\w+/=-]*[A-Za-z])[\\w+/=-]{20,})`,
    `(?<number>(?<![\\p{L}\\p{N}_])\\d+(?:[ .,:/()-]{1,2}\\d+)*(?![\\p{L}\\p{N}_]))`,
    `(?<word>[\\p{L}\\p{M}\\p{N}_]+(?:['’-][\\p{L}\\p{M}\\p{N}_]+)*)`,
    `(?<space>\\s+)`,
    `(?<mark>[!-~])`,
    `(?<other>[^])`,
  ].join('|'),
  'gu',
);

const TIME = /^\d{1,2}(?::\d{2}){1,2}$/;

/** Up to three digits cannot name anybody; four can be a year, a port or a PIN, and spaces do not make a phone number shorter */
const number = (text: string): string => (text.replace(/\D/g, '').length <= 3 ? text : '<n>');

/** `words` decides what becomes of a word nothing recognised */
function structure(text: string, roots: readonly string[], words: (word: string) => string): string {
  let out = '';
  for (const { groups, 0: token } of text.matchAll(TOKENS)) {
    const kind = Object.entries(groups ?? {}).find(([, value]) => value !== undefined)?.[0];
    switch (kind) {
      case 'kept':
      case 'mark':
        out += token;
        break;
      case 'space':
        out += ' ';
        break;
      case 'quoted': {
        // The quotes stay: they are the template's, and the server matches it once more
        const quote = token.charAt(0);
        out += `${quote}${quotedKind(token.slice(1, -1), roots)}${quote}`;
        break;
      }
      case 'url':
      case 'path':
        out += appFile(token, roots) ?? `<${kind}>`;
        break;
      case 'ip':
        out += TIME.test(token) ? '<n>' : '<ip>';
        break;
      case 'number':
        out += number(token);
        break;
      case 'word':
        out += isSystemName(token) ? token : words(token);
        break;
      case 'other':
        // A symbol outside ASCII: nothing of ours needs one, and it can spell something. What it
        // stood between stays apart, or two harmless words or numbers would read as one that is not
        if (/[\p{L}\p{N}_]$/u.test(out)) out += ' ';
        break;
      default:
        out += `<${kind ?? 'w'}>`;
    }
  }
  return out;
}

function quotedKind(inner: string, roots: readonly string[]): string {
  if (inner === '') return '';
  const file = appFile(inner, roots);
  if (file !== undefined) return file;
  return new RegExp(`^<(?:${KINDS}|external)>$`).test(inner) ? inner : /^(?:~|\.{0,2}[\\/]|[A-Za-z]:\\)/.test(inner) ? '<path>' : '<str>';
}

/** Neighbouring hidden words say only how many there were */
const joined = (text: string): string => text.replace(/<w>(?:[ ]+<w>)+/g, '<w>');

/** The template's literal parts, or undefined when it is too little text to be anybody's wording */
function compile(template: string): readonly string[] | undefined {
  // A single token (`read-only`) is as likely the name of somebody's repository
  if (!/\S\s+\S/.test(template)) return undefined;
  const parts = template.split(HOLE);
  // With a single word, any sentence that holds the word would print it; and one that opens with a
  // value matches how a sentence ends, which takes no more than `… is empty`
  const words = parts.join(' ').match(/\p{L}{2,}/gu)?.length ?? 0;
  return words >= (parts[0] === '' ? 3 : 2) ? parts : undefined;
}

/** What each hole holds, or undefined when the text does not have this wording */
function holesOf(parts: readonly string[], text: string): string[] | undefined {
  const first = parts[0] ?? '';
  if (parts.length === 1) return text === first ? [] : undefined;
  const last = parts.at(-1) ?? '';
  const end = text.length - last.length;
  if (end < first.length || !text.startsWith(first) || !text.endsWith(last)) return undefined;
  const holes: string[] = [];
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0 || found + part.length > end) return undefined;
    holes.push(text.slice(at, found));
    at = found + part.length;
  }
  holes.push(text.slice(at, end));
  return holes;
}

/** The end of a text that was cut, without half a placeholder on it, which a second pass would read as a word */
const cut = (text: string): string => (text.length <= MAX_MESSAGE ? text : text.slice(0, MAX_MESSAGE).replace(/<[^>]{0,8}$/, ''));

export interface ScrubOptions {
  facts: FactsSource;
  /** Where this process's own files are (`appFile`) */
  roots?: readonly string[];
}

export function createScrubber({ facts, roots = [] }: ScrubOptions): Scrub {
  // Only the first line is read: what follows is a child's output, a diff, a stack
  const firstLine = (text: string): string => (text.slice(0, MAX_INPUT).split(/[\r\n\u2028\u2029]/, 1)[0] ?? '').trim();
  if (facts === CHECKED_AT_EGRESS) return (text) => cut(structure(firstLine(text), roots, (word) => word).trim());

  const literal = (parts: readonly string[]): number => parts.reduce((sum, part) => sum + part.length, 0);
  const templates = facts.templates
    .map(compile)
    .filter((parts) => parts !== undefined)
    // The first that matches is then the one that explains the most of the text
    .sort((a, b) => literal(b) - literal(a));
  const errorTypes = new Set(facts.errorTypes);

  const known = (text: string, depth: number): string | undefined => {
    for (const parts of templates) {
      const holes = holesOf(parts, text);
      if (holes) return parts.map((part, i) => part + (i < holes.length ? value(holes[i] ?? '', depth + 1) : '')).join('');
    }
    return undefined;
  };
  const value = (text: string, depth: number): string => {
    // An error's class stands before its message wherever one is printed whole
    if (text === '' || errorTypes.has(text)) return text;
    if (depth < MAX_DEPTH) {
      const match = known(text, depth);
      if (match !== undefined) return match;
      // `<a cause of its own>: <a message of ours>`, the way errors are wrapped
      for (let at = text.indexOf(': '); at >= 0; at = text.indexOf(': ', at + 2)) {
        const rest = known(text.slice(at + 2), depth + 1);
        if (rest !== undefined) return `${value(text.slice(0, at), MAX_DEPTH)}: ${rest}`;
      }
    }
    return structure(text, roots, () => '<w>');
  };
  return (text) => cut(joined(value(firstLine(text), 0)).trim());
}
