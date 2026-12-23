import type { HarnessApplication } from '@claudio/shared';
import { harnessName } from './model';

// The checks the applied harnesses set up (`harness.json` `checks`), offered as the commands that
// verify the agents' work (docs/plans/harnesses.md §1.1, §10.1). Offering is all this does: the
// commands travel in the address to the orchestration form, which opens with them filled in, and
// nothing is verified until the person launches that form.

export interface AppliedCheck {
  command: string;
  /** The harnesses that set it up, by name */
  harnesses: string[];
}

/** One command per row, however many harnesses leave it, in the order a person reads a list of checks */
export function groupChecks(found: readonly { harness: string; commands: readonly string[] }[]): AppliedCheck[] {
  const byCommand = new Map<string, Set<string>>();
  for (const { harness, commands } of found) {
    for (const command of commands) {
      const trimmed = command.trim();
      if (!trimmed) continue;
      const names = byCommand.get(trimmed) ?? new Set<string>();
      names.add(harnessName(harness));
      byCommand.set(trimmed, names);
    }
  }
  return [...byCommand.entries()].map(([command, names]) => ({ command, harnesses: [...names].sort() }));
}

/** The applications whose detail holds the checks: each harness at each version once, with the part it is applied as */
export function distinctApplications(applications: readonly HarnessApplication[]): HarnessApplication[] {
  const seen = new Set<string>();
  return applications.filter((app) => {
    const key = `${app.harness}@${app.version}:${app.part}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The new orchestration, with the commands in its verification: `verify` repeats, once per command */
export function verifyChecksHref(projectId: string, commands: readonly string[]): string {
  const query = new URLSearchParams({ new: '1', project: projectId });
  for (const command of commands) query.append('verify', command);
  return `/orchestration?${query.toString()}`;
}

/** The commands an address offers; none when it offers none */
export const checksFromAddress = (params: URLSearchParams): string[] => params.getAll('verify').map((command) => command.trim()).filter(Boolean);
