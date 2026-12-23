import type { WayId } from './ways.ts';

/** The words of one way. Backticks mark a literal the machine reads: it is drawn in mono. */
export interface WayCopy {
  /** The section's heading, and its entry in the contents */
  title: string;
  intro: string;
  /** The line above each block of the way's install, by the block's id */
  captions: Record<string, string>;
  /** What it leaves running */
  runs: string;
  /** How to open it */
  open: string;
  update: string;
  remove: string;
}

/** The English and the Spanish copy must fill this same shape; the type is what makes them so */
export interface InstallCopy {
  toc: string;
  need: {
    title: string;
    items: { title: string; text: string }[];
    /** The line above the command that installs Claude Code */
    claudeCode: string;
  };
  choose: {
    title: string;
    /** The way each question leads to */
    items: { way: WayId; label: string; text: string }[];
  };
  rows: { runs: string; open: string; update: string; remove: string; details: string };
  ways: Record<WayId, WayCopy>;
  after: {
    title: string;
    signin: { title: string; paragraphs: string[] };
    token: { title: string; paragraphs: string[] };
    phone: { title: string; paragraphs: string[] };
    next: { title: string; text: string; guides: string; api: string };
    /** The lead-in of a list of repository documents */
    docs: string;
  };
}
