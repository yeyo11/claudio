import { ArrowRight, Bot, CalendarClock, CircleCheck, CircleX, Info } from 'lucide-react';
import { createContext, memo, Suspense, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { LazyMarkdown as Markdown } from '@claudio/ui/components/LazyMarkdown';
import type { TFunction } from 'i18next';
import type { RemoteAgentEnd, SystemMessage } from '@claudio/shared';
import { useTranslation } from 'react-i18next';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { ClaudioGlyph, ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark, MemberWord, PersonMark, type DeviceKind } from '@claudio/ui/components/marks';
import { Tag } from '@claudio/ui/components/ui';
import { formatClock, formatDateTime } from '@claudio/ui/lib/format';
import { upperFirst } from '../lib/agent';
import { isLeadAddress, type HarnessNote } from '../lib/agent-messages';
import { deliveryWords, type MeshReceivedView, type MeshSentView } from '../lib/mesh-messages';

/*
 * The messages agents send each other and the ones Claudio writes itself (docs/plans/agent-messages.md,
 * D5 and Design): an agent message card, `sender → receiver`, and a system row with Claudio's mark.
 * Neither is a bubble, because neither was typed by the person following the chat.
 */

/**
 * Who the agents in a transcript are: the subagent whose transcript it is (none on the lead's), the
 * name of any other one by its id, and how to open it. A name the page cannot resolve falls back to
 * what the line itself says.
 */
export interface AgentDirectory {
  self?: { id: string; name: string };
  name: (agentId: string) => string | null;
  open?: (agentId: string) => void;
}

const DirectoryContext = createContext<AgentDirectory | null>(null);
export const AgentDirectoryScope = DirectoryContext.Provider;
export const useAgentDirectory = (): AgentDirectory | null => useContext(DirectoryContext);

/**
 * What the page knows of the messages that crossed a device or a person (docs/mesh-agent-card.md):
 * Claudio's records of the chat's inbox and outbox, keyed by the message's id, the person using it
 * here (so another of their devices is told apart from another person), and each device's kind for
 * its mark. The chat package reads none of it from a transcript's text.
 */
export interface MeshDirectory {
  me: string | null;
  received: (id: string) => MeshReceivedView | null;
  sent: (id: string) => MeshSentView | null;
  /** A member of the chat's shared project by person id, for a message whose outbox row is not there yet */
  member?: (person: string) => string | null;
  deviceKind: (device: string) => DeviceKind;
}

const MeshContext = createContext<MeshDirectory | null>(null);
export const MeshScope = MeshContext.Provider;
export const useMeshDirectory = (): MeshDirectory | null => useContext(MeshContext);

/** Whether an end is another person's agent: their card takes the dashed rail (decision 10.2 A) */
export const isTeammate = (end: AgentEnd, me: string | null): boolean => end.kind === 'remote' && end.person.id !== me;

/**
 * One end of a message: the lead, the person, a subagent by id, a name the line gave, or an agent of
 * another device or person as Claudio recorded it (`remote`, docs/mesh-coordination.md).
 */
export type AgentEnd = { kind: 'lead' } | { kind: 'you' } | { kind: 'self' } | { kind: 'agent'; id: string; fallback?: string | null } | { kind: 'named'; name: string } | RemoteAgentEnd;

/** The end a `to` or `from` address names, as seen from the transcript it is drawn in. */
export function endOf(address: string, directory: AgentDirectory | null, fallback?: string | null): AgentEnd {
  if (isLeadAddress(address)) return { kind: 'lead' };
  if (directory?.self && directory.self.id === address) return { kind: 'self' };
  return { kind: 'agent', id: address, fallback };
}

type T = TFunction<'chat'>;

/** The words an end is called by: the lead is "Lead", a subagent its description, else what the line said. */
export function endName(end: AgentEnd, directory: AgentDirectory | null, t: T): string {
  switch (end.kind) {
    case 'lead':
      return t('agentMessage.lead');
    case 'you':
      return t('agentMessage.you');
    case 'self':
      return directory?.self?.name ?? upperFirst(t('transcript.subagent'));
    case 'agent':
      return directory?.name(end.id) ?? end.fallback ?? end.id;
    case 'named':
      return end.name;
    // Its marks (person, device) are `RemoteEndName`'s to draw; in words it is the agent, or the person
    case 'remote':
      return end.agent ?? end.person.name;
  }
}

/**
 * An agent of another device or person, as Claudio recorded it. Another of my devices: its mark, the
 * device named in a tooltip and to a screen reader, then the agent (decision 10.1 C). Another person:
 * their round mark, the agent, "of Ana" and the quiet member word (10.2 A, X2 B); with no agent name,
 * the person's name alone. `recipient`: the end a message went to, which carries no member word.
 */
function RemoteEndName({ end, recipient }: { end: RemoteAgentEnd; recipient: boolean }) {
  const { t } = useTranslation('chat');
  const mesh = useMeshDirectory();
  const mine = mesh?.me !== null && mesh?.me !== undefined && end.person.id === mesh.me;
  if (mine && end.device.id) {
    const name = end.agent ?? end.device.name;
    const where = t('agentMessage.mesh.onDevice', { device: end.device.name });
    return (
      <>
        <Tooltip content={end.device.name}>
          <span className="agent-msg-mark" role="img" aria-label={where} tabIndex={0}>
            <DeviceMark device={end.device.id} name={end.device.name} kind={mesh?.deviceKind(end.device.id) ?? 'unknown'} size={18} />
          </span>
        </Tooltip>
        <span className="agent-msg-name" title={`${name} · ${end.device.name}`}>
          {name}
        </span>
      </>
    );
  }
  return (
    <>
      <PersonMark person={end.person.id} name={end.person.name} size={18} me={mine} className="agent-msg-mark" />
      <span className="agent-msg-name" title={end.agent ? t('agentMessage.mesh.agentOf', { agent: end.agent, person: end.person.name }) : end.person.name}>
        {end.agent ?? end.person.name}
      </span>
      {end.agent && <span className="agent-msg-of">{t('agentMessage.mesh.of', { person: end.person.name })}</span>}
      {!recipient && !mine && <MemberWord />}
    </>
  );
}

/** Where a message this chat sent stands, at the end of its head (10.3 A): never a colour alone */
function DeliveryWord({ view }: { view: MeshSentView }) {
  const { t } = useTranslation('chat');
  const words = deliveryWords(view);
  const Icon = words.tone === 'ok' ? CircleCheck : CalendarClock;
  const text = words.key === 'queuedOff' ? t('agentMessage.mesh.queuedOff', { device: words.device }) : t(`agentMessage.mesh.${words.key}`);
  return (
    <span className={`agent-msg-delivery ${words.tone === 'ok' ? 'tone-ok' : ''}`.trimEnd()} data-testid="agent-msg-delivery" data-state={view.state} title={text}>
      <Icon {...ICON_SM} aria-hidden />
      <span className="agent-msg-delivery-text">{text}</span>
    </span>
  );
}

/** A name in a head: a subagent another view is about opens it; the one this view is about, the lead and the person stay text. */
export function EndName({ end, recipient = false }: { end: AgentEnd; recipient?: boolean }) {
  const { t } = useTranslation('chat');
  const directory = useAgentDirectory();
  if (end.kind === 'remote') return <RemoteEndName end={end} recipient={recipient} />;
  const name = endName(end, directory, t);
  const open = end.kind === 'agent' && directory?.open && directory.name(end.id) !== null ? directory.open : null;
  if (open && end.kind === 'agent') {
    return (
      <Tooltip content={t('agentMessage.open', { agent: name })}>
        <button type="button" className="link-btn agent-msg-name" aria-label={t('agentMessage.open', { agent: name })} onClick={() => open(end.id)}>
          {name}
        </button>
      </Tooltip>
    );
  }
  return (
    <span className={`agent-msg-name ${end.kind === 'lead' || end.kind === 'you' ? 'is-short' : ''}`.trimEnd()} title={name}>
      {name}
    </span>
  );
}

function Time({ at }: { at: string | null }) {
  if (!at) return null;
  return (
    <time className="agent-msg-time" dateTime={at} title={formatDateTime(at)}>
      {formatClock(at)}
    </time>
  );
}

/**
 * The body, folded to three lines when it is longer. Measured, not guessed: Markdown lays out at the
 * card's width, and only the browser knows where its third line ends.
 */
function ClampedBody({ text }: { text: string }) {
  const { t } = useTranslation('chat');
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    for (const child of Array.from(el.children)) watch.observe(child);
    return () => watch.disconnect();
  }, [open, text]);
  return (
    <>
      <div ref={body} className={`agent-msg-body rich md ${open ? '' : 'is-clamped'}`.trimEnd()}>
        <Suspense fallback={<div className="prose">{text}</div>}>
          <Markdown text={text} />
        </Suspense>
      </div>
      {(long || open) && (
        <button type="button" className="link-btn agent-msg-more" aria-expanded={open} onClick={() => setOpen((on) => !on)}>
          {open ? t('agentMessage.less') : t('agentMessage.more')}
        </button>
      )}
    </>
  );
}

