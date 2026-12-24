/**
 * A changelog entry with its first letter in capitals, as a sentence starts, done when the page is
 * built. Commit subjects start in lower case, and a CSS `::first-letter` capital also turned the
 * literals some of them start with into something else ("/V1 streams", "Run_query"). An entry that
 * starts with code (a backtick), a path or an identifier (a word with an underscore, a dot, a
 * slash, a digit or a capital inside it) is left exactly as written.
 */
export function capitalise(text: string): string {
  const first = text.charAt(0);
  if (!/\p{Ll}/u.test(first)) return text;
  const word = /^[^\s,:;]+/.exec(text)?.[0] ?? '';
  if (/[_./\\\d()[\]{}<>=#@$]|\p{Ll}\p{Lu}/u.test(word)) return text;
  return first.toUpperCase() + text.slice(1);
}
