import type { BlockNode, InlineNode, MarkdownDocument, TableNode } from '@tanstack/markdown';
import type { ReactNode } from 'react';
import { CodeBlock, type CodeLabels } from './CodeBlock.tsx';

/**
 * A content file's tree as React, drawn at build time in a server component. packages/ui's
 * Markdown is the chat's: its code blocks and tables use hooks and i18next (client only), and its
 * headings are deliberately plain divs without ids, where a guide needs real headings to link to.
 * So the site walks the parsed tree itself, which is also all a static page needs.
 */
export function Markdown({ doc, labels }: { doc: MarkdownDocument; labels: CodeLabels }) {
  return <div className="prose">{blocks(doc.children, labels, 'b')}</div>;
}

const blocks = (nodes: BlockNode[], labels: CodeLabels, key: string): ReactNode[] => nodes.map((node, i) => block(node, labels, `${key}${i}`));

/** Characters of inline code beyond which it may wrap: about a phone's line of mono */
export const LONG_CODE = 36;

const isExternal = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('mailto:');

function block(node: BlockNode, labels: CodeLabels, key: string): ReactNode {
  switch (node.type) {
    case 'heading': {
      // The page's own title is the h1, so a guide's sections start at h2
      const level = Math.min(6, Math.max(2, node.depth));
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return (
        <Tag key={key} id={node.id}>
          {inlines(node.children, key)}
        </Tag>
      );
    }
    case 'paragraph':
      return <p key={key}>{inlines(node.children, key)}</p>;
    case 'code':
      return <CodeBlock key={key} code={node.value} lang={node.lang} labels={labels} />;
    case 'list': {
      const items = node.items.map((item, i) => (
        <li key={i} data-checked={item.checked === undefined ? undefined : String(item.checked)}>
          {/* A tight list's paragraphs are bare text, as Markdown means them */}
          {item.children.map((child, j) => (!node.loose && child.type === 'paragraph' ? <span key={j}>{inlines(child.children, `${key}-${i}-${j}`)}</span> : block(child, labels, `${key}-${i}-${j}`)))}
        </li>
      ));
      return node.ordered ? (
        <ol key={key} start={node.start !== undefined && node.start !== 1 ? node.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case 'blockquote':
      return <blockquote key={key}>{blocks(node.children, labels, key)}</blockquote>;
    case 'table':
      return table(node, key);
    case 'thematicBreak':
      return <hr key={key} />;
    case 'html':
      // Raw HTML in a guide stays text: the parser runs with allowHtml off
      return <p key={key}>{node.value}</p>;
    case 'callout':
      return (
        <aside key={key} className="callout" data-kind={node.kind.toLowerCase()}>
          <p className="callout-title">{node.title}</p>
          {blocks(node.children, labels, key)}
        </aside>
      );
    case 'footnotes':
      return (
        <ol key={key} className="footnotes">
          {node.items.map((item) => (
            <li key={item.id} id={`fn-${item.id}`}>
              {blocks(item.children, labels, `${key}-${item.id}`)}
            </li>
          ))}
        </ol>
      );
    case 'component':
      return <div key={key}>{blocks(node.children, labels, key)}</div>;
  }
}

function table(node: TableNode, key: string): ReactNode {
  const align = (i: number) => node.align[i] ?? undefined;
  return (
    // Focusable so a keyboard can scroll a table wider than the page
    <div key={key} className="prose-table" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {node.header.map((cell, i) => (
              <th key={i} style={align(i) ? { textAlign: align(i) } : undefined}>
                {inlines(cell.children, `${key}h${i}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {node.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => (
                <td key={i} style={align(i) ? { textAlign: align(i) } : undefined}>
                  {inlines(cell.children, `${key}r${r}c${i}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const inlines = (nodes: InlineNode[], key: string): ReactNode[] => nodes.map((node, i) => inline(node, `${key}.${i}`));

function inline(node: InlineNode, key: string): ReactNode {
  switch (node.type) {
    case 'text':
      return node.value;
    case 'inlineCode':
      // a literal longer than a phone's line may break; a shorter one never does (site.css)
      return (
        <code key={key} data-long={node.value.length > LONG_CODE || undefined}>
          {node.value}
        </code>
      );
    case 'strong':
      return <strong key={key}>{inlines(node.children, key)}</strong>;
    case 'emphasis':
      return <em key={key}>{inlines(node.children, key)}</em>;
    case 'strike':
      return <s key={key}>{inlines(node.children, key)}</s>;
    case 'link':
      return (
        <a key={key} href={node.href} title={node.title} className="link" rel={isExternal(node.href) ? 'noopener' : undefined}>
          {inlines(node.children, key)}
        </a>
      );
    case 'image':
      return <img key={key} src={node.src} alt={node.alt} title={node.title} loading="lazy" decoding="async" />;
    case 'break':
      return <br key={key} />;
    case 'footnoteReference':
      return (
        <sup key={key}>
          <a href={`#fn-${node.id}`} className="link">
            {node.number}
          </a>
        </sup>
      );
    case 'inlineHtml':
      return node.value;
    case 'inlineComponent':
      return <span key={key}>{inlines(node.children, key)}</span>;
  }
}