/**
 * What Claude Code's own markers at the head of a text meant (`readHarnessNotes`), one quiet line each:
 * under an agent message's head, and above a tool's result that carried them.
 */
export function HarnessNoteLines({ notes }: { notes: readonly HarnessNote[] }) {
  const { t } = useTranslation('chat');
  return (
    <>
      {notes.map((note) => (
        <p key={note} className="agent-msg-note">
          <Info {...ICON_SM} aria-hidden />
          {t(`agentMessage.note.${note}`)}
        </p>
      ))}
    </>
  );
}

/**
 * A message one agent sent another. The same card for what the lead sends (`SendMessage`, under its
 * step) and what an agent receives, so a reader follows one conversation whichever side they read.
 */
export const AgentMessageCard = memo(function AgentMessageCard({
  from,
  to,
  body,
  at,
  handback = false,
  notSent,
  notes = [],
  delivery,
}: {
  from: AgentEnd;
  to: AgentEnd;
  body: string;
  at: string | null;
  /** The sender's final report, handed back */
  handback?: boolean;
  /** It did not go out: the CLI's reason */
  notSent?: { reason: string };
  /** What Claude Code's own markers at the head of the words said, in the page's words (`readHarnessNotes`) */
  notes?: readonly HarnessNote[];
  /** A message this chat sent over the mesh: where it stands, from the chat's outbox */
  delivery?: MeshSentView | null;
}) {
  const { t } = useTranslation('chat');
  const mesh = useMeshDirectory();
  const teammate = isTeammate(from, mesh?.me ?? null);
  // A mark of its own leads the head of a message that crossed a device or a person; the robot only where none does
  const glyph = from.kind !== 'remote';
  const classes = ['agent-msg', notSent ? 'is-not-sent' : '', teammate ? 'is-teammate' : '', from.kind === 'remote' || to.kind === 'remote' ? 'is-mesh' : ''].filter(Boolean).join(' ');
  return (
    <div className={classes} data-testid={from.kind === 'remote' || to.kind === 'remote' ? 'agent-msg-mesh' : undefined}>
      <div className="agent-msg-head">
        {glyph && <Bot {...ICON_SM} className="agent-msg-glyph" aria-hidden />}
        <EndName end={from} />
        <ArrowRight size={12} strokeWidth={2} className="agent-msg-arrow" aria-label={t('agentMessage.to')} />
        <EndName end={to} recipient />
        {delivery && (
          <>
            <span className="agent-msg-sep" aria-hidden>
              ·
            </span>
            <DeliveryWord view={delivery} />
          </>
        )}
        {handback && <Tag tone="info">{t('agentMessage.report')}</Tag>}
        {notSent && (
          <span className="agent-msg-not-sent">
            <CircleX {...ICON_SM} aria-hidden />
            {t('agentMessage.notSent')}
          </span>
        )}
        <Time at={at} />
      </div>
      <HarnessNoteLines notes={notes} />
      {body && <ClampedBody text={body} />}
      {notSent?.reason && <p className="agent-msg-reason">{notSent.reason}</p>}
    </div>
  );
});

