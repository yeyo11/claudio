import type { ChatChildren, ChatScheduleEvent, ContentBlock, EditStep, SentToAgent, TranscriptEntry } from '@claudio/shared';
import { AlarmClock, AlarmClockOff, ArrowRight, ArrowRightLeft, ArrowUpRight, Brain, CircleAlert, CircleX, CircleStop, Check, Coins, Copy, Hourglass, Info, PanelRightOpen, Radio, ShieldAlert, SquareCheck, Terminal, User, Zap, type LucideIcon } from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState, useId } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useChatUi } from '../lib/context';
import { upperFirst, useAgentName, useRiskContext } from '../lib/agent';
import { lensOf, toolHint, type ToolHint } from '../lib/tool-lens';
import { isLeadRelay, listedAgents, readAgentEntry, readHarnessNotes, sentMessageOf, systemFolds, systemLabelKey, systemWords, type AgentEntry } from '../lib/agent-messages';
import { withRelays, type ListedRow } from '../lib/relay-rows';
import { AgentDirectoryScope, AgentMessageCard, LeadRelayRow, RelayRow, endName, endOf, SystemRow, useAgentDirectory, useMeshDirectory, type AgentDirectory, type AgentEnd, type MeshDirectory } from './AgentMessages';
import { MESH_SEND_TOOL, meshSentOf, recipientName } from '../lib/mesh-messages';
import { toolKindLabel } from '../lib/wire-words';
import { editChips } from '../lib/edit-chips';
import { holdsGuardBlock, readGuardResult, readNotices, type Notice, type NoticeKind } from '../lib/chat-notice';
import { justStreamed, streamedHeight } from '../lib/chat-stream';
import { callCount, callHint, isDelegation, resultOf, rowOf, stepDuration, stepTools, transcriptRows, type StepCall, type StepPart, type TranscriptRow } from '../lib/chat-steps';
import { formatDuration, formatClock, formatDateTime, formatHour, truncate } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { CompactionDivider, type CompactionActions } from './CompactionDivider';
import { BranchCard } from './LiveBranches';
import { branchesOfStep, type Branch } from '../lib/chat-branches';
import { AttachedFiles, MediaBlock, splitAttached } from './Attachments';
import { splitContinued } from '../lib/continued-note';
import { RiskTag, useToolRisk } from './RiskTag';
import { ToolBody } from './ToolBody';
import { StepMedia, ToolMediaSource, type ToolMediaUrl } from './ToolMedia';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import type { MenuEntry } from '@claudio/ui/components/controls/Menu';
import { MoreActions } from '@claudio/ui/components/controls/MoreActions';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { Tag } from '@claudio/ui/components/ui';
import { BrandMark, ICON_SM, toolIcon } from '@claudio/ui/components/icons';
import { Spinner } from '@claudio/ui/components/Spinner';
import { useToast } from '@claudio/ui/components/Toast';
import { CopyButton } from '@claudio/ui/components/ui';
import { VirtualList, type ScrollToEnd } from '@claudio/ui/components/VirtualList';
import { copyText } from '@claudio/ui/lib/clipboard';
import { useChatView, type ChatView } from '../lib/chat-view';
import { isFolded, stepRows, visibleRows, type StepRow, type StepsModel, type StepsRow, type Turn } from '../lib/turn-steps';
import { firstHidden, focusRow, joinedRows, liveStep, NarrationRow, openForFocus, openTurns, shownRows, StepRowView, stepWords, TurnFold } from './StepsView';

const loadMarkdown = () => import('@claudio/ui/components/Markdown');
const Markdown = lazy(loadMarkdown);
/**
 * Starts loading the renderer, so the first answer on the page is never drawn as raw text first.
 * Its failure is not reported: an aborted preload says nothing about the build, and `lazy` loads it
 * again when the renderer is drawn (see `warmChatsCode` in apps/web/src/App.tsx).
 */
export const preloadMarkdown = (): void => void loadMarkdown().catch(() => undefined);

/**
 * Markdown the way chat apps show it: GFM tables and task lists, highlighted code, safe links. The
 * renderer loads on first use; until then the text shows as typed, so nothing waits on it.
 * `streaming` marks text that is still growing, so only its last block is parsed on every update.
 */
export const RichText = memo(function RichText({ text, className = '', streaming = false }: { text: string; className?: string; streaming?: boolean }) {
  return (
    <div className={`rich md ${className}`}>
      <Suspense fallback={<div className="prose">{text}</div>}>
        <Markdown text={text} streaming={streaming} />
      </Suspense>
    </div>
  );
});

function ThinkingFold({ text }: { text: string }) {
  const { t } = useTranslation('chat');
  return (
    <Collapsible
      className="fold fold-thinking"
      title={
        <>
          <Brain {...ICON_SM} className="fold-icon" />
          <span className="tool-name">{t('transcript.thinking')}</span>
        </>
      }
    >
      <div className="prose muted fold-body">{text}</div>
    </Collapsible>
  );
}

/** What Claudio told the agent of a chat continued from another device: folded under the person's words */
function ContinuedFold({ note, origin }: { note: string; origin: string | null }) {
  const { t } = useTranslation('chat');
  return (
    <Collapsible
      className="fold fold-continued"
      title={
        <>
          <ArrowUpRight {...ICON_SM} className="fold-icon" aria-hidden />
          <span>{origin ? t('transcript.continuedFrom', { name: origin }) : t('transcript.continuedFromDevice')}</span>
        </>
      }
    >
      <div className="prose muted fold-body">{note}</div>
    </Collapsible>
  );
}

function Block({ block, role, streaming = false }: { block: ContentBlock; role: 'user' | 'assistant'; streaming?: boolean }) {
  const { t } = useTranslation('chat');
  switch (block.type) {
    case 'text': {
      // The note Claudio adds to a chat continued from another device is the agent's, drawn folded
      const continued = role === 'user' ? splitContinued(block.text) : null;
      const { text, files } = splitAttached(continued ? continued.text : block.text);
      return (
        <>
          {/* What a person typed is shown as typed, the way chat apps do; Claude's answers are markdown */}
          {text.trim() && (role === 'user' ? <div className="prose">{text.trim()}</div> : <RichText text={text} streaming={streaming} />)}
          {continued?.note && <ContinuedFold note={continued.note} origin={continued.origin} />}
          <AttachedFiles files={files} />
        </>
      );
    }
    case 'image':
    case 'document':
      return <MediaBlock kind={block.type} mediaType={block.mediaType} name={block.name} uploadId={block.uploadId} />;
    case 'thinking':
      return <ThinkingFold text={block.text} />;
    // A call or a result outside a step: what is left of a turn whose other half is not held
    case 'tool_use':
      return <CallRow call={{ kind: 'call', id: block.id, name: block.name, input: block.input, result: null }} settled />;
    case 'tool_result':
      return <LoneResult block={block} />;
  }
}

