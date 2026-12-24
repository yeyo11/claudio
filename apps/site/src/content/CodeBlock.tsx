import { CopyButton } from '@/lib/CopyButton.tsx';
import { highlight } from './highlight.ts';

export interface CodeLabels {
  copy: string;
  copied: string;
  failed: string;
  copyCode: string;
}

/** A fenced block of a guide: coloured at build time, with a copy button that needs the only script */
export function CodeBlock({ code, lang, labels }: { code: string; lang?: string; labels: CodeLabels }) {
  const text = code.replace(/\n$/, '');
  return (
    <div className="code" data-lang={lang || undefined}>
      <pre tabIndex={0}>
        <code>
          {highlight(text, lang).map((token, i) =>
            token.role ? (
              <span key={i} className={`sx-${token.role}`}>
                {token.text}
              </span>
            ) : (
              token.text
            ),
          )}
        </code>
      </pre>
      <CopyButton text={text} label={labels.copyCode} copy={labels.copy} copied={labels.copied} failed={labels.failed} />
    </div>
  );
}
