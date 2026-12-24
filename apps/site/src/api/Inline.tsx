import type { ReactNode } from 'react';

/**
 * The few marks the document's prose and this page's copy use: `code`, **strong**, and the
 * `{@link Name}` the TypeScript comments carry into the generated schemas. Anything richer would be
 * a Markdown renderer, and the document has no more than this.
 */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\{@link\s+([^}\s]+)\s*\}/g;
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const [, code, strong, link] = match;
    if (code !== undefined) out.push(<code key={key++}>{code}</code>);
    else if (strong !== undefined) out.push(<strong key={key++}>{strong}</strong>);
    else if (link !== undefined) out.push(<code key={key++}>{link}</code>);
    last = at + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A description of the document: its paragraphs, in English whatever the page's language */
export function Prose({ text, lang, className }: { text?: string; lang?: string; className?: string }) {
  if (!text?.trim()) return null;
  return (
    <div className={className ?? 'api-prose'} lang={lang}>
      {text
        .trim()
        .split(/\n{2,}/)
        .map((para, i) => (
          <p key={i}>{inline(para.replace(/\s*\n\s*/g, ' '))}</p>
        ))}
    </div>
  );
}

/** `{n}`-style placeholders filled in */
export const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (all, name: string) => String(values[name] ?? all));

/** The singular or the plural of a count, filled in */
export function plural(forms: { one: string; other: string }, n: number, locale: string): string {
  const form = new Intl.PluralRules(locale).select(n) === 'one' ? forms.one : forms.other;
  return fill(form, { n: new Intl.NumberFormat(locale).format(n) });
}
