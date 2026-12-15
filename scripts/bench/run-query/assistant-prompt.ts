// Prints the guide Claudio appends to an assistant chat's system prompt (no project in scope,
// English, Collaborators off), so the bench can run with the assistant's real prompt.
// Run from the repository root: `node --import tsx scripts/bench/run-query/assistant-prompt.ts`.
import { claudioAssistantPrompt } from '../../../packages/core/src/claudio-assistant-prompt.ts';

process.stdout.write(claudioAssistantPrompt(null, 'en', null));
