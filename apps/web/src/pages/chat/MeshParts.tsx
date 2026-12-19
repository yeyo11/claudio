import type { ChatProject, MeshClaimView, MeshInboxMessage } from '@claudio/shared';
import { ChevronRight, Lock, MessageSquare } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MeshScope, type MeshDirectory } from '@claudio/chat-ui/components/AgentMessages';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { Sheet } from '@claudio/ui/components/controls/Sheet';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark, MemberWord, PersonMark, type DeviceKind } from '@claudio/ui/components/marks';
import { formatClock, formatDateTime, formatNumber } from '@claudio/ui/lib/format';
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
    return {
      me,
      received: (id) => received.get(id) ?? null,
      sent: (id) => sent.get(id) ?? null,
      deviceKind: (device) => kinds.get(device) ?? 'unknown',
    };
  }, [inbox, outbox, devices, me]);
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

/** The claims someone else holds on one of the chat's items, by the item's local id */
export function claimOnItem(mesh: ChatMesh, itemId: string): MeshClaimView | null {
  return mesh.claims.find((c) => c.target.kind === 'item' && c.target.itemId === itemId) ?? null;
}

/** "Ana tiene la reserva" with her round mark; another chat of the person's own says so in words */
function Holder({ claim, me, keyText }: { claim: MeshClaimView; me: string | null; keyText?: string }) {
  const { t } = useTranslation('chats');
  const own = claim.holder.person === me;
  const name = claim.holder.personName ?? t('mesh.claim.someone');
  const words = own
    ? keyText
      ? t('mesh.claim.yoursOf', { key: keyText })
      : t('mesh.claim.yours')
    : keyText
      ? t('mesh.claim.holdsOf', { person: name, key: keyText })
      : t('mesh.claim.holds', { person: name });
  return (
    <>
      {own ? <Lock {...ICON_SM} aria-hidden /> : <PersonMark person={claim.holder.person} name={name} size={16} />}
      <span className="chat-claim-words" title={`${words} · ${formatDateTime(claim.since)}`}>
        {words}
      </span>
    </>
  );
}

/** The end of the "Works on" line: who else holds the item (decision 10.5, first place) */
export function PartOfClaim({ mesh, itemId }: { mesh: ChatMesh; itemId: string }) {
  const claim = mesh.on ? claimOnItem(mesh, itemId) : null;
  if (!claim) return null;
  return (
    <span className="chat-part-of-claim" data-testid="chat-part-of-claim">
      <span className="chat-part-of-sep" aria-hidden>
        ·
      </span>
      <Holder claim={claim} me={mesh.me} />
    </span>
  );
}

/** What the chat works on: an item, and the branch its work is on */
export interface ChatTarget {
  id: string;
  branch: string | null;
}

/**
 * The claim the composer names: one on an item the chat works on, else one on such an item's branch.
 * The project's other claims are the board's to show; here they would read as this chat's conflict.
 */
export function claimOnChat(claims: readonly MeshClaimView[], items: readonly ChatTarget[]): MeshClaimView | null {
  const ids = new Set(items.map((i) => i.id));
  const branches = new Set(items.flatMap((i) => (i.branch ? [i.branch] : [])));
  return (
    claims.find((c) => c.target.kind === 'item' && c.target.itemId !== null && ids.has(c.target.itemId)) ??
    claims.find((c) => c.target.kind === 'branch' && branches.has(c.target.name)) ??
    null
  );
}

/** A chip in the composer's status line (10.5, second place): visible while writing */
export function ClaimChip({ mesh, items }: { mesh: ChatMesh; items: readonly ChatTarget[] }) {
  const claim = claimOnChat(mesh.claims, items);
  if (!mesh.on || !claim) return null;
  const key = claim.target.kind === 'item' ? (claim.target.key ?? undefined) : claim.target.name;
  return (
    <span className="composer-claim" data-testid="composer-claim">
      <Holder claim={claim} me={mesh.me} keyText={key} />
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

function WaitingList({ messages, mesh }: { messages: MeshInboxMessage[]; mesh: ChatMesh }) {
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
          <p className="chat-waiting-text">{m.text}</p>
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
  const names = [...new Set(messages.map((m) => m.from.person.name))].join(', ');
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
          <WaitingList messages={messages} mesh={mesh} />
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
        <WaitingList messages={messages} mesh={mesh} />
      </Collapsible>
    </div>
  );
}
