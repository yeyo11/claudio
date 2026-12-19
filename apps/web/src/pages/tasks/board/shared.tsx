import type { SharedProject, SharedProjectClaim, SharedProjectLive, WorkItem } from '@claudio/shared';
import { useQueries } from '@tanstack/react-query';
import { Link2, Lock } from 'lucide-react';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PersonMark } from '@claudio/ui/components/marks';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { formatList, timeAgo } from '@claudio/ui/lib/format';
import { isEnrolled, useMeshStatus } from '../../../lib/api/me';
import { sharingApi, sharingKeys, useSharedProjects } from '../../../lib/api/sharing';

/*
 * What the board knows of its shared projects (docs/mesh-shared-board.md, decisions 6.1 C, 6.2 B,
 * 6.3 C and 6.8 A): which projects are shared and with whom, and for each the live claims and which
 * members' devices are reachable now. Read once per board and handed to every card through context,
 * so a card of a local project costs nothing.
 */

export interface SharedBoard {
  /** The shared projects among the board's, by local project id */
  projects: ReadonlyMap<string, SharedProject>;
  live: ReadonlyMap<string, SharedProjectLive>;
  /** Whether the mesh runs on an enrolled device: writes to a shared project fail otherwise */
  running: boolean;
}

const EMPTY: SharedBoard = { projects: new Map(), live: new Map(), running: false };
const SharedBoardContext = createContext<SharedBoard>(EMPTY);
export const SharedBoardProvider = SharedBoardContext.Provider;
export const useSharedBoard = (): SharedBoard => useContext(SharedBoardContext);

/** The shared projects of the board's scope (null: every project) and their live state */
export function useSharedBoardData(projectIds: readonly string[] | null): SharedBoard {
  const status = useMeshStatus();
  const running = isEnrolled(status.data);
  const list = useSharedProjects(running);
  const shared = useMemo(() => (list.data ?? []).filter((s) => projectIds === null || projectIds.includes(s.projectId)), [list.data, projectIds]);
  const live = useQueries({
    queries: shared.map((s) => ({
      queryKey: sharingKeys.live(s.projectId),
      queryFn: ({ signal }: { signal: AbortSignal }) => sharingApi.live(s.projectId, { signal }),
      retry: false,
      enabled: running && s.role !== null,
    })),
  });
  const projects = new Map(shared.map((s) => [s.projectId, s]));
  const byProject = new Map<string, SharedProjectLive>();
  for (const query of live) if (query.data) byProject.set(query.data.projectId, query.data);
  return { projects, live: byProject, running };
}

/** A member's name as the shared project names them; the person themself is "Tú" */
export function useMemberName(): (shared: SharedProject, person: string | undefined) => string {
  const { t } = useTranslation('sharedWork');
  return (shared, person) => {
    const member = person === undefined ? shared.members.find((m) => m.me) : shared.members.find((m) => m.person === person);
    if (!member || member.me) return t('board.you');
    return member.name || t('board.someone');
  };
}

/** The people an item is assigned to, in order, as `{person, name, me}`; roles are not people */
export function assignedPeople(item: Pick<WorkItem, 'assignees'>, shared: SharedProject): Array<{ person: string; name: string; me: boolean }> {
  return item.assignees.flatMap((a) => {
    if (a.kind !== 'person') return [];
    const member = a.person === undefined ? shared.members.find((m) => m.me) : shared.members.find((m) => m.person === a.person);
    const person = member?.person ?? a.person ?? '';
    return [{ person, name: member?.name ?? '', me: member?.me ?? a.person === undefined }];
  });
}

/** The quiet "compartido" beside a card's project (decision 6.3 C) */
export function SharedMark() {
  const { t } = useTranslation('sharedWork');
  return (
    <span className="shared-mark" title={t('board.sharedTitle')}>
      <Link2 size={12} strokeWidth={1.75} aria-hidden />
      {t('board.shared')}
    </span>
  );
}

/**
 * Several assignees (decision 6.1 C): the first person's round mark and "+n" for the others, every
 * name in the tooltip and for a screen reader. On a phone the whole stack is a 44 px target.
 */
export function SharedAssignees({ item, shared }: { item: Pick<WorkItem, 'assignees'>; shared: SharedProject }) {
  const { t } = useTranslation('sharedWork');
  const memberName = useMemberName();
  const people = assignedPeople(item, shared);
  const [first, ...rest] = people;
  if (!first) return null;
  const names = formatList(people.map((p) => (p.me ? t('board.youObject') : memberName(shared, p.person))));
  const said = t('board.assignedTo', { names });
  return (
    <Tooltip content={said}>
      <span className="shared-assignees" role="img" aria-label={said} data-testid="shared-assignees">
        <PersonMark person={first.person} name={first.name || '?'} size={20} me={first.me} />
        {rest.length > 0 && (
          <span className="shared-assignees-more tnum" aria-hidden>
            {t('board.more', { count: rest.length })}
          </span>
        )}
      </span>
    </Tooltip>
  );
}

