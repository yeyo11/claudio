import type { Project, SharedProject, SharedProjectGivenRole, SharedProjectMember, SharedProjectPendingInvite } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Laptop, Link2, Lock, LogOut, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Collapsible, MoreActions, Tooltip, type MenuEntry } from '@claudio/ui/components/controls';
import { useConfirm } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { Empty, Skeleton } from '@claudio/ui/components/ui';
import { formatDate, formatNumber } from '@claudio/ui/lib/format';
import { isEnrolled, meKeys, useMeshStatus } from '../../../lib/api/me';
import { sharingApi, sharingKeys, useSharedProject, useSharingInvites } from '../../../lib/api/sharing';
import { meshOff, mePhase } from '../../../lib/me-model';
import { daysUntil, listedMembers, sharingRefusal } from '../../sharing/codes';
import { ApprovalRuleCard } from './ApprovalRule';
import { InviteDialog } from './InviteDialog';

/*
 * The project's "Personas" tab (decision 8.1 B, docs/mesh-members-screen.md): who shares the project,
 * the owner's invites, each member's role, leaving, and the rule that makes a decision binding (9.5 C).
 * A local project shows the way in instead. Nothing here is an agent working, so nothing moves.
 */

export function ProjectPeople({ project }: { project: Project }) {
  const { t } = useTranslation(['sharing', 'me']);
  const status = useMeshStatus();
  const phase = mePhase(status.data);
  const enrolled = isEnrolled(status.data);
  const shared = useSharedProject(project.id, enrolled);

  if (phase === 'loading') return <Skeleton rows={4} height={18} />;
  if (phase === 'off' || phase === 'starting') {
    const off = meshOff(status.data);
    const reason = off ? t(`me:off.short.${off}`) : t('people.starting');
    return (
      <div className="people-page" data-testid="people-off">
        <Empty illustration="team" title={t('people.offTitle')} action={<ShareButton project={project} disabled reason={reason} />}>
          {t('people.offBody', { reason })}
        </Empty>
      </div>
    );
  }
  if (!enrolled) {
    return (
      <div className="people-page" data-testid="people-no-person">
        <Empty
          illustration="team"
          title={t('people.noPersonTitle')}
          action={
            <Link to="/me" className="btn btn-primary">
              {t('people.goToMe')}
            </Link>
          }
        >
          {t('people.noPersonBody')}
        </Empty>
      </div>
    );
  }
  if (shared === undefined) return <Skeleton rows={4} height={18} />;
  const holdsKey = status.data?.identity?.holdsPersonKey === true;
  if (shared === null) return <NotShared project={project} holdsKey={holdsKey} />;
  return <SharedPeople project={project} shared={shared} holdsKey={holdsKey} />;
}

/** "Compartir este proyecto": the one primary of the way in, disabled with its reason where it cannot be */
function ShareButton({ project, disabled = false, reason }: { project: Project; disabled?: boolean; reason?: string }) {
  const { t } = useTranslation('sharing');
  const client = useQueryClient();
  const toast = useToast();
  const share = useMutation({
    mutationFn: () => sharingApi.share(project.id),
    onSuccess: () => {
      toast.success(t('people.shared', { name: project.name }));
      void client.invalidateQueries({ queryKey: sharingKeys.all });
    },
  });
  return (
    <div className="people-share">
      {/* The paragraph above says the items travel in the remote's refs; what exactly is written stays one click away */}
      <div className="people-share-notice" data-testid="people-share-notice">
        <Collapsible className="fold" title={t('people.shareMore')}>
          <ul className="small muted people-share-more" data-testid="people-share-more">
            {(['refs', 'contents', 'opaque', 'readers', 'unshare'] as const).map((key) => (
              <li key={key}>{t(`people.shareMoreItems.${key}`)}</li>
            ))}
          </ul>
        </Collapsible>
      </div>
      <button
        type="button"
        className="btn btn-primary"
        disabled={disabled || share.isPending}
        aria-describedby={reason ? 'people-share-reason' : undefined}
        onClick={() => share.mutate()}
        data-testid="people-share"
      >
        <Link2 {...ICON_SM} />
        {share.isPending ? t('people.sharing') : t('people.share')}
      </button>
      {reason && (
        <p id="people-share-reason" className="small muted people-share-reason">
          {reason}
        </p>
      )}
      {share.error ? <p className="people-problem tone-bad" role="alert" data-testid="people-share-problem">{sharingRefusal(t, share.error)}</p> : null}
    </div>
  );
}

/** A local project: what sharing does and where it goes, then the way in */
function NotShared({ project, holdsKey }: { project: Project; holdsKey: boolean }) {
  const { t } = useTranslation('sharing');
  return (
    <div className="people-page" data-testid="people-local">
      <Empty illustration="team" title={t('people.localTitle')} action={<ShareButton project={project} disabled={!holdsKey} reason={holdsKey ? undefined : t('people.needsKey')} />}>
        {t('people.localBody')}
      </Empty>
    </div>
  );
}

const roleWord = (role: SharedProjectMember['role'], t: ReturnType<typeof useTranslation<'sharing'>>['t']): string => (role ? t(`roles.${role}`) : '');

