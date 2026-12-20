import type { ChatProject, MeshClaimView, MeshInboxMessage } from '@claudio/shared';
import { ChevronRight, Lock, MessageSquare } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MeshScope, type MeshDirectory } from '@claudio/chat-ui/components/AgentMessages';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { Sheet } from '@claudio/ui/components/controls/Sheet';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark, MemberWord, PersonMark, type DeviceKind } from '@claudio/ui/components/marks';
import { formatClock, formatDateTime, formatList, formatNumber } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { isEnrolled, useMeshStatus, useMyDevices } from '../../lib/api/me';
import { useChatClaims, useChatInbox, useChatOutbox, useSharedProject } from '../../lib/api/sharing';

/*
 * A chat of a shared project, as the mesh sees it (docs/mesh-agent-card.md, screen 10): Claudio's
 * records of the messages other agents sent it and it sent them, who holds the item it works on, and
 * what waits in its inbox. Nothing here reads a transcript's text. With the mesh off, or a project
 * that is not shared, every part is absent and nothing is asked for.
 */

export interface ChatMesh {
  /** The chat's project is shared and the mesh runs here: the parts below are asked for */
  on: boolean;
  me: string | null;
  directory: MeshDirectory;
  /** The live claims of the project held by someone else than this chat */
  claims: MeshClaimView[];
  /** The messages waiting for the person's wake policy */
  waiting: MeshInboxMessage[];
}

const KINDS: ReadonlySet<string> = new Set(['desktop', 'laptop', 'server', 'phone']);

export function useChatMesh(chat: { id: string; project: ChatProject | null }): ChatMesh {
  const status = useMeshStatus();
  const enrolled = isEnrolled(status.data);
  const shared = useSharedProject(chat.project?.id ?? null, enrolled);
  const on = enrolled && Boolean(shared);
  const inbox = useChatInbox(chat.id, on).data;
  const outbox = useChatOutbox(chat.id, on).data;
  const claims = useChatClaims(chat.id, on).data;
  const devices = useMyDevices(on).data;
  const me = status.data?.identity?.person ?? null;
  const directory = useMemo<MeshDirectory>(() => {
    const received = new Map((inbox ?? []).map((m) => [m.id, { from: m.from, text: m.text }]));
    const sent = new Map((outbox ?? []).map((m) => [m.id, { to: m.to, state: m.state, offline: m.offline }]));
    const kinds = new Map((devices ?? []).map((d) => [d.device, d.kind && KINDS.has(d.kind) ? (d.kind as DeviceKind) : 'unknown']));
    const members = new Map((shared?.members ?? []).map((m) => [m.person, m.name]));
    return {
      me,
      member: (person) => members.get(person) || null,
      received: (id) => received.get(id) ?? null,
      sent: (id) => sent.get(id) ?? null,
      deviceKind: (device) => kinds.get(device) ?? 'unknown',
    };
  }, [inbox, outbox, devices, me, shared]);
  return {
    on,
    me,
    directory,
    claims: (claims?.claims ?? []).filter((c) => !c.mine),
    waiting: (inbox ?? []).filter((m) => m.state === 'queued'),
  };
}

/** The chat's transcript reads the senders and recipients of mesh messages from here */
export function ChatMeshScope({ mesh, children }: { mesh: ChatMesh; children: ReactNode }) {
  return <MeshScope value={mesh.on ? mesh.directory : null}>{children}</MeshScope>;
}

/** The claims someone else holds on one of the chat's items, by the item's local id: all of them, as the board names them */
export function claimsOnItem(mesh: ChatMesh, itemId: string): MeshClaimView[] {
  return mesh.claims.filter((c) => c.target.kind === 'item' && c.target.itemId === itemId);
}

/** One claim per person: several chats of one person hold one reserve, as on the board */
const byPerson = (claims: readonly MeshClaimView[]): MeshClaimView[] => [...new Map(claims.map((c) => [c.holder.person, c])).values()];

/**
 * "Ana tiene la reserva de AGN-12", "Ana y Luis tienen la reserva", with each holder's round mark; another
 * chat of the person's own says so in words. The sentence comes with its parts marked (`<who>` first,
 * `<key>`) so a narrow line cuts the names and never the item's key.
 */
