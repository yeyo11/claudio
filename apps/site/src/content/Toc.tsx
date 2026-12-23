import type { Heading } from './markdown.ts';

/** The sections of a guide, as links to their headings */
export function Toc({ headings, title }: { headings: Heading[]; title: string }) {
  if (headings.length < 2) return null;
  return (
    <nav className="toc" aria-label={title}>
      <p className="toc-title">{title}</p>
      <ol>
        {headings.map((h) => (
          <li key={h.id} data-depth={h.depth}>
            <a href={`#${h.id}`}>{h.text}</a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
