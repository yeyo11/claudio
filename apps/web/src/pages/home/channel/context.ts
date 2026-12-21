import type { MarkdownExtension } from '@tanstack/markdown';
import { createContext, useContext } from 'react';
import type { Mentionable } from './model';

/** What a message of the channel names, for the actions on it: the post, or a reply in its thread */
export interface ChannelTarget {
  op: string;
  /** The thread's root: the post itself for a post */
  root: string;
  text: string;
  author: string;
  at: string;
}

/** What every row of the Canal tab reads, so a message does not carry a dozen props */
export interface ChannelScope {
  projectId: string;
  projectName: string;
  /** Marks mentions of the members and the project's task keys in a post's Markdown */
  inline: MarkdownExtension;
  me: { person: string | null; device: string | null };
  /** The owner and the members write and react; a viewer reads */
  writes: boolean;
  narrow: boolean;
  /** A coarse pointer: no hover bar, a long press opens the message's sheet instead */
  touch: boolean;
  people: Mentionable[];
  openThread: (root: string) => void;
  react: (op: string, emoji: string, on: boolean) => void;
  /** On a phone a long press opens the message's sheet */
  openSheet: (target: ChannelTarget) => void;
  copy: (text: string) => void;
}

export const ChannelContext = createContext<ChannelScope | null>(null);

export function useChannelScope(): ChannelScope {
  const scope = useContext(ChannelContext);
  if (!scope) throw new Error('useChannelScope must be used inside the Canal tab');
  return scope;
}