function Holders({ claims, me, keyText }: { claims: readonly MeshClaimView[]; me: string | null; keyText?: string }) {
  const { t } = useTranslation('chats');
  const people = byPerson(claims);
  const first = people[0];
  if (!first) return null;
  const nameOf = (c: MeshClaimView) => (c.holder.person === me ? t('mesh.claim.yourChat') : (c.holder.personName ?? t('mesh.claim.someone')));
  const own = people.length === 1 && first.holder.person === me;
  const values = { person: nameOf(first), people: formatList(people.map(nameOf)), key: keyText };
  const key = own ? (keyText ? 'mesh.claim.yoursOf' : 'mesh.claim.yours') : people.length > 1 ? (keyText ? 'mesh.claim.holdManyOf' : 'mesh.claim.holdMany') : keyText ? 'mesh.claim.holdsOf' : 'mesh.claim.holds';
  const plain = t(key, values).replace(/<\/?(who|key)>/g, '');
  return (
    <>
      <span className="chat-claim-marks">
        {people.map((c) => (c.holder.person === me ? <Lock key={c.holder.person} {...ICON_SM} aria-hidden /> : <PersonMark key={c.holder.person} person={c.holder.person} name={nameOf(c)} size={16} />))}
      </span>
      <span className="chat-claim-words" title={`${plain} · ${formatDateTime(first.since)}`}>
        <Trans t={t} i18nKey={key} values={values} components={{ who: <span className="chat-claim-who" />, key: <span className="chat-claim-key" /> }} />
      </span>
    </>
  );
}

/** The end of the "Works on" line: who else holds the item (decision 10.5, first place) */
export function PartOfClaim({ mesh, itemId }: { mesh: ChatMesh; itemId: string }) {
  const claims = mesh.on ? claimsOnItem(mesh, itemId) : [];
  if (claims.length === 0) return null;
  return (
    <span className="chat-part-of-claim" data-testid="chat-part-of-claim">
      <span className="chat-part-of-sep" aria-hidden>
        ·
      </span>
      <Holders claims={claims} me={mesh.me} />
    </span>
  );
}

/** What the chat works on: an item, and the branch its work is on */
export interface ChatTarget {
  id: string;
  branch: string | null;
}

/**
 * The claims the composer names: those on an item the chat works on, else those on such an item's
 * branch; every holder of that one target, as the board names them. The project's other claims are
 * the board's to show; here they would read as this chat's conflict.
 */
export function claimsOnChat(claims: readonly MeshClaimView[], items: readonly ChatTarget[]): MeshClaimView[] {
  const ids = new Set(items.map((i) => i.id));
  const branches = new Set(items.flatMap((i) => (i.branch ? [i.branch] : [])));
  const onItem = claims.find((c) => c.target.kind === 'item' && c.target.itemId !== null && ids.has(c.target.itemId));
  if (onItem?.target.kind === 'item') {
    const itemId = onItem.target.itemId;
    return claims.filter((c) => c.target.kind === 'item' && c.target.itemId === itemId);
  }
  const onBranch = claims.find((c) => c.target.kind === 'branch' && branches.has(c.target.name));
  if (onBranch?.target.kind === 'branch') {
    const name = onBranch.target.name;
    return claims.filter((c) => c.target.kind === 'branch' && c.target.name === name);
  }
  return [];
}

/** A chip in the composer's status line (10.5, second place): visible while writing */
export function ClaimChip({ mesh, items }: { mesh: ChatMesh; items: readonly ChatTarget[] }) {
  const claims = mesh.on ? claimsOnChat(mesh.claims, items) : [];
  const target = claims[0]?.target;
  if (!target) return null;
  const key = target.kind === 'item' ? (target.key ?? undefined) : target.name;
  return (
    <span className="composer-claim" data-testid="composer-claim">
      <Holders claims={claims} me={mesh.me} keyText={key} />
    </span>
  );
}

/** Who a waiting message is from: another of my devices by its mark, another person by theirs (X1 C, X2 B) */
function Sender({ message, mine, kind }: { message: MeshInboxMessage; mine: boolean; kind: DeviceKind }) {
  const { t } = useTranslation('chats');
  const from = message.from;
  const name = from.agent ? (mine ? from.agent : t('mesh.waiting.agentOf', { agent: from.agent, person: from.person.name })) : mine ? from.device.name : from.person.name;
  return (
    <span className="chat-waiting-from">
      {mine ? <DeviceMark device={from.device.id} name={from.device.name} kind={kind} size={18} /> : <PersonMark person={from.person.id} name={from.person.name} size={18} />}
      <span className="chat-waiting-name" title={mine ? `${name} · ${from.device.name}` : name}>
        {name}
      </span>
      {!mine && <MemberWord />}
    </span>
  );
}

