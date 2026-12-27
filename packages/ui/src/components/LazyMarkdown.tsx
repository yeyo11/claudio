import { lazyChunk } from '../lib/chunks';

type MarkdownProps = Parameters<typeof import('./Markdown').default>[0];

const loadMarkdown = () => import('./Markdown');

/** The text as typed: what shows while the renderer loads, and in its place if it never does. */
export function PlainText({ text }: MarkdownProps) {
  return <div className="prose">{text}</div>;
}

/**
 * The Markdown renderer, off the main bundle: every screen that draws Markdown loads it through
 * here, so its chunk failing to load leaves the text as typed instead of an error.
 */
export const LazyMarkdown = lazyChunk<MarkdownProps>(() => loadMarkdown().then((m) => m.default), PlainText);

/**
 * Starts loading the renderer, so the first answer on the page is never drawn as raw text first.
 * Its failure is not reported: an aborted preload says nothing about the build, and `LazyMarkdown`
 * loads it again when it is drawn.
 */
export const preloadMarkdown = (): void => void loadMarkdown().catch(() => undefined);
