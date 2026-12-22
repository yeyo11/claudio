/**
 * How a chat shows the agent's work (docs/plans/chat-3d-steps.md §5.1):
 *
 * - `steps` (default): each step a small piece beside a one-line title, on a timeline;
 * - `list`: every tool call as a row, the transcript as it was before the steps.
 *
 * A person's view of their screen, like the theme and the motion level, so it is kept per browser in
 * localStorage, stamped on `<html>` at import time (before React renders) and read with
 * `useSyncExternalStore` (built like `@claudio/ui/lib/motion`).
 */
import { useSyncExternalStore } from 'react';

export type ChatView = 'steps' | 'list';

export const CHAT_VIEW_STORAGE_KEY = 'claudio-chat-view';
export const CHAT_VIEWS: readonly ChatView[] = ['steps', 'list'];
export const DEFAULT_CHAT_VIEW: ChatView = 'steps';

const listeners = new Set<() => void>();

export const isChatView = (value: unknown): value is ChatView => typeof value === 'string' && (CHAT_VIEWS as readonly string[]).includes(value);

function readStored(): ChatView {
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(CHAT_VIEW_STORAGE_KEY);
    if (isChatView(stored)) return stored;
  } catch {
    // Storage blocked: the default view, for this visit
  }
  return DEFAULT_CHAT_VIEW;
}

let view: ChatView = readStored();

function stamp(): void {
  if (typeof document !== 'undefined') document.documentElement.dataset.chatView = view;
}

stamp();

/** The view in force, for code that is not rendering. */
export const chatView = (): ChatView => view;

export function setChatView(next: ChatView): void {
  view = next;
  try {
    // The default is what nothing stored means, so a reset leaves no key behind
    if (next === DEFAULT_CHAT_VIEW) localStorage.removeItem(CHAT_VIEW_STORAGE_KEY);
    else localStorage.setItem(CHAT_VIEW_STORAGE_KEY, next);
  } catch {
    // Not persisted; still applied for this visit
  }
  stamp();
  listeners.forEach((listener) => listener());
}

/** Back to the default: forgets the stored view. */
export function resetChatView(): void {
  setChatView(DEFAULT_CHAT_VIEW);
}

export function subscribeChatView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const serverView = (): ChatView => DEFAULT_CHAT_VIEW;

/** The view in force; every transcript and the bar over the composer follow it at once. */
export function useChatView(): ChatView {
  return useSyncExternalStore(subscribeChatView, chatView, serverView);
}