function SharedPeople({ project, shared, holdsKey }: { project: Project; shared: SharedProject; holdsKey: boolean }) {
  const { t } = useTranslation('sharing');
  const owner = shared.role === 'owner';
  const members = listedMembers(shared.members);
  const invites = useSharingInvites(project.id, owner);
  const [inviting, setInviting] = useState(false);
  const [ownDevices, setOwnDevices] = useState(false);
  return (
    <div className="people-page" data-testid="people-shared">
      <section className="people-section" aria-labelledby="people-title">
        <div className="people-head">
          <h2 id="people-title" className="people-title">
            {t('people.title')}
            <span className="people-count">{formatNumber(members.length)}</span>
          </h2>
          {owner && (
            <Tooltip content={holdsKey ? undefined : t('people.needsKey')}>
              <button type="button" className="btn btn-primary btn-small" aria-disabled={!holdsKey || undefined} onClick={() => holdsKey && setInviting(true)} data-testid="people-invite">
                <UserPlus {...ICON_SM} />
                {t('people.invite')}
              </button>
            </Tooltip>
          )}
        </div>
        <RoleNote shared={shared} />
        <ul className="card people-list" aria-label={t('people.listLabel')}>
          {members.map((member) => (
            <MemberRow key={member.person} project={project} shared={shared} member={member} canEdit={owner && holdsKey} holdsKey={holdsKey} onOwnDevices={() => setOwnDevices(true)} />
          ))}
          {owner && (invites.data?.invites ?? []).filter((i) => !members.some((m) => m.person === i.person && m.devices.some((d) => !d.revoked))).map((invite) => (
            <InviteRow key={invite.person} project={project} invite={invite} canEdit={holdsKey} />
          ))}
        </ul>
        <p className="small muted people-where">
          <Lock {...ICON_SM} aria-hidden />
          {shared.remote ? (
            <span>
              {t('people.encryptedIn')} <span className="mono">{shared.remote}</span>
            </span>
          ) : (
            <span>{t('people.liveOnly')}</span>
          )}
        </p>
        {/* An owner's device without the person key joined with the owner's ticket: it may leave, while
            another device of the owner holds the project (the daemon checks that) */}
        {shared.role !== null && (!owner || !holdsKey) && <LeaveButton project={project} shared={shared} own={owner} />}
      </section>
      <ApprovalRuleCard project={project} shared={shared} holdsKey={holdsKey} />
      {inviting && <InviteDialog project={project} onClose={() => setInviting(false)} />}
      {ownDevices && <InviteDialog project={project} ownPerson={shared.owner} onClose={() => setOwnDevices(false)} />}
    </div>
  );
}

/** Why this person reads and does not change: a viewer, or someone the owner removed */
function RoleNote({ shared }: { shared: SharedProject }) {
  const { t } = useTranslation('sharing');
  if (shared.role === 'viewer') return <p className="small muted people-note" data-testid="people-viewer">{t('people.viewerNote', { owner: shared.ownerName })}</p>;
  if (shared.role === null) return <p className="people-note people-problem tone-warn" data-testid="people-removed">{t('people.removedNote', { owner: shared.ownerName })}</p>;
  return null;
}

function MemberRow({ project, shared, member, canEdit, holdsKey, onOwnDevices }: { project: Project; shared: SharedProject; member: SharedProjectMember; canEdit: boolean; holdsKey: boolean; onOwnDevices: () => void }) {
  const { t } = useTranslation('sharing');
  // The devices that take part, and apart from them those the member revoked and this device shuts out
  // (replicated revocations): "1 device · 1 revoked and shut out", never "2 devices" for one usable
  const revoked = member.devices.filter((d) => d.revoked).length;
  const active = member.devices.length - revoked;
  const devices = t('people.devices', { count: active, n: formatNumber(active) });
  const facts = [t('people.since', { date: formatDate(member.addedAt) }), devices, ...(revoked > 0 ? [t('people.revokedDevices', { count: revoked, n: formatNumber(revoked) })] : [])].join(' · ');
  return (
    <li className="people-row" data-testid="people-member" data-person={member.person}>
      <PersonMark person={member.person} name={member.name} size={32} me={member.me} />
      <span className="people-who">
        <span className="people-name">
          {member.name}
          {member.me && <span className="people-you"> {t('people.you')}</span>}
        </span>
        <span className="small muted people-facts">{facts}</span>
      </span>
      {/* The owner's other devices join with a ticket of the owner's own; a member's reuse the member's */}
      {member.me && member.role === 'owner' && (
        <Tooltip content={holdsKey ? undefined : t('people.needsKey')}>
          <button type="button" className="btn btn-small btn-quiet" aria-disabled={!holdsKey || undefined} onClick={() => holdsKey && onOwnDevices()} data-testid="people-own-devices">
            <Laptop {...ICON_SM} />
            {t('people.ownDevices')}
          </button>
        </Tooltip>
      )}
      {member.role === 'owner' || !canEdit || member.me ? (
        <span className="small people-role">{roleWord(member.role, t)}</span>
      ) : (
        <RoleControl project={project} shared={shared} member={member} />
      )}
    </li>
  );
}

