import type { BlockNode, InlineNode, MarkdownDocument } from '@tanstack/markdown';
import { parseMarkdown } from '@tanstack/markdown/parser';

/** A heading the table of contents lists */
export interface Heading {
  id: string;
  text: string;
  depth: 2 | 3;
}

/** A heading's text as an address: lowercase words without accents, joined by hyphens */
export function slugify(text: string): string {
  return (
    text
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

/**
 * A content file's Markdown as a tree. Raw HTML stays text (a guide is prose, not markup), the
 * front matter is read apart, and every heading gets an id from its words, numbered when two
 * headings read the same, so a link to a section survives a reordering of the others.
 */
export function parseContent(markdown: string): MarkdownDocument {
  const seen = new Map<string, number>();
  return parseMarkdown(markdown, {
    allowHtml: false,
    frontmatter: false,
    headingIds: (text) => {
      const base = slugify(text);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return count === 0 ? base : `${base}-${count + 1}`;
    },
  });
}

export function inlineText(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
        case 'inlineCode':
          return node.value;
        case 'strong':
        case 'emphasis':
        case 'strike':
        case 'link':
        case 'inlineComponent':
          return inlineText(node.children);
        case 'image':
          return node.alt;
        case 'break':
          return ' ';
        default:
          return '';
      }
    })
    .join('');
}

/** The second- and third-level headings, the ones a reader jumps between */
export function headingsOf(doc: MarkdownDocument): Heading[] {
  const out: Heading[] = [];
  const walk = (nodes: BlockNode[]) => {
    for (const node of nodes) {
      if (node.type === 'heading' && (node.depth === 2 || node.depth === 3) && node.id) out.push({ id: node.id, text: inlineText(node.children), depth: node.depth });
    }
  };
  walk(doc.children);
  return out;
}