/** A result whose call is on a page not read yet: a row of its own, with a viewer of its own. */
function LoneResult({ block }: { block: Extract<ContentBlock, { type: 'tool_result' }> }) {
  const call = useMemo<StepCall>(() => ({ kind: 'call', id: block.toolUseId, name: null, input: null, result: resultOf(block) }), [block]);
  const parts = useMemo(() => [call], [call]);
  return (
    <StepMedia parts={parts}>
      <CallRow call={call} settled />
    </StepMedia>
  );
}

/**
 * A message sent through the wrapper names its files in a list, which shows each one; the image and
 * PDF blocks it also carries would show them twice.
 */
function withoutListedMedia(blocks: ContentBlock[]): ContentBlock[] {
  const listed = blocks.some((b) => b.type === 'text' && b.text.includes('<attached-files>'));
  return listed ? blocks.filter((b) => b.type !== 'image' && b.type !== 'document') : blocks;
}

/** The time a row was written: out of the way until the reader points at the row or moves into it. */
function RowTime({ at }: { at: string | null }) {
  if (!at) return null;
  return (
    <time className="msg-time" dateTime={at} title={formatDateTime(at)}>
      {formatClock(at)}
    </time>
  );
}

const NOTICE_ICONS: Record<NoticeKind, LucideIcon> = {
  task: Zap,
  monitor: Radio,
  reminder: Info,
  command: Terminal,
  output: Terminal,
  interrupt: CircleStop,
  'compaction-failed': CircleX,
  account: ArrowRightLeft,
  credits: Coins,
  'credits-stopped': CircleStop,
  guard: ShieldAlert,
  'no-room': Hourglass,
};

type NoticeT = (key: string, options?: Record<string, unknown>) => string;

/** The words of a notice's line: what Claudio said, in the reader's language where Claudio said it as data */
function noticeDetail(notice: Notice, t: NoticeT): string {
  if (notice.kind === 'no-room') {
    const whose = notice.loose ? t('transcript.notice.noRoom.loose') : notice.detail ? t('transcript.notice.noRoom.project', { project: notice.detail }) : t('transcript.notice.noRoom.thisProject');
    const until = notice.until ? t('transcript.notice.noRoom.until', { time: formatHour(notice.until) }) : '';
    return `${whose}${until}. ${t(notice.once ? 'transcript.notice.noRoom.waitOrOnce' : 'transcript.notice.noRoom.wait')}`;
  }
  if (notice.config) return t(notice.config === 'own' ? 'transcript.notice.accountOwnConfig' : 'transcript.notice.accountSharedConfig', { name: notice.detail });
  return notice.detail;
}

/**
 * Something the system said, not the person: a quiet strip — small and faint, in the
 * accent colour, with its payload behind a fold — so a reader never mistakes it for a message.
 */
function NoticeRow({ notice }: { notice: Notice }) {
  const { t } = useTranslation('chat');
  const loose: NoticeT = (key, options) => String(t(key as 'transcript.notice.account', options ?? {}));
  const Icon = NOTICE_ICONS[notice.kind];
  const detail = noticeDetail(notice, loose);
  const failed = notice.kind === 'compaction-failed' || notice.missing === true || (Boolean(notice.status) && notice.status !== 'completed');
  const line = (
    <>
      <Icon {...ICON_SM} className="notice-icon" />
      <span className="notice-label">{t(notice.missing ? 'transcript.notice.guardMissing' : notice.rotated ? 'transcript.notice.accountRotated' : `transcript.notice.${notice.kind}`)}</span>
      {notice.rule && <span className="notice-rule">{notice.rule}</span>}
      {notice.status && <span className={`notice-status ${failed ? 'is-bad' : 'is-ok'}`}>{notice.status}</span>}
      {/* Two lines at most: what the system says is worth a glance, not a screen of the conversation */}
      <span className="notice-detail" title={detail}>
        {detail}
      </span>
    </>
  );
  const tone = `notice is-${notice.kind} ${failed ? 'is-bad' : ''}`.trim();
  if (!notice.body) return <div className={tone}>{line}</div>;
  return (
    <Collapsible className={`fold notice-fold ${tone}`} title={line}>
      {/* Behind the fold the whole of it, the line included: the line above may have been cut */}
      <div className="notice-body">{`${notice.detail}\n${notice.body}`}</div>
    </Collapsible>
  );
}

/**
 * A turn the agent scheduled, which fired (its answer follows, with no message of the person's before
 * it) or was dropped with the process that held it: a notice's line in the machine's voice, the prompt
 * as what it says. A dropped one is warn: it will not run, and nobody stopped it on purpose.
 */
function ScheduleRow({ event }: { event: ChatScheduleEvent }) {
  const { t } = useTranslation('chat');
  const dropped = event.kind === 'dropped';
  const Icon = dropped ? AlarmClockOff : AlarmClock;
  const label = t(`transcript.schedule.${event.source}.${event.kind}`);
  return (
    <div className={`notice is-schedule ${dropped ? 'is-schedule-dropped' : ''}`.trim()} data-schedule={event.kind}>
      <Icon {...ICON_SM} className="notice-icon" aria-hidden />
      <span className="notice-label">{label}</span>
      <span className="notice-detail" title={event.prompt}>
        {event.prompt}
      </span>
      <RowTime at={event.at} />
    </div>
  );
}

/**
 * What a `user` entry really holds: the prose a person typed, and the notices the harness wrote
 * into it. Only user entries carry them, and a message that is nothing but notices has no prose.
 */
function readEntry(entry: TranscriptEntry): { blocks: ContentBlock[]; notices: Notice[] } {
  if (entry.role !== 'user') return { blocks: entry.blocks, notices: [] };
  const notices: Notice[] = [];
  const blocks: ContentBlock[] = [];
  for (const block of entry.blocks) {
    if (block.type !== 'text') {
      blocks.push(block);
      continue;
    }
    const read = readNotices(block.text);
    notices.push(...read.notices);
    if (read.prose) blocks.push({ type: 'text', text: read.prose });
  }
  return { blocks, notices };
}

/** A compaction's summary as Markdown: the text blocks of its entry. */
function SummaryText({ entry }: { entry: TranscriptEntry }) {
  const text = entry.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n');
  return <RichText text={text} />;
}

/** What the chat page lets a person do with one message: where its menu comes from. */
export interface MessageActions {
  /** "Create a task from this message": in Backlog of the chat's project, linked to the chat */
  createTask: {
    run: (text: string) => void;
    /** Where the task will land, said under the item */
    hint: string;
    /** Why there is nowhere to put one now; the item stays, and says so */
    disabledReason?: string;
  };
}

/** A message's words as it was written, without the files listed after them: what copying it or making a task of it takes. */
function messageText(blocks: readonly ContentBlock[]): string {
  return blocks
    .flatMap((block) => (block.type === 'text' ? [splitAttached(splitContinued(block.text).text).text.trim()] : []))
    .filter(Boolean)
    .join('\n\n');
}