/** Decision 8.6 A: the role as a select, with removing at its foot in the danger style */
function RoleControl({ project, shared, member }: { project: Project; shared: SharedProject; member: SharedProjectMember }) {
  const { t } = useTranslation('sharing');
  const client = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const done = (next: SharedProject) => {
    client.setQueryData<SharedProject[]>(sharingKeys.list, (list) => list?.map((s) => (s.projectId === next.projectId ? next : s)));
    void client.invalidateQueries({ queryKey: sharingKeys.all });
  };
  const fail = (error: Error) => toast.error(sharingRefusal(t, error));
  const setRole = useMutation({ mutationFn: (role: SharedProjectGivenRole) => sharingApi.setRole(project.id, member.person, role), onSuccess: done, onError: fail });
  const remove = useMutation({ mutationFn: () => sharingApi.removeMember(project.id, member.person), onSuccess: done, onError: fail });
  const askRemove = async () => {
    const ok = await confirm({
      title: t('people.removeTitle', { name: member.name }),
      body: t('people.removeBody', { name: member.name, project: shared.name }),
      confirmLabel: t('people.removeConfirm'),
      danger: true,
    });
    if (ok) remove.mutate();
  };
  const role: SharedProjectGivenRole = member.role === 'viewer' ? 'viewer' : 'member';
  const entries: MenuEntry[] = [
    {
      id: 'role',
      items: (['member', 'viewer'] as const).map((value) => ({ id: value, label: t(`roles.${value}`) })),
      radio: { value: role, onChange: (id) => id !== role && setRole.mutate(id === 'viewer' ? 'viewer' : 'member') },
    },
    { id: 'sep', separator: true },
    { id: 'remove', label: t('people.remove'), destructive: true, onSelect: () => void askRemove() },
  ];
  const busy = setRole.isPending || remove.isPending;
  return (
    <MoreActions
      entries={entries}
      label={t('people.roleOf', { name: member.name, role: roleWord(member.role, t) })}
      title={member.name}
      trigger={
        <button type="button" className="select-trigger people-role-trigger" aria-label={t('people.roleOf', { name: member.name, role: roleWord(member.role, t) })} disabled={busy} data-testid="people-role">
          <span className="select-value">{roleWord(member.role, t)}</span>
          <ChevronDown {...ICON_SM} className="select-chevron" />
        </button>
      }
    />
  );
}

/** An invite nobody redeemed yet: who, until when, and the owner's way to take it back */
function InviteRow({ project, invite, canEdit }: { project: Project; invite: SharedProjectPendingInvite; canEdit: boolean }) {
  const { t } = useTranslation('sharing');
  const client = useQueryClient();
  const toast = useToast();
  const revoke = useMutation({
    mutationFn: () => sharingApi.revokeInvite(project.id, invite.person),
    onSuccess: () => void client.invalidateQueries({ queryKey: sharingKeys.all }),
    onError: (error: Error) => toast.error(sharingRefusal(t, error)),
  });
  const days = daysUntil(invite.expiresAt);
  return (
    <li className="people-row is-invited" data-testid="people-invited" data-person={invite.person}>
      <PersonMark person={invite.person} name={invite.name} size={32} />
      <span className="people-who">
        <span className="people-name">{invite.name}</span>
        <span className="small muted people-facts">
          {days === 0 ? t('people.invitedExpired', { role: t(`roles.${invite.role}`) }) : t('people.invited', { role: t(`roles.${invite.role}`), count: days, n: formatNumber(days) })}
        </span>
      </span>
      {canEdit && (
        <button type="button" className="btn btn-small btn-quiet" disabled={revoke.isPending} onClick={() => revoke.mutate()} data-testid="people-invite-revoke">
          {t('people.revokeInvite')}
        </button>
      )}
    </li>
  );
}

/** Leaving is per device: the items stay as the project's own here, and the owner may still list them */
function LeaveButton({ project, shared, own }: { project: Project; shared: SharedProject; own: boolean }) {
  const { t } = useTranslation('sharing');
  const client = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const leave = useMutation({
    mutationFn: () => sharingApi.leave(project.id),
    onSuccess: () => {
      toast.success(t('people.left', { name: shared.name }));
      void client.invalidateQueries({ queryKey: sharingKeys.all });
      void client.invalidateQueries({ queryKey: meKeys.all });
    },
  });
  const ask = async () => {
    const ok = await confirm({ title: t('people.leaveTitle', { name: shared.name }), body: own ? t('people.leaveOwnBody') : t('people.leaveBody', { owner: shared.ownerName }), confirmLabel: t('people.leaveConfirm'), danger: true });
    if (ok) leave.mutate();
  };
  return (
    <div className="people-leave">
      <button type="button" className="btn btn-small btn-quiet" disabled={leave.isPending} onClick={() => void ask()} data-testid="people-leave">
        <LogOut {...ICON_SM} />
        {t('people.leave')}
      </button>
      {leave.error && <p className="people-problem tone-bad" role="alert">{sharingRefusal(t, leave.error)}</p>}
    </div>
  );
}