/**
 * Something Claudio or its Supervisor wrote into the chat, or a record of what the person sent a
 * subagent: one line with Claudio's mark, outside the bubbles. `received` is the exact text the agent
 * read, prefix and all, behind a fold; without it the line is all there is.
 */
export function SystemRow({ label, words, at, received, labelText }: { label: ReactNode; words: string; at: string | null; received?: string | null; labelText?: string }) {
  const { t } = useTranslation('chat');
  const line = (
    <>
      <ClaudioGlyph {...ICON_SM} className="sys-msg-glyph" aria-hidden />
      <span className="sys-msg-label" title={labelText}>
        {label}
      </span>
      <span className="sys-msg-words" title={words}>
        {words}
      </span>
      <Time at={at} />
    </>
  );
  if (!received) return <div className="sys-msg">{line}</div>;
  return (
    <Collapsible className="fold sys-msg sys-msg-fold" title={line}>
      <div className="sys-msg-received">
        <span className="sys-msg-received-label">{t('system.received')}</span>
        <div className="sys-msg-text">{received}</div>
      </div>
    </Collapsible>
  );
}

/**
 * A message for one subagent the lead was asked to pass on, because the bridge could not carry it
 * straight: "You → E2 · through the lead", or the Supervisor's. The lead did read it, so the fold holds
 * the exact text. The name is plain text here: a fold's line is a button, and one cannot hold another.
 */
