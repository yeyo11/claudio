import type { SessionLaunch } from '../driver.ts';

/** The flags `claude -p` is started with for a chat, in the order the CLI has always been given them */
export function buildArgs(spec: SessionLaunch): string[] {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    // Each message read back the moment the CLI takes it, under the uuid it was sent with: the only
    // sign that a message written during a turn reached the agent (docs/chat-delivery.md)
    '--replay-user-messages',
    '--permission-mode', spec.permissionMode,
  ];
  // Makes bypassPermissions a mode the chat can be switched to later, without starting in it: the
  // CLI refuses the switch otherwise. Starting a chat in that mode is already open to the same caller.
  // A confined chat is never to be switched there, and `--restricted` refuses the flag outright.
  if (!spec.confine) args.push('--allow-dangerously-skip-permissions');
  if (spec.forkFrom) {
    // The copy is created under the id Claudio chose; until the CLI confirms it, a respawn forks again
    args.push('--resume', spec.forkFrom, '--fork-session', '--session-id', spec.id, '--name', spec.name);
  } else if (spec.created) {
    args.push('--resume', spec.id);
    if (spec.resumeSessionAt) args.push('--resume-session-at', spec.resumeSessionAt);
  } else {
    args.push('--session-id', spec.id, '--name', spec.name);
  }
  if (spec.agentsFile) args.push('--agents', spec.agentsFile);
  if (spec.agent) args.push('--agent', spec.agent);
  if (spec.model) args.push('--model', spec.model);
  if (spec.fallbackModel) args.push('--fallback-model', spec.fallbackModel);
  if (spec.effort) args.push('--effort', spec.effort);
  if (spec.thinking) args.push('--thinking', spec.thinking);
  if (spec.maxThinkingTokens) args.push('--max-thinking-tokens', String(spec.maxThinkingTokens));
  if (spec.thinkingDisplay) args.push('--thinking-display', spec.thinkingDisplay);
  if (spec.appendSystemPrompt) args.push('--append-system-prompt', spec.appendSystemPrompt);
  if (spec.allowedTools?.length) args.push(`--allowedTools=${spec.allowedTools.join(',')}`);
  if (spec.disallowedTools?.length) args.push(`--disallowedTools=${spec.disallowedTools.join(',')}`);
  // Strict, because the point of choosing servers is that no other one loads. The `=` form keeps
  // the variadic flag from taking whatever follows it as another file. A chat that chose none and
  // only gets Claudio's reads of teammates' copies keeps the servers it always loaded.
  if (spec.mcpConfig) args.push(`--mcp-config=${spec.mcpConfig}`, ...(spec.mcpConfigAdds ? [] : ['--strict-mcp-config']));
  // A confined API chat that loads no server says so too: without the flag the CLI would still load
  // the user's and the project's servers (`--setting-sources` leaves `.mcp.json` to this flag)
  else if (spec.strictMcpConfig) args.push('--strict-mcp-config');
  if (spec.confine) {
    // `--restricted` confines the file tools to the working directory, which is why no other
    // directory is added. The `=` forms keep an empty list a value of its flag.
    args.push('--restricted', `--tools=${spec.confine.tools.join(',')}`, `--setting-sources=${spec.confine.settingSources.join(',')}`);
    // A confined API chat's own attachments, one folder per upload: `--restricted` keeps the file
    // tools to these and the working directory, and never to the uploads folder as a whole
    for (const dir of spec.confine.addDirs ?? []) args.push('--add-dir', dir);
  } else {
    // Removes built-in tools from the model's list, never adds one; the `=` form keeps `[]` a value
    if (spec.builtinTools) args.push(`--tools=${spec.builtinTools.join(',')}`);
    // Attached files live outside every project; this is what lets Claude open them by path
    if (spec.uploadsDir) args.push('--add-dir', spec.uploadsDir);
  }
  // The CLI creates, names and locks the worktree itself, and works in it for the session
  if (spec.worktree) args.push('--worktree', spec.worktree);
  // The CLI stops the chat itself once the ceiling is reached, which no amount of watching from
  // out here could do reliably
  if (typeof spec.maxBudgetUsd === 'number' && spec.maxBudgetUsd > 0) {
    args.push('--max-budget-usd', String(spec.maxBudgetUsd));
  }
  if (spec.maxTurns) args.push('--max-turns', String(spec.maxTurns));
  // Prompts go to a host only when something is listening: a chat waiting on an answer that never
  // comes is worse than one told plainly that it was denied. `stdio` makes the CLI ask on its own
  // stdout as control requests, the same channel the Agent SDK uses, and read the answer on stdin.
  if (spec.permissionPrompts === 'host') {
    args.push('--permission-prompts', 'host', '--permission-prompt-tool', 'stdio');
  } else {
    args.push('--permission-prompts', 'none');
  }
  // The guard's hooks come from a settings file of ours and nothing else: never `--bare` or
  // `--safe-mode`, which would leave the hooks, and with them the guard, out (docs/plans/guards.md, D1)
  // One `--settings` only: a second would replace the first, not merge with it (S3f)
  const settings = spec.settingsFile ?? spec.guard?.settingsPath;
  if (settings) args.push('--settings', settings);
  if (spec.guard) args.push('--include-hook-events');
  // For this process only: nothing is installed, and the person's own plugins load as before
  for (const dir of spec.pluginDirs ?? []) args.push('--plugin-dir', dir);
  if (spec.jsonSchema) args.push('--json-schema', JSON.stringify(spec.jsonSchema));
  if (spec.systemPromptSnapshot === 'off') args.push('--system-prompt-snapshot', 'off');
  if (spec.internal) args.push('--no-session-persistence');
  return args;
}

