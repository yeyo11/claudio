/**
 * The texts Claudio writes into a chat itself, and how to read them back. They are defined once, here,
 * so the writers (core), the fold that tells a person's words from Claudio's (lessons' signals) and the
 * page that draws each kind its own way (chat-ui) cannot drift apart. The English wording is fixed: a
 * recorded transcript is read by these prefixes, so changing one breaks every chat written before.
 */

/** How Claudio begins a hint a person typed for the lead of a chat */
export const CHAT_HINT_PREFIX = 'A hint from the person following this chat:';
/** ...and the notice of a command the person cancelled */
export const CANCEL_NOTICE_PREFIX = 'A person cancelled the command';
/**
 * How the request to cancel a turn the agent scheduled begins (docs/scheduled-turns.md): the CLI keeps
 * the job in its process with no control request for it, so the agent removes it with its own tool
 */
export const SCHEDULE_CANCEL_PREFIX = 'A person cancelled the scheduled task';
/** Where that request names the prompt the job would have run, on a line of its own */
export const SCHEDULE_CANCEL_PROMPT = 'Its prompt was:';

/** The message that asks the agent to cancel one of its scheduled turns: `CronDelete` for a job, `ScheduleWakeup` with `stop` for a loop's wakeup */
export function scheduleCancelText(fire: { id: string; source: 'cron' | 'wakeup'; prompt: string }): string {
  const how =
    fire.source === 'wakeup'
      ? 'Stop the loop now: call ScheduleWakeup with `stop: true`.'
      : `Delete it now: call CronDelete with id \`${unticked(fire.id)}\`.`;
  return `${SCHEDULE_CANCEL_PREFIX} \`${unticked(fire.id)}\` in Claudio. ${how} Do nothing else, and say in one line that it is cancelled.\n\n${SCHEDULE_CANCEL_PROMPT} ${fire.prompt.trim()}`;
}

/**
 * How Claudio begins a hint nobody typed (Claudio's own, before the Supervisor had a prefix of its
 * own): the agent must not take it for the person's word.
 */
export const AUTO_HINT_PREFIX = 'An automatic hint from Claudio, not from the person following this chat:';
/** ...and the notice of a command it cancelled on its own */
export const AUTO_CANCEL_NOTICE_PREFIX = 'Claudio cancelled the command on its own';
/** How the hint a person sends a worker of an orchestration begins */
export const ORCHESTRATION_HINT_PREFIX = 'A hint from the person following this orchestration:';
/** How Claudio's own note to a worker begins (the time warning) */
export const NOTE_PREFIX = 'A note from Claudio:';
/** How a continuation prompt begins: Claudio's nudge, not the person's words */
export const CONTINUATION_PREFIX = 'Your turn ended, but the work is not finished';
/** How the nudge to a run continued after a restart begins */
export const FLOW_RESTART_PREFIX = 'Claudio restarted while you were on this run.';
// What every continuation after a limit asks for. A message the CLI took but never answered (it was
// refused at its first request) is in the session too, so the text asks for what is still unanswered
const LIMIT_GO_ON = 'Continue where you left off, including any message you have not answered yet; do not start over or answer earlier messages again.';
/** What a chat reads when its turn, cut at a usage limit, goes on with another account */
export const LIMIT_MOVED_TEXT = `The turn stopped because the account reached its usage limit; it now runs on another account. ${LIMIT_GO_ON}`;
/** ...and when it goes on with the account it had, whose limit has reset */
export const LIMIT_RESET_TEXT = `The turn stopped because the account reached its usage limit; the limit has reset. ${LIMIT_GO_ON}`;
/** ...and when what stopped it was the account's sign-in, which the rotation handles as it does a limit */
export const SIGN_IN_CONTINUE_TEXT = `The turn stopped because the account's sign-in expired; it can go on now. ${LIMIT_GO_ON}`;
/** What such a chat read before 2026-12-19. Nothing writes it any more; transcripts recorded with it are still read by it */
export const LIMIT_CONTINUE_TEXT = "The provider's usage limit has reset. Continue the work you were doing where you left off.";
/**
 * What a person's chat reads when its turn, cut by a restart of Claudio, goes on: the CLI's own
 * continuation message (`CLAUDE_CODE_RESUME_PROMPT`) when it continues by itself, and the message the
 * chat's Continue button sends once that is too old to do on its own (docs/plans/survive-restarts.md, D7)
 */