const QUOTE_CHARS = 120;

/**
 * The `⋯` of a message: copy it, or make a task of it. It shows while the message is pointed at or
 * focused, beside a copy button on a desktop; on a phone it is always there and opens a sheet that
 * quotes the message it acts on.
 */
function MessageMenu({ text, actions }: { text: string; actions: MessageActions }) {
  const { t } = useTranslation('chat');
  const toast = useToast();
  const narrow = useMediaQuery(NARROW);
  const { createTask } = actions;
  const entries: MenuEntry[] = [
    {
      id: 'copy',
      icon: Copy,
      label: t('messageMenu.copy'),
      onSelect: () => void copyText(text).then((copied) => (copied ? toast.success(t('messageMenu.copied')) : toast.error(t('messageMenu.copyFailed')))),
    },
    { id: 'task-separator', separator: true },
    {
      id: 'task',
      icon: SquareCheck,
      label: createTask.disabledReason ? (
        t('messageMenu.createTask')
      ) : (
        <span className="msg-menu-task">
          {t('messageMenu.createTask')}
          <span className="msg-menu-hint">{createTask.hint}</span>
        </span>
      ),
      onSelect: () => createTask.run(text),
      disabled: Boolean(createTask.disabledReason),
      disabledReason: createTask.disabledReason,
    },
  ];
  return (
    <div className="msg-actions" data-find-ignore>
      {!narrow && <CopyButton text={text} label={t('messageMenu.copy')} />}
      <MoreActions entries={entries} label={t('messageMenu.label')} title={`«${truncate(text.replace(/\s+/g, ' '), QUOTE_CHARS)}»`} />
    </div>
  );
}

/** The entry with its text replaced by the person's own words: the prefix Claudio framed them in is not theirs. */
function withWords(entry: TranscriptEntry, words: string): TranscriptEntry {
  const rest = entry.blocks.filter((block) => block.type !== 'text');
  return { ...entry, blocks: [{ type: 'text', text: words }, ...rest] };
}

/** "You → E2" over a message the person wrote straight to this subagent: the lead never saw it. */
function PersonToAgentHead() {
  const { t } = useTranslation('chat');
  const directory = useAgentDirectory();
  return (
    <span className="msg-role agent-msg-route">
      {t('agentMessage.you')}
      <ArrowRight size={12} strokeWidth={2} className="agent-msg-arrow" aria-label={t('agentMessage.to')} />
      <span className="agent-msg-name">{endName({ kind: 'self' }, directory, t)}</span>
    </span>
  );
}

/**
 * A line no person typed into this transcript: a message from another agent, or one of Claudio's
 * own. Each stands outside the bubbles, so it is never read as the person speaking.
 */
function AgentEntryView({ entry, read }: { entry: TranscriptEntry; read: Exclude<AgentEntry, { kind: 'hint' | 'person-to-agent' }> }) {
  const { t } = useTranslation('chat');
  const directory = useAgentDirectory();
  // Where a line lands says who received it: the lead's own transcript, or a subagent's
  const receiver: AgentEnd = entry.isSidechain || directory?.self ? { kind: 'self' } : { kind: 'lead' };
  if (read.kind === 'system' && isLeadRelay(read.message)) {
    return (
      <div data-entry-id={entry.uuid} className="msg msg-sys">
        <div className="msg-body">
          <LeadRelayRow message={read.message} text={read.text} at={entry.timestamp} />
        </div>
      </div>
    );
  }
  if (read.kind === 'system') {
    const words = systemWords(read.message, read.text);
    const labelKey = systemLabelKey(read.message);
    return (
      <div data-entry-id={entry.uuid} className="msg msg-sys">
        <div className="msg-body">
          <SystemRow label={t(labelKey)} words={words} at={entry.timestamp} received={systemFolds(read.message, read.text) ? read.text.trim() : null} />
        </div>
      </div>
    );
  }
  if (read.kind === 'mesh') return <MeshEntryView entry={entry} read={read} receiver={receiver} />;
  const from: AgentEnd = read.kind === 'peer' ? endOf(read.from, directory, read.fallbackName) : read.kind === 'from-lead' ? { kind: 'lead' } : { kind: 'named', name: read.plugin };
  return (
    <div data-entry-id={entry.uuid} className="msg msg-agent">
      <div className="msg-body">
        <AgentMessageCard from={from} to={receiver} body={read.body} at={entry.timestamp} handback={read.kind === 'peer' && read.handback} notes={read.notes} />
      </div>
    </div>
  );
}

/**
 * A message from an agent of another device or person: the sender from Claudio's record of the chat's
 * inbox, by the line's id, never from the envelope's header. Until the record is at hand the card says
 * only that another agent wrote it.
 */
function MeshEntryView({ entry, read, receiver }: { entry: TranscriptEntry; read: Extract<AgentEntry, { kind: 'mesh' }>; receiver: AgentEnd }) {
  const { t } = useTranslation('chat');
  const mesh = useMeshDirectory();
  const record = mesh?.received(read.id) ?? null;
  const from: AgentEnd = record ? record.from : { kind: 'named', name: t('agentMessage.mesh.otherAgent') };
  return (
    <div data-entry-id={entry.uuid} className="msg msg-agent">
      <div className="msg-body">
        <AgentMessageCard from={from} to={receiver} body={record?.text ?? read.body} at={entry.timestamp} />
      </div>
    </div>
  );
}