/**
 * The variables of Claude Code's own continuation of a turn its process did not finish
 * (`CLAUDE_CODE_RESUME_INTERRUPTED_TURN`, documented at https://code.claude.com/docs/en/env-vars,
 * CLI 2.1.211 or later): set for a process that continues a cut turn, and removed from every other
 * one, so a value in the server's own environment never makes a plain resume run the old turn again
 * beside the message it was started for (docs/cli-surfaces.md).
 */
export function resumeEnv(spec: Pick<SessionLaunch, 'continueCut' | 'created' | 'oneTurn' | 'hostScheduledRun'>, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  scheduleEnv(spec, env);
  for (const name of Object.keys(env)) if (name.startsWith('CLAUDE_CODE_RESUME_')) delete env[name];
  if (!spec.continueCut || !spec.created) return env;
  env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN = '1';
  // A positive bound applies to every turn, those the CLI would otherwise only continue within six hours included
  env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS = String(Math.max(1, Math.round(spec.continueCut.maxAgeMs)));
  env.CLAUDE_CODE_RESUME_PROMPT = spec.continueCut.prompt;
  return env;
}

/**
 * The variables of the CLI's session scheduler (https://code.claude.com/docs/en/env-vars):
 * - `CLAUDE_CODE_DISABLE_CRON=1` for a process that takes one turn and ends: `CronCreate` and `/loop`
 *   become unavailable, so its agent never promises a later check that nothing would keep the process
 *   alive for (https://code.claude.com/docs/en/scheduled-tasks#disable-session-scoped-scheduled-tasks).
 *   Any other process inherits whatever the server's environment says.
 * - `CLAUDE_CODE_HOST_SCHEDULED_RUN=1` for a chat one of Claudio's Schedules started: with it, a prompt
 *   sent with a scheduled trigger's `origin` is framed to the model as a scheduled task rather than live
 *   input; without it the CLI ignores that origin (https://code.claude.com/docs/en/agent-sdk/typescript,
 *   "Declare a scheduled run"). Removed from every other process, so a value the server inherited never
 *   reframes a person's own chat.
 */
export function scheduleEnv(spec: Pick<SessionLaunch, 'oneTurn' | 'hostScheduledRun'>, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (spec.oneTurn) env.CLAUDE_CODE_DISABLE_CRON = '1';
  if (spec.hostScheduledRun) env.CLAUDE_CODE_HOST_SCHEDULED_RUN = '1';
  else delete env.CLAUDE_CODE_HOST_SCHEDULED_RUN;
  return env;
}