export function LeadRelayRow({ message, text, at }: { message: SystemMessage; text: string; at: string | null }) {
  const { t } = useTranslation('chat');
  const directory = useAgentDirectory();
  const fallback = message.agent?.name || null;
  const end: AgentEnd = message.agent?.agentId ? { kind: 'agent', id: message.agent.agentId, fallback } : { kind: 'named', name: fallback ?? upperFirst(t('transcript.subagent')) };
  const agent = endName(end, directory, t);
  const bySupervisor = message.kind === 'relay-supervisor';
  const first = message.words.split('\n').find((line) => line.trim())?.trim() ?? '';
  return (
    <SystemRow
      labelText={t(bySupervisor ? 'system.supervisorViaLead' : 'system.relayViaLead', { agent })}
      label={
        <span className="sys-msg-relay">
          {bySupervisor ? t('system.supervisor') : t('agentMessage.you')}
          <ArrowRight size={12} strokeWidth={2} className="agent-msg-arrow" aria-label={t('agentMessage.to')} />
          <span className="agent-msg-name" title={agent}>
            {agent}
          </span>
          <span className="sys-msg-via">{t('system.viaLead')}</span>
        </span>
      }
      words={first}
      at={at}
      received={text.trim()}
    />
  );
}

/**
 * The lead's record of a message the person wrote straight to a subagent: "You → E2: <first line>".
 * The lead never saw it, so it is the system's line in the lead's transcript, not a bubble; the
 * subagent's name opens its view. It never folds: the name is a button, and a fold's line is one too.
 */
export function RelayRow({ agentId, words, at }: { agentId: string; words: string; at: string | null }) {
  const { t } = useTranslation('chat');
  const directory = useAgentDirectory();
  const end: AgentEnd = { kind: 'agent', id: agentId };
  const agent = endName(end, directory, t);
  const first = words.split('\n').find((line) => line.trim())?.trim() ?? '';
  return (
    <SystemRow
      labelText={t('system.relay', { agent })}
      label={
        <span className="sys-msg-relay">
          {t('agentMessage.you')}
          <ArrowRight size={12} strokeWidth={2} className="agent-msg-arrow" aria-label={t('agentMessage.to')} />
          <EndName end={end} />
        </span>
      }
      words={first}
      at={at}
    />
  );
}
