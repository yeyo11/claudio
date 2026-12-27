import { createContext, useContext } from 'react';
import type { Drafts } from '../channel/model';

/** What a post of the space names, for the actions on it: the post, or a reply in its thread */
export interface MyDevicesTarget {
  op: string;
  /** The thread's root: the post itself for a post */
  root: string;
  text: string;
  author: string;
  at: string;
}

/** What every row of the My devices tab reads, so a post does not carry a dozen props */
export interface MyDevicesScope {
  projectId: string;
  projectName: string;
  /** The person, for their own mark, and this device: an agent's chat links only when it runs here */
  me: { person: string | null; personName: string | null; device: string | null };
  narrow: boolean;
  /** A coarse pointer: no hover bar, a post's "⋯" opens its sheet instead */
  touch: boolean;
  drafts: Drafts;
  openThread: (root: string) => void;
  openSheet: (target: MyDevicesTarget) => void;
  copy: (text: string) => void;
  /** Asks, then posts the text to the shared project's channel as the person; settles once answered. Null when the project is not shared */
  publish: ((text: string) => Promise<void>) | null;
}

export const MyDevicesContext = createContext<MyDevicesScope | null>(null);

export function useMyDevicesScope(): MyDevicesScope {
  const scope = useContext(MyDevicesContext);
  if (!scope) throw new Error('useMyDevicesScope must be used inside the My devices tab');
  return scope;
}