/** A claim of the item by someone else: the item's local row, or its shared id */
export function claimsOf(item: Pick<WorkItem, 'id' | 'sharedId'>, live: SharedProjectLive | undefined): SharedProjectClaim[] {
  return (live?.claims ?? []).filter((c) => !c.mine && c.target.kind === 'item' && (c.target.itemId === item.id || (item.sharedId !== undefined && c.target.sharedId === item.sharedId)));
}

/** Whether one of the person's devices is reachable now */
export function personOnline(live: SharedProjectLive | undefined, person: string): boolean {
  return (live?.members.find((m) => m.person === person)?.devices ?? []).some((d) => d.online);
}

/**
 * Who else works on it now, the second smaller line under the card's strip (decisions 6.2 B and 6.8
 * A): "Ana tiene la reserva · en línea", one line per person holding it. Presence is a word with a
 * still dot: only an agent working moves.
 */
export function ClaimLines({ item }: { item: Pick<WorkItem, 'id' | 'sharedId' | 'projectId'> }) {
  const { t } = useTranslation('sharedWork');
  const board = useSharedBoard();
  const shared = board.projects.get(item.projectId);
  const live = board.live.get(item.projectId);
  const claims = claimsOf(item, live);
  if (!shared || claims.length === 0) return null;
  // Several chats of one person are one line: the reserve is the person's
  const people = [...new Map(claims.map((c) => [c.holder.person, c])).values()];
  return (
    <div className="shared-claims" data-testid="shared-claims">
      {people.map((claim) => {
        const name = claim.holder.personName || shared.members.find((m) => m.person === claim.holder.person)?.name || t('board.someone');
        const online = personOnline(live, claim.holder.person);
        return (
          <p key={claim.holder.person} className="shared-claim">
            <span className="shared-claim-who">
              <PersonMark person={claim.holder.person} name={name} size={16} />
              <span className="shared-claim-words">{t('board.claim', { name })}</span>
            </span>
            <Presence online={online} />
            <time className="shared-claim-since tnum" dateTime={claim.since}>
              {timeAgo(claim.since)}
            </time>
          </p>
        );
      })}
    </div>
  );
}

/** "en línea" in the ok tone or "sin conexión" quiet: always a word, the dot only agrees */
export function Presence({ online }: { online: boolean }) {
  const { t } = useTranslation('sharedWork');
  return (
    <span className={`shared-presence-word ${online ? 'is-online' : ''}`.trim()}>
      <i className="shared-dot" aria-hidden />
      {online ? t('board.online') : t('board.offline')}
    </span>
  );
}

/**
 * The members of a shared project's board and who is online now (decision 6.8 A), beside the
 * board's figures: each person's mark, and the count in words.
 */
export function BoardPresence({ projectId }: { projectId: string }) {
  const { t } = useTranslation('sharedWork');
  const board = useSharedBoard();
  const shared = board.projects.get(projectId);
  const live = board.live.get(projectId);
  if (!shared) return null;
  const others = shared.members.filter((m) => m.role !== null && !m.me);
  const online = others.filter((m) => personOnline(live, m.person));
  return (
    <span className="shared-board-presence" data-testid="shared-board-presence">
      <SharedMark />
      {others.length > 0 && (
        <>
          <span className="shared-board-people" aria-hidden>
            {others.slice(0, 4).map((m) => (
              <span key={m.person} className={`shared-board-person ${personOnline(live, m.person) ? 'is-online' : ''}`.trim()}>
                <PersonMark person={m.person} name={m.name} size={18} />
              </span>
            ))}
          </span>
          <span className="shared-board-online">
            {online.length > 0 ? t('board.onlineCount', { count: online.length, names: formatList(online.map((m) => m.name)) }) : t('board.nobodyOnline')}
          </span>
        </>
      )}
    </span>
  );
}

/**
 * Why a shared board does not take writes now: a viewer reads only, a removed member's rows stay
 * but no write counts, and with the mesh off every write fails until it runs again.
 */
export function SharedReadOnly({ projectId }: { projectId: string | null }) {
  const { t } = useTranslation('sharedWork');
  const board = useSharedBoard();
  if (projectId === null) return null;
  const shared = board.projects.get(projectId);
  if (!shared) return null;
  const why = shared.role === null ? 'removed' : shared.role === 'viewer' ? 'viewer' : !board.running ? 'meshOff' : null;
  if (!why) return null;
  return (
    <p className="shared-readonly" role="status" data-testid="shared-readonly">
      <Lock size={13} strokeWidth={1.75} aria-hidden />
      <span>{t(`board.readOnly.${why}`, { owner: shared.ownerName })}</span>
    </p>
  );
}

/** "Compartidos con otros" (decision 6.3 C): a chip that narrows the board to shared projects */
export function SharedFilterChip({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }): ReactNode {
  const { t } = useTranslation('sharedWork');
  return (
    <button type="button" className={`chip shared-filter ${on ? 'chip-on' : ''}`.trim()} aria-pressed={on} data-testid="shared-filter" onClick={() => onChange(!on)}>
      <Link2 size={13} strokeWidth={1.75} aria-hidden />
      {t('board.filter')}
    </button>
  );
}