export const EntryView = memo(function EntryView({
  entry,
  continued = false,
  fresh = false,
  streamedCopy = false,
  actions,
}: {
  entry: TranscriptEntry;
  continued?: boolean;
  /** Said a moment ago: the row rises into place once */
  fresh?: boolean;
  /** An answer streamed a moment ago: drawn with the streaming markup, so the swap from the live copy changes nothing */
  streamedCopy?: boolean;
  /** The chat page's menu for a message; left out, a message has none (a subagent's transcript) */
  actions?: MessageActions;
}) {
  const { t } = useTranslation('chat');
  const agentName = useAgentName();
  const agentEntry = useMemo(() => readAgentEntry(entry), [entry]);
  const read = useMemo(() => readEntry(agentEntry?.kind === 'hint' || agentEntry?.kind === 'person-to-agent' ? withWords(entry, agentEntry.words) : entry), [entry, agentEntry]);
  const { blocks, notices } = read;
  // Whatever way it got here, a compaction marker or its summary is never drawn as the person's message
  if (entry.compaction) {
    const summary = entry.compaction.part === 'summary';
    return <CompactionDivider boundary={summary ? null : entry} summary={summary ? entry : null} summaryBody={summary ? <SummaryText entry={entry} /> : null} />;
  }
  if (agentEntry && agentEntry.kind !== 'hint' && agentEntry.kind !== 'person-to-agent') return <AgentEntryView entry={entry} read={agentEntry} />;
  const onlyToolResults = entry.role === 'user' && entry.blocks.every((b) => b.type === 'tool_result');
  const role = onlyToolResults ? 'tool' : entry.role;
  // A hint and a message written straight to a subagent always say so, even under another of the person's
  const tagged = agentEntry?.kind === 'hint' || agentEntry?.kind === 'person-to-agent';
  const head = !onlyToolResults && (!continued || tagged);
  // Nothing but notices: they stand on their own, without an avatar and without a name on them
  if (notices.length > 0 && blocks.length === 0) {
    return (
      <div className="msg msg-notice">
        <span className="avatar-gap" aria-hidden />
        <div className="msg-body">
          {notices.map((notice, i) => (
            <NoticeRow key={i} notice={notice} />
          ))}
          <RowTime at={entry.timestamp} />
        </div>
      </div>
    );
  }
  return (
    <article data-entry-id={entry.uuid} className={`msg msg-${role} ${entry.isSidechain ? 'msg-sidechain' : ''} ${continued ? 'is-continued' : ''} ${fresh ? 'is-fresh' : ''}`.trimEnd()}>
      {head ? <Avatar role={entry.role} /> : <span className="avatar-gap" aria-hidden />}
      <div className="msg-body">
        <RowTime at={entry.timestamp} />
        {head && (
          <header className={`msg-head ${tagged ? 'is-shown' : ''}`.trimEnd()}>
            {agentEntry?.kind === 'person-to-agent' ? (
              <PersonToAgentHead />
            ) : (
              <span className="msg-role">{entry.role === 'user' ? t('transcript.user') : agentName}</span>
            )}
            {agentEntry?.kind === 'hint' && <Tag tone="info">{t('hint.tag')}</Tag>}
            {entry.isSidechain && !tagged && <span className="badge badge-info">{t('transcript.subagent')}</span>}
            {entry.model && <span className="muted small msg-model">{entry.model}</span>}
          </header>
        )}
        {withoutListedMedia(blocks).map((block, i) => (
          <Block key={i} block={block} role={entry.role} streaming={streamedCopy} />
        ))}
        {notices.map((notice, i) => (
          <NoticeRow key={`notice-${i}`} notice={notice} />
        ))}
        {actions && !onlyToolResults && <EntryMenu blocks={blocks} actions={actions} />}
      </div>
    </article>
  );
});

function EntryMenu({ blocks, actions }: { blocks: ContentBlock[]; actions: MessageActions }) {
  const text = useMemo(() => messageText(blocks), [blocks]);
  return text ? <MessageMenu text={text} actions={actions} /> : null;
}

function Avatar({ role }: { role: 'user' | 'assistant' }) {
  return (
    <span className={`avatar avatar-${role}`} aria-hidden>
      {role === 'user' ? <User {...ICON_SM} /> : <BrandMark size={26} />}
    </span>
  );
}

/** A delegation whose subagent can be opened, and how. */
export interface SubagentLink {
  find: (input: unknown) => string | null;
  open: (agentId: string) => void;
}

/** The row of a `SendMessage` says who it went to and what about; a `ListAgents`, how many it found. */
function agentToolHint(call: StepCall, directory: AgentDirectory | null, t: TFunction<'chat'>, mesh: MeshDirectory | null = null): ToolHint | null {
  if (call.name === 'SendMessage') {
    const sent = sentMessageOf(call.input, call.result);
    const to = endName(endOf(sent.to, directory), directory, t);
    return sent.summary ? { text: `→ ${to}`, aside: `· ${sent.summary}`, label: true } : { text: `→ ${to}`, label: true };
  }
  if (call.name === MESH_SEND_TOOL) {
    const sent = meshSentOf(call.input, call.result);
    const to = mesh?.sent(sent.id ?? '')?.to.name;
    return to ? { text: `→ ${to}`, label: true } : null;
  }
  if (call.name === 'ListAgents' || call.name === 'ListPeers') {
    return { text: call.result && !call.result.isError ? t('agentMessage.listAgents', { count: listedAgents(call.result.content) }) : '', label: true };
  }
  return null;
}

/** When the call that made it was written, for the card under the step. */
const callTime = (row: Extract<TranscriptRow, { kind: 'step' }>, id: string): string | null =>
  row.entries.find((entry) => entry.blocks.some((block) => block.type === 'tool_use' && block.id === id))?.timestamp ?? row.startedAt;

/**
 * The messages a step sent with `SendMessage`, each as the card the receiver sees too; the row in the
 * step keeps its one-line lens.
 */
function SentMessages({ row }: { row: Extract<TranscriptRow, { kind: 'step' }> }) {
  const { t } = useTranslation('chat');
  const directory = useAgentDirectory();
  const mesh = useMeshDirectory();
  const calls = row.parts.flatMap((part) => (part.kind === 'call' && (part.name === 'SendMessage' || part.name === MESH_SEND_TOOL) ? [part] : []));
  if (calls.length === 0) return null;
  const sender: AgentEnd = row.isSidechain || directory?.self ? { kind: 'self' } : { kind: 'lead' };
  return (
    <>
      {calls.map((call) => {
        if (call.name === MESH_SEND_TOOL) {
          // Sent by this chat for the person, to a member of its shared project ("You → Ana", 10.3 A)
          const sent = meshSentOf(call.input, call.result);
          const view = sent.id ? (mesh?.sent(sent.id) ?? null) : null;
          const to: AgentEnd = { kind: 'remote', person: { id: sent.to, name: recipientName(view, sent.to, mesh?.member) ?? t('agentMessage.mesh.aMember') }, device: { id: '', name: '' }, agent: null, chat: sent.toChat ?? '', project: '' };
          return <AgentMessageCard key={call.id} from={{ kind: 'you' }} to={to} body={sent.text} at={callTime(row, call.id)} delivery={view} notSent={sent.failed ? { reason: call.result?.content ?? '' } : undefined} />;
        }
        const sent = sentMessageOf(call.input, call.result);
        return <AgentMessageCard key={call.id} from={sender} to={endOf(sent.to, directory)} body={sent.body} at={callTime(row, call.id)} notSent={sent.sent === false ? { reason: sent.reason } : undefined} />;
      })}
    </>
  );
}

/**
 * One tool call as one row: its name, what it was pointed at in mono, a rail coloured by how it
 * came back, and the input and result behind the fold. `settled` is a call that will not come back
 * any more as far as this page knows (the turn is over), so it is not shown as running.
 */