/**
 * A waiting message's words. The person decides on them, so all of them can be read: two lines and
 * "Ver todo" in the fold over the composer, every line in the phone's sheet, which scrolls. Measured,
 * not guessed: only the browser knows where the second line ends.
 */
function WaitingText({ text, clamp }: { text: string; clamp: boolean }) {
  const { t } = useTranslation('chats');
  const box = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !clamp || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [clamp, open, text]);
  const clamped = clamp && !open;
  return (
    <>
      <p ref={box} className={`chat-waiting-text ${clamped ? 'is-clamped' : ''}`.trimEnd()} title={clamped ? text : undefined}>
        {text}
      </p>
      {clamp && (long || open) && (
        <button type="button" className="link-btn chat-waiting-more" aria-expanded={open} onClick={() => setOpen((on) => !on)}>
          {open ? t('mesh.waiting.less') : t('mesh.waiting.more')}
        </button>
      )}
    </>
  );
}

/** Who the waiting messages are from, on the folded line: a person by name, one of my own devices by its name */
export function waitingNames(messages: readonly MeshInboxMessage[], me: string | null): string {
  return [...new Set(messages.map((m) => (m.from.person.id === me ? m.from.device.name : m.from.person.name)))].join(', ');
}

export function WaitingList({ messages, mesh, clamp }: { messages: MeshInboxMessage[]; mesh: ChatMesh; clamp: boolean }) {
  const { t } = useTranslation('chats');
  return (
    <div className="chat-waiting-list" role="group" aria-label={t('mesh.waiting.title')}>
      {messages.map((m) => (
        <div key={m.id} className="chat-waiting-row" data-testid="chat-waiting-row">
          <div className="chat-waiting-head">
            <Sender message={m} mine={m.from.person.id === mesh.me} kind={mesh.directory.deviceKind(m.from.device.id)} />
            <time className="chat-waiting-time" dateTime={m.receivedAt} title={formatDateTime(m.receivedAt)}>
              {formatClock(m.receivedAt)}
            </time>
          </div>
          <WaitingText text={m.text} clamp={clamp} />
        </div>
      ))}
      <p className="chat-waiting-rule">
        {t('mesh.waiting.rule')}{' '}
        <Link to="/me#wake" className="chat-waiting-link">
          {t('mesh.waiting.change')}
        </Link>
      </p>
    </div>
  );
}

/**
 * The messages other agents sent this chat that wait for the person's wake policy, over the composer
 * (decision 10.7 A): one folded line, as the scheduled turns' (how many and from whom), the list under
 * it, or a sheet on a phone. Nothing moves: they wait, nothing works on them.
 */
export function WaitingMessages({ mesh }: { mesh: ChatMesh }) {
  const { t } = useTranslation('chats');
  const phone = useMediaQuery(NARROW);
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const messages = mesh.waiting;
  if (!mesh.on || messages.length === 0) return null;
  const names = waitingNames(messages, mesh.me);
  const bar = (shown: boolean) => (
    <>
      <MessageSquare {...ICON_SM} className="chat-waiting-icon" aria-hidden />
      <span className="chat-branches-count">{t('mesh.waiting.count', { count: messages.length, n: formatNumber(messages.length) })}</span>
      <span className="chat-branches-now">{names}</span>
      <span className="chat-waiting-see" aria-hidden>
        {shown ? t('mesh.waiting.hideWord') : t('mesh.waiting.see')}
      </span>
    </>
  );
  if (phone) {
    return (
      <div className="chat-branches chat-waiting is-phone" data-testid="chat-waiting">
        <button type="button" className="chat-branches-bar" aria-expanded={sheet} aria-haspopup="dialog" onClick={() => setSheet(true)}>
          {bar(false)}
          <ChevronRight {...ICON_SM} className="collapsible-chevron" />
        </button>
        <Sheet open={sheet} onOpenChange={setSheet} title={t('mesh.waiting.title')} side="bottom" className="chat-waiting-sheet">
          <WaitingList messages={messages} mesh={mesh} clamp={false} />
        </Sheet>
      </div>
    );
  }
  return (
    <div className="chat-branches chat-waiting" data-testid="chat-waiting">
      <Collapsible
        triggerClassName="chat-branches-bar"
        open={open}
        onOpenChange={setOpen}
        title={
          <>
            {bar(open)}
          </>
        }
      >
        <WaitingList messages={messages} mesh={mesh} clamp />
      </Collapsible>
    </div>
  );
}