export const RESTART_CONTINUE_TEXT = 'Claudio restarted while you were working on this. Continue from where you left off.';
/** Told to a run's chat continued after Claudio restarted in the middle of it */
export const RESUME_PROMPT = 'Claudio restarted while you were working on this. Carry on from where you were, still read-only, and end with the structured result.';
/** How a person's message written straight to one subagent begins, which says the lead does not see it */
export const AGENT_MESSAGE_PERSON_PREFIX = 'A message from the person following this chat, written to you directly (the lead agent does not see it):';
/** How an automatic message to one subagent begins; the CLI wraps it as "The coordinator sent a message" */
export const AGENT_MESSAGE_AUTO_PREFIX = 'An automatic message from Claudio, not from the person following this chat:';
/** How the Supervisor's hint begins, so the page can say "Supervisor" and not "Claudio" */
export const SUPERVISOR_HINT_PREFIX = "An automatic hint from Claudio's Supervisor, not from the person following this chat:";
/**
 * How the Supervisor's message written straight to one subagent begins: D3's automatic prefix said
 * "Claudio", so the subagent's row could not say "Supervisor". Recorded ones still read as Claudio's.
 */
export const AGENT_MESSAGE_SUPERVISOR_PREFIX = "An automatic message from Claudio's Supervisor, not from the person following this chat:";
/**
 * How a message for one subagent that the lead must pass on begins, when it could not be written to
 * the subagent straight: the person's, or the Supervisor's. The subagent's name (and its agent id,
 * when known, which `SendMessage` takes) sits between the head and the tail, so the lead knows whom to
 * pass it to; `relayToSubagent` writes it and `readSystemMessage` reads it back.
 */
export const RELAY_PERSON_HEAD = 'A message from the person following this chat for your subagent ';
export const RELAY_PERSON_TAIL = '; pass it on verbatim with SendMessage:';
export const RELAY_SUPERVISOR_HEAD = "An automatic message from Claudio's Supervisor for your subagent ";
export const RELAY_SUPERVISOR_TAIL = ', which looks stuck; pass it on verbatim with SendMessage, or stop it if it cannot get past it:';

/** Whom a relay is for: the subagent's name as its launch described it, and its CLI agent id when known */
export interface RelayTarget {
  name: string;
  agentId?: string;
}