function CallRow({ call, settled, subagents }: { call: StepCall; settled: boolean; subagents?: SubagentLink }) {
  const { t } = useTranslation('chat');
  const running = call.result === null && !settled && call.name !== null;
  const outcome = call.result ? (call.result.isError ? 'error' : 'ok') : running ? 'running' : 'none';
  // A delegation to the `web-fetch` subagent is a fetch, and shows as one
  const Icon = call.name ? toolIcon(lensOf(call.name, call.input) === 'fetch' ? 'WebFetch' : call.name) : CircleAlert;
  const agentId = subagents && isDelegation(call.name) ? subagents.find(call.input) : null;
  const { cwd } = useRiskContext();
  const directory = useAgentDirectory();
  const mesh = useMeshDirectory();
  const hint = agentToolHint(call, directory, t, mesh) ?? (call.name ? toolHint(call.name, call.input, cwd, callHint) : { text: truncate(readHarnessNotes(call.result?.content ?? '').body.replace(/\s+/g, ' '), 110) || (call.result?.media ? t('transcript.call.files', { count: call.result.media.length }) : t('transcript.empty')) });
  const hintId = useId();
  const hintText = hint.items !== undefined ? t('transcript.call.items', { count: hint.items }) : hint.findings !== undefined ? t('transcript.call.findingsCount', { count: hint.findings }) : hint.text;
  // Scored from the input, so a call still waiting for its result already shows it
  const risk = useToolRisk(call.name, call.input);
  // A call the guard blocked is the guard's strip, not a failed call: the reason is the fold
  const blocked = call.result?.isError ? readGuardResult(call.result.content, hint.text) : null;
  if (blocked) return <NoticeRow notice={blocked} />;
  return (
    <div className={`call-row is-${outcome}`}>
      <Collapsible
        className="fold fold-call"
        title={
          <>
            {running ? <Spinner className="fold-icon" /> : <Icon {...ICON_SM} className="fold-icon" />}
            <span className="tool-name">{call.name !== null ? toolKindLabel(call.name) : (call.result?.isError ? t('transcript.toolError') : t('transcript.toolResult'))}</span>
            {/* The line may end in an ellipsis: its whole text is the hint's description, and the opened row's body */}
            <span className={hint.label ? 'tool-hint is-label' : 'tool-hint'} aria-describedby={hintText ? hintId : undefined}>
              {hintText}
              {hint.aside && <span className="tool-hint-aside"> {hint.aside}</span>}
            </span>
            <RiskTag risk={risk} />
            {/* The rail's colour is not the only thing that says it failed */}
            {outcome === 'error' && <span className="call-outcome">{t('transcript.callFailed')}</span>}
            {outcome === 'running' && <span className="sr-only">{t('transcript.callRunning')}</span>}
          </>
        }
      >
        <ToolBody call={call} running={running} />
      </Collapsible>
      {hintText && (
        <span id={hintId} hidden>
          {hint.aside ? `${hintText} ${hint.aside}` : hintText}
        </span>
      )}
      {agentId && subagents && (
        <Tooltip content={t('transcript.openSubagent')}>
          <button type="button" className="icon-btn call-open" aria-label={t('transcript.openSubagent')} onClick={() => subagents.open(agentId)}>
            <PanelRightOpen {...ICON_SM} />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

function PartView({ part, settled, subagents }: { part: StepPart; settled: boolean; subagents?: SubagentLink }) {
  return part.kind === 'thinking' ? <ThinkingFold text={part.text} /> : <CallRow call={part} settled={settled} subagents={subagents} />;
}

/** Where a chat's edits lead: its review screen, on the step of each file. */
export interface TranscriptEdits {
  chatId: string;
  /** The chat's steps by id, once read: until then a chip has its name and no counts */
  steps: ReadonlyMap<string, EditStep> | null;
}

/** One chip per file a tool group edited, each opening its step in the review. */
function EditChips({ parts, edits }: { parts: StepPart[]; edits: TranscriptEdits }) {
  const { t } = useTranslation('chat');
  const { paths } = useChatUi();
  const chips = useMemo(() => editChips(parts, edits.steps), [parts, edits.steps]);
  if (chips.length === 0) return null;
  return (
    <div className="edit-chips" role="group" aria-label={t('edits.label')}>
      {chips.map((chip) => {
        const counted = chip.additions !== null && chip.deletions !== null;
        return (
          <Link
            key={chip.file}
            to={paths.chatChangeStep(edits.chatId, chip.stepId)}
            className="edit-chip"
            title={chip.file}
          >
            {/* Named by the file it shows; its counts, drawn for the eye, and where it leads are said off screen */}
            <span>{chip.name}</span>
            <span className="sr-only">
              {counted ? t('edits.chipCountsAfter', { additions: chip.additions, deletions: chip.deletions }) : t('edits.chipAfter')}
            </span>
            {counted && (
              <span className="obs-counts" aria-hidden>
                {chip.additions ? <span className="obs-add">+{chip.additions}</span> : null}
                {chip.additions && chip.deletions ? ' ' : null}
                {chip.deletions ? <span className="obs-del">−{chip.deletions}</span> : null}
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}

/**
 * A turn's tool calls, folded into one block that says how many and how long. The step being worked
 * on right now is open and carries the live rail; once it is done it folds away, unless the reader
 * opened or closed it themselves, or the guard blocked one of its calls.
 */
export const StepView = memo(function StepView({
  row,
  current,
  subagents,
  fresh = false,
  branches,
  onOpenBranch,
  edits,
}: {
  row: Extract<TranscriptRow, { kind: 'step' }>;
  current: boolean;
  subagents?: SubagentLink;
  fresh?: boolean;
  /** The chat's edits, so the files this step edited show as chips; none where the transcript is not a chat's page */
  edits?: TranscriptEdits;
  /** The subagents, background commands and workflows its calls started, each a card under the step */
  branches?: Branch[];
  onOpenBranch?: (branch: Branch) => void;
}) {
  const { t } = useTranslation('chat');
  const [chosen, setChosen] = useState<boolean | null>(null);
  const blocked = useMemo(() => holdsGuardBlock(row.parts), [row.parts]);
  const open = chosen ?? (current || blocked);
  const count = callCount(row.parts);
  const failed = row.parts.filter((p) => p.kind === 'call' && p.result?.isError).length;
  const duration = stepDuration(row);
  const tools = stepTools(row.parts);
  return (
    <StepMedia parts={row.parts}>
    <article className={`msg msg-step ${row.isSidechain ? 'msg-sidechain' : ''} ${current ? 'is-current' : ''} ${fresh ? 'is-fresh' : ''}`.trimEnd()}>
      <span className="avatar-gap" aria-hidden />
      <div className="msg-body">
        <RowTime at={row.startedAt} />
        <Collapsible
          className={`fold tool-step ${current ? 'live-rail' : ''}`}
          open={open}
          onOpenChange={setChosen}
          title={
            <>
              {current ? <Spinner className="fold-icon step-icon" /> : failed > 0 ? <CircleAlert {...ICON_SM} className="fold-icon step-icon is-error" /> : <Check {...ICON_SM} className="fold-icon step-icon" />}
              <span className="step-count">
                {t('transcript.tools', { count })}
                {duration !== null && duration >= 1000 && ` · ${formatDuration(duration)}`}
                {failed > 0 && ` · ${t('transcript.failedCalls', { count: failed })}`}
              </span>
              <span className="step-tools">
                {tools.map((tool) => (
                  <span key={tool.name} className="badge step-tool">
                    {tool.count > 1 ? `${tool.name} ×${tool.count}` : tool.name}
                  </span>
                ))}
              </span>
              {current && <span className="sr-only">{t('transcript.stepCurrent')}</span>}
            </>
          }
        >
          <div className="step-parts">
            {row.parts.map((part, i) => (
              <PartView key={part.kind === 'call' ? part.id : `t${i}`} part={part} settled={!current} subagents={subagents} />
            ))}
          </div>
        </Collapsible>
        {edits && <EditChips parts={row.parts} edits={edits} />}
        {branches?.map((branch) => <BranchCard key={branch.key} branch={branch} onOpen={onOpenBranch} />)}
        <SentMessages row={row} />
      </div>
    </article>
    </StepMedia>
  );
});

/** What a chat delegated, and where to see each branch whole. */
export interface BranchLinks {
  children: ChatChildren;
  /** Whether a process still holds the chat; absent reads as held, which is what a page that has not been told assumes */
  alive?: boolean;
  open: (branch: Branch) => void;
}

const sameBranches = (a: readonly Branch[], b: readonly Branch[]) => a.length === b.length && a.every((branch, i) => JSON.stringify(branch) === JSON.stringify(b[i]));

/** The line at the end of a chat that is working: the agent's name, with the tool it is on after it in mono. */
export function WorkingLine({ detail }: { detail?: string }) {
  const { t } = useTranslation('chat');
  const agent = useAgentName();
  return (
    <div className="working-line" role="status">
      <Spinner />
      <span className="shimmer">{t('runView.working', { agent: upperFirst(agent) })}</span>
      {detail && <span className="mono muted small">{detail}</span>}
    </div>
  );
}

/** The block the agent is generating right now, fed by ephemeral `partial` stream events. */
export function StreamingEntry({ block, text, continued = false, onHeight }: { block: 'text' | 'thinking'; text: string; continued?: boolean; onHeight?: (height: number) => void }) {
  const { t } = useTranslation('chat');
  const agentName = useAgentName();
  const article = useRef<HTMLElement>(null);
  const report = useRef(onHeight);
  report.current = onHeight;
  // The stored copy of this block takes this height as its first size
  useLayoutEffect(() => {
    const el = article.current;
    if (!el) return;
    report.current?.(el.offsetHeight);
    const watch = new ResizeObserver(() => report.current?.(el.offsetHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <article ref={article} className={`msg msg-assistant msg-streaming ${continued ? 'is-continued' : ''}`} aria-live="off" data-find-ignore>
      {continued ? <span className="avatar-gap" aria-hidden /> : <Avatar role="assistant" />}
      <div className="msg-body">
        {!continued && (
          <header className="msg-head">
            <span className="msg-role">{agentName}</span>
          </header>
        )}
        {block === 'thinking' ? (
          <div className="streaming-thinking">
            <div className="streaming-thinking-label">
              <Brain {...ICON_SM} /> {t('transcript.thinkingNow')}
            </div>
            <div className="prose muted">{text.length > 1200 ? `…${text.slice(-1200)}` : text}</div>
          </div>
        ) : (
          <RichText text={text} className="streaming-text" streaming />
        )}
      </div>
    </article>
  );
}

/** Whether what comes after these rows is still Claude speaking, so it needs no author line. */
export function endsWithAssistant(entries: readonly TranscriptEntry[]): boolean {
  const last = entries.at(-1);
  return Boolean(last && !last.isSidechain && (last.role === 'assistant' || last.blocks.every((b) => b.type === 'tool_result')));
}

/**
 * How tall a row will be, before it has ever been drawn. A step is one folded line; a message is
 * its text at the width it will wrap to, plus what each block of another kind takes. Rough on
 * purpose and never exact — it only has to be closer than "every row is 140px", which is what the
 * list reserved before and had to take back, in front of the reader, the moment a row was measured.
 */
const sizeHint = (row: ListedRow): number | undefined => (row.kind === 'entry' ? streamedHeight.get(row.entry) : undefined);

function estimateRow(row: ListedRow, width: number): number {
  if (row.kind === 'step' || row.kind === 'relay' || row.kind === 'schedule') return 40;
  if (row.kind === 'compaction') return row.boundary ? 36 : 40;
  const perLine = Math.max(20, Math.floor((width - 44) / 7.2));
  let lines = 0;
  let extra = 0;
  for (const block of row.entry.blocks) {
    if (block.type === 'text' || block.type === 'thinking') lines += Math.ceil(block.text.length / perLine) + (block.text.match(/\n/g)?.length ?? 0) / 2;
    else if (block.type === 'tool_result') extra += 44;
    else if (block.type === 'tool_use') extra += 44;
    else extra += 190; // an image or a document, shown as a thumbnail or a chip
  }
  const head = row.continued ? 0 : 24;
  return Math.min(1400, head + extra + Math.ceil(lines) * 21 + 12);
}

const stepsSizeHint = (row: StepsRow): number | undefined => (row.kind === 'entry' ? streamedHeight.get(row.entry) : undefined);

/** The steps view's rows: a step is one line beside its piece, a fold one line, narration a short message. */
function estimateStepsRow(row: StepsRow, width: number): number {
  switch (row.kind) {
    case 'turn-step':
      return row.state === 'live' || row.state === 'waiting' ? 70 : 44;
    case 'turn-fold':
      return 44;
    case 'turn-lone':
      return 40;
    case 'turn-say':
      return estimateRow({ kind: 'entry', key: row.key, entry: row.entry, continued: true }, width);
    default:
      return estimateRow(row, width);
  }
}

/** A result whose call is on a page not read yet, in the steps view: a plain row with no piece. */
const LoneRowView = memo(function LoneRowView({ parts, subagents }: { parts: StepPart[]; subagents?: SubagentLink }) {
  return (
    <StepMedia parts={parts}>
      <article className="msg msg-step-lone">
        <span className="avatar-gap" aria-hidden />
        <div className="msg-body">
          <div className="step-parts">
            {parts.map((part, i) => (
              <PartView key={part.kind === 'call' ? part.id : `t${i}`} part={part} settled subagents={subagents} />
            ))}
          </div>
        </div>
      </article>
    </StepMedia>
  );
});

/** One step of the steps view, with the same tool rows, chips, cards and sent messages `StepView` has under it. */
export const StepEntry = memo(function StepEntry({
  step,
  joined,
  subagents,
  branches,
  onOpenBranch,
  edits,
  cwd,
}: {
  step: StepRow;
  joined: boolean;
  subagents?: SubagentLink;
  branches?: Branch[];
  onOpenBranch?: (branch: Branch) => void;
  edits?: TranscriptEdits;
  cwd: string | null;
}) {
  const live = step.state === 'live' || step.state === 'waiting';
  // What `SentMessages` reads of a transcript row, narrowed to this step's own calls and entries
  const sent = useMemo(() => ({ ...step.source, parts: step.parts, entries: step.entries }), [step.source, step.parts, step.entries]);
  const last = step.entries.at(-1) ?? step.entries[0];
  return (
    <StepMedia parts={step.parts}>
      <StepRowView
        step={step}
        joined={joined}
        fresh={last ? justStreamed(last) : false}
        cwd={cwd}
        body={
          <div className="step-parts">
            {step.parts.map((part, i) => (
              <PartView key={part.kind === 'call' ? part.id : `t${i}`} part={part} settled={!live} subagents={subagents} />
            ))}
          </div>
        }
        after={
          <>
            {edits && <EditChips parts={step.parts} edits={edits} />}
            {branches?.map((branch) => <BranchCard key={branch.key} branch={branch} onOpen={onOpenBranch} />)}
            <SentMessages row={sent} />
          </>
        }
      />
    </StepMedia>
  );
});

/** Says the title of each step the moment it starts, once: never every call (the strip's rule). */
function StepAnnouncer({ step }: { step: StepRow | undefined }) {
  const { t } = useTranslation('chat');
  const said = useRef<{ key: string; text: string } | null>(null);
  if (step && said.current?.key !== step.key) said.current = { key: step.key, text: stepWords(t, step).text };
  return (
    <span className="sr-only" role="status">
      {step ? said.current?.text : ''}
    </span>
  );
}

/**
 * The transcript as steps on a timeline (docs/plans/chat-3d-steps.md §1, §2): the rows `stepRows`
 * makes of the listed rows, with each finished turn folded into one line until the person opens it.
 */
function StepsList({
  listed,
  working,
  busy,
  waiting,
  earlier,
  focus,
  pinToBottom,
  endRef,
  onReachTop,
  subagents,
  branches,
  messages,
  edits,
  compactions,
}: {
  listed: ListedRow[];
  working: boolean;
  busy: boolean;
  waiting?: ReadonlySet<string>;
  earlier: boolean;
  focus?: { item: TranscriptEntry } | null;
  pinToBottom: boolean;
  endRef?: { current: ScrollToEnd | null };
  onReachTop?: () => void;
  subagents?: SubagentLink;
  branches?: BranchLinks;
  messages?: MessageActions;
  edits?: TranscriptEdits;
  compactions?: CompactionActions;
}) {
  const { cwd } = useRiskContext();
  const previous = useRef<StepsModel | undefined>(undefined);
  const model = useMemo(() => {
    const next = stepRows(listed, { working, waiting, cwd, earlier, previous: previous.current });
    previous.current = next;
    return next;
  }, [listed, working, waiting, cwd, earlier]);

  // Which turns the person opened or folded, for this page only (§1.4); a focus inside a folded turn opens it
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [seenFocus, setSeenFocus] = useState(focus);
  let open = chosen;
  if (focus !== seenFocus) {
    setSeenFocus(focus);
    if (focus) {
      open = openForFocus(model, chosen, focus.item);
      if (open !== chosen) setChosen(open);
    }
  }
  const { open: held, held: heldTurn } = openTurns(model, open, busy);
  const rows = useMemo(() => shownRows(model, visibleRows(model, held), heldTurn), [model, held, heldTurn]);
  const joined = useMemo(() => joinedRows(rows), [rows]);
  const target = focus ? focusRow(model, focus.item) : undefined;
  const focused = useMemo(() => (target ? { item: target } : null), [target, focus]);
  // Each turn's last step, for a fold whose outcome has nothing to count
  const lastSteps = useMemo(() => {
    const byTurn = new Map<string, StepRow>();
    for (const row of model.rows) if (row.kind === 'turn-step') byTurn.set(row.turn, row);
    return byTurn;
  }, [model]);
  const toggle = useCallback((turn: Turn, next: boolean) => setChosen((before) => new Map(before).set(turn.key, next)), []);

  // A step whose cards read the same keeps the very array it had, as in the list view
  const children = branches?.children;
  const alive = branches?.alive ?? true;
  const kept = useRef(new Map<string, Branch[]>());
  const cards = useMemo(() => {
    const byStep = new Map<string, Branch[]>();
    if (!children || children.subagents.length + children.backgroundTasks.length + children.workflows.length === 0) return byStep;
    for (const row of model.rows) {
      if (row.kind !== 'turn-step' || row.isSidechain) continue;
      const calls = row.parts.flatMap((part) => (part.kind === 'call' ? [part] : []));
      const found = branchesOfStep({ alive, state: alive ? 'working' : 'idle', children }, calls, row);
      if (found.length === 0) continue;
      const before = kept.current.get(row.key);
      byStep.set(row.key, before && sameBranches(before, found) ? before : found);
    }
    kept.current = byStep;
    return byStep;
  }, [model, children, alive]);

  return (
    <>
      <VirtualList className="transcript is-steps" items={rows} itemKey={(row) => row.key} pinToBottom={pinToBottom} endRef={endRef} onReachTop={onReachTop} focus={focused} estimate={estimateStepsRow} sizeHint={stepsSizeHint}>
        {(row) =>
          row.kind === 'turn-step' ? (
            <StepEntry step={row} joined={joined.has(row.key)} subagents={subagents} branches={cards.get(row.key)} onOpenBranch={branches?.open} edits={edits} cwd={cwd} />
          ) : row.kind === 'turn-fold' ? (
            <TurnFold turn={row.turn} last={lastSteps.get(row.turn.key)} folded={isFolded(row.turn, held)} controls={firstHidden(row.turn)} onToggle={toggle} />
          ) : row.kind === 'turn-say' ? (
            <NarrationRow joined={joined.has(row.key)}>
              <EntryView entry={row.entry} continued streamedCopy={justStreamed(row.entry)} actions={messages} />
            </NarrationRow>
          ) : row.kind === 'turn-lone' ? (
            <LoneRowView parts={row.parts} subagents={subagents} />
          ) : row.kind === 'relay' ? (
            <RelayRow agentId={row.agentId} words={row.text} at={row.at} />
          ) : row.kind === 'schedule' ? (
            <ScheduleRow event={row.event} />
          ) : row.kind === 'compaction' ? (
            <CompactionDivider
              boundary={row.boundary}
              summary={row.summary}
              summaryBody={row.summary ? <SummaryText entry={row.summary} /> : null}
              actions={compactions}
              focused={Boolean(focus && row.summary && focus.item === row.summary)}
            />
          ) : (
            <EntryView entry={row.entry} continued={row.continued} fresh={row.entry.role === 'user' && justStreamed(row.entry)} streamedCopy={row.entry.role === 'assistant' && justStreamed(row.entry)} actions={messages} />
          )
        }
      </VirtualList>
      <StepAnnouncer step={liveStep(model)} />
    </>
  );
}

export function Transcript({
  rows,
  entries,
  pinToBottom = false,
  endRef,
  onReachTop,
  focus,
  working = false,
  subagents,
  branches,
  messages,
  edits,
  compactions,
  agents,
  relays,
  scheduleEvents,
  mediaUrl,
  readOnly = false,
  view,
  waiting,
  busy,
  earlier = false,
}: {
  entries: TranscriptEntry[];
  /** The rows of `entries`, when the caller has already worked them out */
  rows?: TranscriptRow[];
  pinToBottom?: boolean;
  /** Handed to the list: how the pin's owner takes the view to the end (`useStickToBottom`) */
  endRef?: { current: ScrollToEnd | null };
  onReachTop?: () => void;
  focus?: { item: TranscriptEntry } | null;
  /** The chat is working: its last step is the one being worked on */
  working?: boolean;
  subagents?: SubagentLink;
  /** What the chat delegated: each subagent, background command and workflow is a card under the step that started it */
  branches?: BranchLinks;
  /** What a message's menu offers; stable across renders, or every message is drawn again */
  messages?: MessageActions;
  /** The chat's edits: each step that edited files shows a chip per file, into the review */
  edits?: TranscriptEdits;
  /** What a compaction's fold offers: saving its summary as a note, a callback of the app's */
  compactions?: CompactionActions;
  /**
   * Someone else's chat, copied from their machine: nothing in it leads into this install (no
   * message menu, no edit chips, no branch of this install to open, no note from a compaction),
   * whatever the caller passed. `subagents` is kept: there it opens a subagent copied with the chat
   */
  readOnly?: boolean;
  /**
   * Who the agents in it are, for the cards of the messages they send each other. Left out, the
   * chat's own subagents (`branches`) name them and `subagents` opens them; a subagent's transcript
   * passes itself as `self`
   */
  agents?: AgentDirectory;
  /** What the person wrote straight to a subagent, which the lead's own lines never say: a row each, at the time it was taken */
  relays?: SentToAgent[];
  /** The turns the agent scheduled that fired or were dropped, which no line of the transcript says: a row each, at its time */
  scheduleEvents?: ChatScheduleEvent[];
  /** Where the images and PDFs its tools gave back are served from; stable across renders. Left out, they are named and not shown */
  mediaUrl?: ToolMediaUrl;
  /** Steps on a timeline or the classic list of calls; left out, the person's setting (`lib/chat-view.ts`) */
  view?: ChatView;
  /** The calls a permission prompt holds (`toolUseId`s): the live step shows the `wait` state */
  waiting?: ReadonlySet<string>;
  /**
   * The chat is on a turn, writing its answer included (`working` is false while it writes): its
   * last turn stays open until the turn ends, so it does not fold and open again between two steps.
   * Left out, `working`
   */
  busy?: boolean;
  /** The page starts after the transcript does: a turn begun before it has no fold and no summary */
  earlier?: boolean;
}) {
  if (readOnly) {
    messages = undefined;
    edits = undefined;
    compactions = undefined;
    branches = undefined;
  }
  const chosenView = useChatView();
  const steps = (view ?? chosenView) === 'steps';
  const own = useMemo(() => rows ?? transcriptRows(entries), [rows, entries]);
  const listed = useMemo(() => withRelays(own, relays, scheduleEvents), [own, relays, scheduleEvents]);
  const target = focus ? rowOf(own, focus.item) : undefined;
  const focused = useMemo(() => (target ? { item: target } : null), [target, focus]);
  const last = own.at(-1);
  // Worked out once per change of rows or branches; a step whose cards read the same keeps the very
  // array it had, so an activity line that moved in one card does not draw every step again
  const held = useRef(new Map<string, Branch[]>());
  const children = branches?.children;
  const alive = branches?.alive ?? true;
  const cards = useMemo(() => {
    const byRow = new Map<string, Branch[]>();
    if (steps || !children || children.subagents.length + children.backgroundTasks.length + children.workflows.length === 0) return byRow;
    for (const row of own) {
      if (row.kind !== 'step' || row.isSidechain) continue;
      const calls = row.parts.flatMap((part) => (part.kind === 'call' ? [part] : []));
      const found = branchesOfStep({ alive, state: alive ? 'working' : 'idle', children }, calls, row);
      if (found.length === 0) continue;
      const before = held.current.get(row.key);
      byRow.set(row.key, before && sameBranches(before, found) ? before : found);
    }
    held.current = byRow;
    return byRow;
  }, [own, children, alive, steps]);
  const subagentList = branches?.children.subagents;
  const openSubagent = subagents?.open;
  const directory = useMemo<AgentDirectory | null>(() => {
    if (agents) return agents;
    if (!subagentList && !openSubagent) return null;
    const byId = new Map((subagentList ?? []).map((agent) => [agent.id, agent.description.trim() || agent.kind]));
    return { name: (agentId) => byId.get(agentId) ?? null, open: openSubagent };
  }, [agents, subagentList, openSubagent]);
  return (
    <AgentDirectoryScope value={directory}>
    <ToolMediaSource value={mediaUrl ?? null}>
    {steps ? (
      <StepsList
        listed={listed}
        working={working}
        busy={busy ?? working}
        waiting={waiting}
        earlier={earlier}
        focus={focus}
        pinToBottom={pinToBottom}
        endRef={endRef}
        onReachTop={onReachTop}
        subagents={subagents}
        branches={branches}
        messages={messages}
        edits={edits}
        compactions={compactions}
      />
    ) : (
    <VirtualList className="transcript" items={listed} itemKey={(row) => row.key} pinToBottom={pinToBottom} endRef={endRef} onReachTop={onReachTop} focus={focused} estimate={estimateRow} sizeHint={sizeHint}>
      {(row) =>
        row.kind === 'relay' ? (
          <RelayRow agentId={row.agentId} words={row.text} at={row.at} />
        ) : row.kind === 'schedule' ? (
          <ScheduleRow event={row.event} />
        ) : row.kind === 'compaction' ? (
          <CompactionDivider
            boundary={row.boundary}
            summary={row.summary}
            summaryBody={row.summary ? <SummaryText entry={row.summary} /> : null}
            actions={compactions}
            focused={Boolean(focus && row.summary && focus.item === row.summary)}
          />
        ) : row.kind === 'entry' ? (
          // Only what a person sent: an answer of Claude's was already on screen as it was written
          <EntryView entry={row.entry} continued={row.continued} fresh={row.entry.role === 'user' && justStreamed(row.entry)} streamedCopy={row.entry.role === 'assistant' && justStreamed(row.entry)} actions={messages} />
        ) : (
          <StepView
            row={row}
            current={working && row === last}
            subagents={subagents}
            fresh={justStreamed(row.entries[row.entries.length - 1] ?? row.entries[0]!)}
            branches={cards.get(row.key)}
            onOpenBranch={branches?.open}
            edits={edits}
          />
        )
      }
    </VirtualList>
    )}
    </ToolMediaSource>
    </AgentDirectoryScope>
  );
}
