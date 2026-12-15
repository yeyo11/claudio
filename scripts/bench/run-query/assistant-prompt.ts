// Prints the guide Claudio appends to an assistant chat's system prompt (no project in scope,
// English, Collaborators off), so the bench can run with the assistant's real prompt.
// Run from the repository root: `node --import tsx scripts/bench/run-query/assistant-prompt.ts`.
// `--without <tool>` leaves out the guide's line for that tool, for a run where it is not offered.
import { claudioAssistantPrompt } from '../../../packages/core/src/claudio-assistant-prompt.ts';

const at = process.argv.indexOf('--without');
const without = at >= 0 ? process.argv[at + 1] : undefined;
const guide = claudioAssistantPrompt(null, 'en', null);
process.stdout.write(without ? guide.split('\n').filter((line) => !line.startsWith(`- ${without}:`)).join('\n') : guide);