// A backtick would end the code span the name and the id travel in
const unticked = (value: string): string => value.replace(/`/g, "'").replace(/\s+/g, ' ').trim();

/** The text the lead reads for a message it must pass on to one of its subagents. */
export function relayToSubagent(source: 'person' | 'supervisor', target: RelayTarget, words: string): string {
  const head = source === 'person' ? RELAY_PERSON_HEAD : RELAY_SUPERVISOR_HEAD;
  const tail = source === 'person' ? RELAY_PERSON_TAIL : RELAY_SUPERVISOR_TAIL;
  const id = target.agentId ? ` (agent id \`${unticked(target.agentId)}\`)` : '';
  return `${head}\`${unticked(target.name) || 'unnamed'}\`${id}${tail}\n\n${words.trim()}`;
}

export type SystemMessageKind =
  | 'hint'
  | 'auto-hint'
  | 'cancel'
  | 'auto-cancel'
  | 'schedule-cancel'
  | 'orchestration-hint'
  | 'note'
  | 'continuation'
  | 'flow-restart'
  | 'limit-continue'
  | 'restart-continue'
  | 'assistant-resume'
  | 'agent-message-person'
  | 'agent-message-auto'
  | 'relay-person'
  | 'relay-supervisor';

/** `person`: typed by a person and framed by Claudio. `supervisor`: the Supervisor's hint. `claudio`: anything else Claudio wrote. */
export type SystemMessageSource = 'person' | 'supervisor' | 'claudio';

export interface SystemMessage {
  kind: SystemMessageKind;
  source: SystemMessageSource;
  /**
   * What follows the prefix, trimmed. A kind whose whole sentence is the prefix (`limit-continue`,
   * `restart-continue`, `assistant-resume`) or whose prefix is part of the sentence (`cancel`, `auto-cancel`, `continuation`,
   * `flow-restart`) keeps the sentence: `words` is what follows the prefix, trimmed, which is empty for
   * the whole-sentence kinds, so a reader falls back to the full text there.
   */
  words: string;
  /** For a relay (`relay-person`, `relay-supervisor`): the subagent the lead was asked to pass it to */
  agent?: RelayTarget;
}

// Longest first within a family: a prefix must never shadow a longer one that starts the same way
const READERS: readonly { prefix: string; kind: SystemMessageKind; source: SystemMessageSource }[] = [
  { prefix: CHAT_HINT_PREFIX, kind: 'hint', source: 'person' },
  { prefix: ORCHESTRATION_HINT_PREFIX, kind: 'orchestration-hint', source: 'person' },
  { prefix: AGENT_MESSAGE_PERSON_PREFIX, kind: 'agent-message-person', source: 'person' },
  { prefix: CANCEL_NOTICE_PREFIX, kind: 'cancel', source: 'person' },
  { prefix: SCHEDULE_CANCEL_PREFIX, kind: 'schedule-cancel', source: 'person' },
  { prefix: SUPERVISOR_HINT_PREFIX, kind: 'auto-hint', source: 'supervisor' },
  { prefix: AGENT_MESSAGE_SUPERVISOR_PREFIX, kind: 'agent-message-auto', source: 'supervisor' },
  { prefix: AUTO_HINT_PREFIX, kind: 'auto-hint', source: 'claudio' },
  { prefix: AGENT_MESSAGE_AUTO_PREFIX, kind: 'agent-message-auto', source: 'claudio' },
  { prefix: AUTO_CANCEL_NOTICE_PREFIX, kind: 'auto-cancel', source: 'claudio' },
  { prefix: NOTE_PREFIX, kind: 'note', source: 'claudio' },
  { prefix: CONTINUATION_PREFIX, kind: 'continuation', source: 'claudio' },
  { prefix: FLOW_RESTART_PREFIX, kind: 'flow-restart', source: 'claudio' },
  { prefix: LIMIT_MOVED_TEXT, kind: 'limit-continue', source: 'claudio' },
  { prefix: LIMIT_RESET_TEXT, kind: 'limit-continue', source: 'claudio' },
  { prefix: SIGN_IN_CONTINUE_TEXT, kind: 'limit-continue', source: 'claudio' },
  { prefix: LIMIT_CONTINUE_TEXT, kind: 'limit-continue', source: 'claudio' },
  { prefix: RESTART_CONTINUE_TEXT, kind: 'restart-continue', source: 'claudio' },
  { prefix: RESUME_PROMPT, kind: 'assistant-resume', source: 'claudio' },
];

const RELAYS: readonly { head: string; tail: string; kind: SystemMessageKind; source: SystemMessageSource }[] = [
  { head: RELAY_PERSON_HEAD, tail: RELAY_PERSON_TAIL, kind: 'relay-person', source: 'person' },
  { head: RELAY_SUPERVISOR_HEAD, tail: RELAY_SUPERVISOR_TAIL, kind: 'relay-supervisor', source: 'supervisor' },
];
const RELAY_TARGET = /^`([^`\n]*)`(?: \(agent id `([^`\n]*)`\))?/;

function readRelay(t: string): SystemMessage | null {
  for (const r of RELAYS) {
    if (!t.startsWith(r.head)) continue;
    const rest = t.slice(r.head.length);
    const target = RELAY_TARGET.exec(rest);
    if (!target || !rest.slice(target[0].length).startsWith(r.tail)) return null;
    const agent: RelayTarget = { name: target[1] ?? '', ...(target[2] ? { agentId: target[2] } : {}) };
    return { kind: r.kind, source: r.source, words: rest.slice(target[0].length + r.tail.length).trim(), agent };
  }
  return null;
}

/** What kind of Claudio-written message a text is, or null when it is not one (a person's own words, an agent's). */
export function readSystemMessage(text: string): SystemMessage | null {
  const t = text.trimStart();
  const relay = readRelay(t);
  if (relay) return relay;
  for (const r of READERS) {
    if (t.startsWith(r.prefix)) return { kind: r.kind, source: r.source, words: t.slice(r.prefix.length).trim() };
  }
  return null;
}

/** The prefixes of the messages a person's own words travel in, for the lessons' signals, which read the person's corrections */
export const PERSON_HINT_PREFIXES: readonly string[] = [CHAT_HINT_PREFIX, ORCHESTRATION_HINT_PREFIX];
/**
 * The prefixes of the nudges nobody typed, which the lessons' signals skip, and of the relays the lead
 * only passes on to a subagent: neither is the person correcting the lead.
 */
export const NUDGE_PREFIXES: readonly string[] = [CONTINUATION_PREFIX, FLOW_RESTART_PREFIX, LIMIT_MOVED_TEXT, LIMIT_RESET_TEXT, SIGN_IN_CONTINUE_TEXT, LIMIT_CONTINUE_TEXT, RESTART_CONTINUE_TEXT, RESUME_PROMPT, RELAY_PERSON_HEAD, RELAY_SUPERVISOR_HEAD];
