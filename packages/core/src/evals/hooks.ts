import type { TranscriptEntry } from '@claudio/shared';

/*
 * Hook fires, read from a sample's transcript (docs/evals.md, "Hook fires"). A hook that blocks
 * (exit 2) has the CLI hand its message to the model, and that message is what the transcript keeps:
 * for `PreToolUse` the call's result is `PreToolUse:<Tool> hook error: [<command>]: <stderr>` (fact
 * recorded in packages/core/test/fixtures/recordings/claude-hooks/g0-NOTES.md, CLI 2.1.278 and
 * 2.1.300); the other events' feedback carries the same `<Event>[:<matcher>] hook …` head. Claudio
 * passes no `--include-hook-events` to a sample, so the transcript is the only record of a fire.
 */

const EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SubagentStop', 'UserPromptSubmit', 'SessionStart', 'PreCompact'];

/** A line that is the CLI speaking for a hook that blocked: its head names the event and says error, blocking error or feedback. */
const HOOK_BLOCK = new RegExp(`(?:^|\\n)[ \\t]*(?:${EVENTS.join('|')})(?::[^\\s:]+)? hook (?:error|blocking error|feedback)\\b`);

/**
 * How many times a hook blocked the agent: one per tool result or CLI-written message that carries
 * a hook's block. The person's prompt is the first user message and is never counted.
 */
export function hookFires(entries: readonly TranscriptEntry[]): number {
  let fires = 0;
  let prompt = true;
  for (const entry of entries) {
    if (entry.role !== 'user') continue;
    for (const block of entry.blocks) {
      if (block.type === 'tool_result') {
        if (HOOK_BLOCK.test(block.content)) fires++;
      } else if (block.type === 'text' && !prompt && entry.origin?.kind !== 'human' && HOOK_BLOCK.test(block.text)) {
        fires++;
      }
    }
    if (entry.blocks.some((b) => b.type === 'text')) prompt = false;
  }
  return fires;
}
