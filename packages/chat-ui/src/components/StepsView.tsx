import type { TranscriptEntry } from '@claudio/shared';
import { ChevronDown } from 'lucide-react';
import { memo, useMemo, useState, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { ICON_SM } from '@claudio/ui/components/icons';
import { StepPiece } from '@claudio/ui/components/pieces';
import { formatDuration, formatList } from '@claudio/ui/lib/format';
import { activityTarget, activityVerb, elapsedSince, formatElapsed } from '@claudio/ui/lib/live';
import { useClockTick } from '@claudio/ui/lib/motion';
import { isFolded, liveActivity, pieceOf, stepsRowOf, turnOf, type StepKind, type StepNoun, type StepRow, type StepsModel, type StepsRow, type StepTitle, type Turn } from '../lib/turn-steps';

/*
 * The steps view (docs/plans/chat-3d-steps.md §1.5, §2): a step row is still `article.msg.msg-step`
 * opening onto the same tool rows, but its title is a piece beside a sentence built from the calls.
 * Everything a step says comes from `turn-steps.ts` as data and is worded here, through i18n.
 */

type Loose = (key: string | string[], options?: Record<string, unknown>) => string;

/** i18next with the keys this view builds at run time: they are checked against the locale files by the tests instead. */
const loose = (t: TFunction<'chat'>): Loose => (key, options) => String(t(key as unknown as 'steps.permission', (options ?? {}) as never));

/** Where the step's one target, or its counted nouns, go in a title: a character no locale string holds. */
const WHAT = '';

/**
 * The variant of a title, by what its calls were pointed at: reading files and running a search are
 * the same kind of step, and still need their own verb. Empty for the kind's own wording.
 */
export function titleVariant(kind: StepKind, title: StepTitle): string {
  const nouns = new Set<StepNoun>(title.counts.map((count) => count.noun));
  const only = (...allowed: StepNoun[]) => nouns.size > 0 && [...nouns].every((noun) => allowed.includes(noun));
  switch (kind) {
    case 'understand':
      if (nouns.size === 0 || only('files', 'images', 'pdfs')) return '';
      if (only('searches')) return title.target ? 'search' : 'searches';
      if (only('pages')) return 'fetch';
      if (only('tools')) return 'tool';
      if (only('commands')) return 'run';
      return 'mixed';
    case 'build':
      if (only('files')) return title.writes === 'whole' ? 'write' : '';
      if (nouns.size === 0) return '';
      if (only('commands')) return 'run';
      if (only('tools')) return 'tool';
      return 'mixed';
    case 'fix':
      return only('commands') ? 'run' : '';
    case 'test':
      // A check that wrote files first names them, then says how the check came back
      if (only('files')) return title.writes === 'whole' ? 'write' : 'edit';
      return '';
    case 'help':
      return only('workflows') ? 'workflow' : '';
    case 'deliver':
      return title.deliver ?? '';
    default:
      return '';
  }
}

export interface Worded {
  /** The whole sentence as text: the `title` a cut line keeps, and what the page announces */
  text: string;
  /** The sentence as drawn: a literal target in mono */
  node: ReactNode;
}

/** A step's title in words (§1.5): one target named in mono, or its things counted and listed. */
export function stepTitleWords(t: TFunction<'chat'>, kind: StepKind, title: StepTitle): Worded {
  const say = loose(t);
  if (title.key === 'steps.permission') {
    const text = say(title.key);
    return { text, node: text };
  }
  const variant = titleVariant(kind, title);
  const keys = variant ? [`${title.key}_${variant}`, title.key] : [title.key];
  const target = title.target?.text ?? null;
  const listed = target === null ? formatList(title.counts.map(({ noun, count }) => say(`steps.noun.${noun}`, { count }))) : '';
  const options: Record<string, unknown> = { what: WHAT };
  if (variant === 'searches') options.count = title.counts[0]?.count ?? 0;
  const sentence = say(keys, options);
  const [before = '', ...rest] = sentence.split(WHAT);
  if (rest.length === 0) return { text: sentence, node: sentence };
  const shown = target ?? listed;
  const after = rest.join(shown);
  // A target that is a label (a count of items, an agent's name said in words) is not a literal
  const literal = target !== null && !title.target?.label;
  return {
    text: `${before}${shown}${after}`,
    node: (
      <>
        {before}
        {literal ? <code>{shown}</code> : shown}
        {after}
      </>
    ),
  };
}

const word = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * Who a `help` step asked, when it asked one agent: its type or name, a literal (`qa`). The tool
 * row names a delegation by its description, which reads as a sentence, not as whom it went to.
 */
function helpTarget(calls: StepRow['calls']): string | null {
  const who = new Set<string>();
  for (const info of calls) {
    if (info.kind !== 'help' || info.call.name === 'Workflow') continue;
    const input = (info.call.input ?? {}) as Record<string, unknown>;
    const name = word(input.subagent_type) || word(input.to) || word(input.recipient);
    if (!name) return null;
    who.add(name);
  }
  return who.size === 1 ? ([...who][0] ?? null) : null;
}

/** A step's title in words, with whom a delegation went to named. */
export function stepWords(t: TFunction<'chat'>, step: Pick<StepRow, 'stepKind' | 'title' | 'calls'>): Worded {
  const who = step.stepKind === 'help' ? helpTarget(step.calls) : null;
  return stepTitleWords(t, step.stepKind, who ? { ...step.title, target: { text: who } } : step.title);
}

/**
 * What a finished turn achieved (§1.4), with "· checks pass" when what it made was then checked. A
 * turn that looked at nothing it could count (it ran a command) says what its last step says: never
 * "0 sources".
 */
export function outcomeWords(t: TFunction<'chat'>, turn: Turn, last?: Pick<StepRow, 'stepKind' | 'title' | 'calls'>): string {
  const say = loose(t);
  const outcome = turn.outcome;
  if (!outcome) return '';
  if (outcome.key === 'steps.outcome.lookedInto' && outcome.count === 0 && last) return stepWords(t, last).text;
  let what: string;
  switch (outcome.key) {
    case 'steps.outcome.failedCheck':
    case 'steps.outcome.checked':
    case 'steps.outcome.fixed':
      what = say(outcome.key);
      break;
    case 'steps.outcome.delivered':
      what = say([`steps.deliver.done_${outcome.deliver}`, 'steps.deliver.done']);
      break;
    default:
      what = say(outcome.key, { count: outcome.count });
  }
  return 'checks' in outcome && outcome.checks ? say('steps.outcome.withChecks', { what }) : what;
}

/** "· 7 steps, 7 min": what the fold line says after its outcome. */
export function foldFactsWords(t: TFunction<'chat'>, turn: Turn): string {
  const say = loose(t);
  const steps = say('steps.fold.steps', { count: turn.steps });
  return turn.durationMs !== null && turn.durationMs >= 1000 ? say('steps.fold.facts', { steps, duration: formatDuration(turn.durationMs) }) : say('steps.fold.factsNoTime', { steps });
}

interface Fact {
  key: string;
  text: string;
  tone?: 'bad' | 'warn';
}

/** The facts after a step's title: what went wrong, said in words and in its colour, then how long it took. */
export function stepFacts(t: TFunction<'chat'>, step: StepRow): Fact[] {
  const say = loose(t);
  const facts: Fact[] = [];
  if (step.state === 'interrupted') facts.push({ key: 'interrupted', text: say('steps.facts.interrupted'), tone: 'warn' });
  if (step.state === 'waiting') facts.push({ key: 'asks', text: say('steps.facts.asks'), tone: 'warn' });
  const runs = step.title.runs ?? 0;
  const failedChecks = step.calls.filter((info) => info.kind === 'test' && info.call.result?.isError === true).length;
  if (step.stepKind === 'test' && step.state === 'failed' && runs > 1) facts.push({ key: 'runs', text: say('steps.facts.failedRuns', { failed: failedChecks, count: runs }), tone: 'bad' });
  else if (step.stepKind === 'test' && runs > 1 && step.state !== 'live' && step.state !== 'waiting') facts.push({ key: 'runs', text: say('steps.facts.runs', { count: runs }) });
  // A failed step already says so in its title; calls that failed inside one that did not are said here
  const failedCalls = step.facts.failedCalls - (step.stepKind === 'test' ? failedChecks : 0);
  if (failedCalls > 0 && step.state !== 'failed') facts.push({ key: 'calls', text: say('steps.facts.failedCalls', { count: failedCalls }), tone: 'bad' });
  const live = step.state === 'live' || step.state === 'waiting';
  if (!live && step.facts.durationMs !== null && step.facts.durationMs >= 1000) facts.push({ key: 'duration', text: formatDuration(step.facts.durationMs) });
  return facts;
}

/** The clock of the live step: one page clock, ticking once a second while the tab is seen. */
function StepClock({ since }: { since: string }) {
  const tick = useClockTick(1000);
  const ms = useMemo(() => elapsedSince(since), [since, tick]);
  return (
    <time className="step-clock" dateTime={since}>
      {formatElapsed(ms)}
    </time>
  );
}

/** What the current call does: the verb in the live colour, the target a literal in mono. */
function LiveLine({ step, cwd }: { step: StepRow; cwd: string | null }) {
  const { t, i18n } = useTranslation('primitives');
  const activity = liveActivity(step, cwd);
  if (!activity) return null;
  const target = activityTarget(activity);
  return (
    <div className="step-live">
      <span className="verb">{t(`activity.${activityVerb(activity)}`).toLocaleLowerCase(i18n.language)}</span>
      {target && (
        <>
          {' '}
          <code>{target}</code>
        </>
      )}
    </div>
  );
}

/** The element id of a step's row, for the fold line that controls it. */
export const stepDomId = (key: string): string => `step-${key.replace(/[^A-Za-z0-9_-]/g, '-')}`;

/**
 * One step: its piece in the timeline's gutter and a one-line title that opens onto the same tool
 * rows `StepView` draws (`body`). The live step stays closed and says what it is doing under its
 * title; a step the guard blocked opens by itself.
 */
export const StepRowView = memo(function StepRowView({
  step,
  joined,
  fresh = false,
  cwd = null,
  body,
  after,
}: {
  step: StepRow;
  /** The next row is part of the same stretch of the timeline: the hairline runs down to it */
  joined: boolean;
  fresh?: boolean;
  cwd?: string | null;
  /** What opening the step shows: its tool rows and thinking */
  body: ReactNode;
  /** What stays under the step, open or not: edit chips, branch cards, sent messages */
  after?: ReactNode;
}) {
  const { t } = useTranslation('chat');
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? step.blocked;
  const live = step.state === 'live' || step.state === 'waiting';
  const piece = pieceOf(step);
  const title = useMemo(() => stepWords(t, step), [t, step]);
  const facts = stepFacts(t, step);
  const factsText = facts.map((fact) => fact.text).join(' · ');
  const since = live ? (liveActivity(step, cwd)?.since || step.startedAt) : null;
  return (
    <article
      id={stepDomId(step.key)}
      className={`msg msg-step is-steps ${step.isSidechain ? 'msg-sidechain' : ''} ${fresh ? 'is-fresh' : ''} ${joined || live ? 'has-next' : ''}`.replace(/\s+/g, ' ').trimEnd()}
      data-step-kind={step.stepKind}
      data-step-state={step.state}
    >
      <StepPiece kind={piece.kind} state={piece.state} />
      <div className="msg-body">
        <Collapsible
          className="fold step-fold"
          open={open}
          onOpenChange={setChosen}
          title={
            <>
              <span className="step-title" title={title.text}>
                {title.node}
              </span>
              {facts.length > 0 && (
                <span className="step-facts" title={factsText}>
                  {facts.map((fact, i) => (
                    <span key={fact.key} className={fact.tone ? `is-${fact.tone}` : undefined}>
                      {i > 0 && ' · '}
                      {fact.text}
                    </span>
                  ))}
                </span>
              )}
              {since && <StepClock since={since} />}
            </>
          }
        >
          {body}
        </Collapsible>
        {live && <LiveLine step={step} cwd={cwd} />}
        {after}
      </div>
    </article>
  );
});

/**
 * A finished turn as one line (§1.4): the piece of its last step, still, what the turn did, and how
 * many steps in how long. It opens the turn again where it is, and folds it back.
 */
export const TurnFold = memo(function TurnFold({
  turn,
  last,
  folded,
  controls,
  onToggle,
}: {
  turn: Turn;
  /** Its last step, whose words stand in when the outcome has nothing to count */
  last?: StepRow;
  folded: boolean;
  controls: string | null;
  onToggle: (turn: Turn, open: boolean) => void;
}) {
  const { t } = useTranslation('chat');
  const outcome = outcomeWords(t, turn, last);
  const facts = foldFactsWords(t, turn);
  return (
    <button
      type="button"
      className={`turn-fold ${turn.isSidechain ? 'is-sidechain' : ''}`.trimEnd()}
      aria-expanded={!folded}
      aria-controls={!folded && controls ? controls : undefined}
      data-turn={turn.key}
      onClick={() => onToggle(turn, folded)}
    >
      {turn.last && <StepPiece kind={turn.last.kind} state={turn.last.state} />}
      <span className="turn-fold-title" title={outcome}>
        {outcome}
      </span>
      <span className="turn-fold-facts">{facts}</span>
      <ChevronDown {...ICON_SM} className="turn-fold-chevron" aria-hidden />
    </button>
  );
});

/** Short prose between two steps: the entry's own view, drawn as a muted line in the timeline. */
export function NarrationRow({ joined, children }: { joined: boolean; children: ReactNode }) {
  return <div className={`step-say ${joined ? 'has-next' : ''}`.trimEnd()}>{children}</div>;
}

// ---------- the list's state, as pure functions ----------

/**
 * The turns open now: the person's choices, and the last turn while the chat is still on it (writing
 * its answer included), so a turn never folds and opens again between two of its steps.
 */
export function openTurns(model: StepsModel, chosen: ReadonlyMap<string, boolean>, busy: boolean): { open: ReadonlyMap<string, boolean>; held: string | null } {
  const last = model.turns.at(-1);
  if (!busy || !last || chosen.has(last.key) || !isFolded(last, chosen)) return { open: chosen, held: null };
  return { open: new Map(chosen).set(last.key, true), held: last.key };
}

/** The rows drawn: the folds applied, and no fold line over a turn held open while it is worked on. */
export function shownRows(model: StepsModel, rows: StepsRow[], held: string | null): StepsRow[] {
  return held === null ? rows : rows.filter((row) => !(row.kind === 'turn-fold' && row.turn.key === held));
}

/** A search hit or a `focus` inside a folded turn opens that turn first (§1.4): the person's choices with it open. */
export function openForFocus(model: StepsModel, chosen: ReadonlyMap<string, boolean>, entry: TranscriptEntry): ReadonlyMap<string, boolean> {
  const turn = turnOf(model, entry);
  return turn && isFolded(turn, chosen) ? new Map(chosen).set(turn.key, true) : chosen;
}

/** The row a focus lands on. */
export const focusRow = (model: StepsModel, entry: TranscriptEntry): StepsRow | undefined => stepsRowOf(model, entry);

/**
 * The rows the timeline's hairline runs down from: a step or a line of narration whose next row on
 * screen is a step or narration of the same turn.
 */
export function joinedRows(rows: readonly StepsRow[]): Set<string> {
  const joined = new Set<string>();
  rows.forEach((row, i) => {
    const next = rows[i + 1];
    if (!next || (row.kind !== 'turn-step' && row.kind !== 'turn-say') || (next.kind !== 'turn-step' && next.kind !== 'turn-say')) return;
    if (row.turn === next.turn && (row.kind !== 'turn-step' || next.kind !== 'turn-step' || row.segment === next.segment)) joined.add(row.key);
  });
  return joined;
}

/** The first row a fold line opens onto, for its `aria-controls`. */
export function firstHidden(turn: Turn): string | null {
  const key = turn.stepKeys[0];
  return key ? stepDomId(key) : null;
}

/** The step being worked on now, if any: the one the page announces once. */
export const liveStep = (model: StepsModel): StepRow | undefined =>
  model.rows.filter((row): row is StepRow => row.kind === 'turn-step' && (row.state === 'live' || row.state === 'waiting')).at(-1);
