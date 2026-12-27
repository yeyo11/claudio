import type { Project, SharedProjectGivenRole, SharedProjectInvite } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Share2, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Collapsible, Select } from '@claudio/ui/components/controls';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { CopyButton, Field, TabPanel, Tabs, useTabGroup } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { QrCode } from '../../../components/QrCode';
import { sharingApi, sharingKeys } from '../../../lib/api/sharing';
import { daysUntil, decodeRequest, isPersonId, sharingRefusal } from '../../sharing/codes';

/*
 * "Invitar a <proyecto>" (decisions 8.2 C and 8.3 C): the invitee is named by their request code or by
 * their person id and a name, and the answer is a ticket for them alone, handed over as text or as a
 * QR, copied or given to the phone's share sheet. The invite is signed with the person key, so the
 * shell's signature dialog comes up over this one on its own.
 */

type Source = 'request' | 'id';
type Hand = 'text' | 'qr';

/** A QR can hold the whole ticket only at the larger versions; the camera still reads it off a screen */
const TICKET_QR_VERSION = 40;

const canShare = (): boolean => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

/**
 * `ownPerson`, the owner's own person id: the ticket is for the owner's other devices, which join as the
 * owner (docs/mesh-projects.md#invites), so nobody is named and no role is chosen
 */
export function InviteDialog({ project, ownPerson, onClose }: { project: Project; ownPerson?: string; onClose: () => void }) {
  const { t } = useTranslation('sharing');
  const [invite, setInvite] = useState<SharedProjectInvite | null>(null);
  const title = invite
    ? invite.role === 'owner'
      ? t('invite.own.readyTitle')
      : t('invite.readyTitle', { name: invite.name })
    : ownPerson
      ? t('invite.own.title', { name: project.name })
      : t('invite.title', { name: project.name });
  return (
    <Dialog title={title} onClose={onClose} width={520} footer={invite ? <Done onClose={onClose} /> : <InviteFooter onClose={onClose} label={ownPerson ? t('invite.own.create') : t('invite.create')} />}>
      {invite ? <TicketView project={project} invite={invite} /> : ownPerson ? <OwnDevicesForm project={project} person={ownPerson} onInvited={setInvite} /> : <InviteForm project={project} onInvited={setInvite} />}
    </Dialog>
  );
}

const FORM_ID = 'people-invite-form';

function InviteFooter({ onClose, label }: { onClose: () => void; label: string }) {
  const { t } = useTranslation(['sharing', 'common']);
  return (
    <>
      <button type="button" className="btn" onClick={onClose}>
        {t('common:actions.cancel')}
      </button>
      <button type="submit" form={FORM_ID} className="btn btn-primary people-invite-submit" data-testid="invite-submit">
        {label}
      </button>
    </>
  );
}

function Done({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('sharing');
  return (
    <button type="button" className="btn" onClick={onClose} data-testid="invite-done">
      {t('invite.done')}
    </button>
  );
}

function InviteForm({ project, onInvited }: { project: Project; onInvited: (invite: SharedProjectInvite) => void }) {
  const { t } = useTranslation('sharing');
  const client = useQueryClient();
  const group = useTabGroup();
  const [source, setSource] = useState<Source>('request');
  const [request, setRequest] = useState('');
  const [personId, setPersonId] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<SharedProjectGivenRole>('member');
  const [tried, setTried] = useState(false);
  const decoded = decodeRequest(request);
  const target = source === 'request' ? decoded : isPersonId(personId) && name.trim() ? { person: personId.trim().toLowerCase(), name: name.trim() } : null;
  const make = useMutation({
    mutationFn: () => {
      if (!target) throw new Error('nothing to invite');
      return sharingApi.invite(project.id, { person: target.person, name: target.name, role });
    },
    onSuccess: (invite) => {
      void client.invalidateQueries({ queryKey: sharingKeys.all });
      onInvited(invite);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (target && !make.isPending) make.mutate();
  };
  const requestProblem = tried || request.trim() ? (request.trim() && !decoded ? t('invite.badRequest') : tried && !decoded ? t('invite.needRequest') : null) : null;
  const idProblem = tried || personId.trim() ? (personId.trim() && !isPersonId(personId) ? t('invite.badId') : tried && !name.trim() ? t('invite.needName') : tried && !personId.trim() ? t('invite.needId') : null) : null;
  const refusal = make.error ? sharingRefusal(t, make.error) : null;
  return (
    <form id={FORM_ID} className="people-invite" onSubmit={submit} noValidate>
      <Tabs
        label={t('invite.sourceLabel')}
        group={group}
        value={source}
        tabs={[
          { id: 'request', label: t('invite.fromRequest') },
          { id: 'id', label: t('invite.fromId') },
        ]}
        onChange={(next) => {
          setSource(next);
          setTried(false);
        }}
      />
      <TabPanel group={group} tab={source} className="people-invite-panel">
        {source === 'request' ? (
          <>
            <Field label={t('invite.requestLabel')} hint={t('invite.requestHint')}>
              <textarea
                className="mono people-code-input"
                rows={3}
                value={request}
                spellCheck={false}
                autoComplete="off"
                placeholder="claudio-request:v1:…"
                onChange={(event) => setRequest(event.target.value)}
                data-autofocus
                data-testid="invite-request"
              />
            </Field>
            {decoded && (
              <p className="people-invite-who" data-testid="invite-request-who">
                <PersonMark person={decoded.person} name={decoded.name} size={24} />
                <span className="people-name">{decoded.name}</span>
                <span className="mono small muted" title={decoded.person}>
                  {decoded.person.slice(0, 8)}
                </span>
              </p>
            )}
            <p className={`people-problem ${requestProblem ? 'tone-warn' : 'is-empty'}`}>{requestProblem}</p>
          </>
        ) : (
          <>
            <Field label={t('invite.idLabel')} hint={t('invite.idHint')}>
              <input
                className="mono"
                value={personId}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setPersonId(event.target.value)}
                data-autofocus
                data-testid="invite-person"
              />
            </Field>
            <Field label={t('invite.nameLabel')}>
              <input value={name} maxLength={64} autoComplete="off" onChange={(event) => setName(event.target.value)} data-testid="invite-name" />
            </Field>
            <p className={`people-problem ${idProblem ? 'tone-warn' : 'is-empty'}`}>{idProblem}</p>
          </>
        )}
      </TabPanel>
      <div className="field">
        <span className="field-label" id="invite-role-label">
          {t('invite.role')}
        </span>
        <Select
          aria-label={t('invite.role')}
          value={role}
          onChange={setRole}
          options={(['member', 'viewer'] as const).map((value) => ({ value, label: t(`roles.${value}`), hint: t(`invite.roleHint.${value}`) }))}
        />
      </div>
      {make.isPending && <p className="small muted">{t('invite.signing')}</p>}
      {refusal && (
        <p className="people-problem tone-bad" role="alert" data-testid="invite-problem">
          {refusal}
        </p>
      )}
    </form>
  );
}

/** The owner's own ticket: what it does, then the same signature as any invite */
export function OwnDevicesForm({ project, person, onInvited }: { project: Project; person: string; onInvited: (invite: SharedProjectInvite) => void }) {
  const { t } = useTranslation('sharing');
  const client = useQueryClient();
  const make = useMutation({
    mutationFn: () => sharingApi.invite(project.id, { person }),
    onSuccess: (invite) => {
      void client.invalidateQueries({ queryKey: sharingKeys.all });
      onInvited(invite);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!make.isPending) make.mutate();
  };
  const refusal = make.error ? sharingRefusal(t, make.error) : null;
  return (
    <form id={FORM_ID} className="people-invite" onSubmit={submit} noValidate data-testid="invite-own">
      <p className="small muted">{t('invite.own.body')}</p>
      {/* The limit the owner accepts by handing it out (docs/mesh-projects.md, Limits) */}
      <div className="alert alert-warn" data-testid="invite-own-revoked">
        <TriangleAlert size={16} strokeWidth={1.75} aria-hidden className="alert-icon" />
        <div className="alert-body">{t('invite.own.revoked')}</div>
      </div>
      {/* Matters only when the other device is behind: its own refusal says so too */}
      <Collapsible className="fold" title={t('invite.own.olderTitle')}>
        <p className="small muted" data-testid="invite-own-older">
          {t('invite.own.older')}
        </p>
      </Collapsible>
      {make.isPending && <p className="small muted">{t('invite.signing')}</p>}
      {refusal && (
        <p className="people-problem tone-bad" role="alert" data-testid="invite-problem">
          {refusal}
        </p>
      )}
    </form>
  );
}

/** The ticket, for that person only (or the owner's own devices): as text or a QR, copied or shared from the phone */
export function TicketView({ project, invite }: { project: Project; invite: SharedProjectInvite }) {
  const { t } = useTranslation('sharing');
  const group = useTabGroup();
  const [hand, setHand] = useState<Hand>('text');
  const days = daysUntil(invite.expiresAt);
  const own = invite.role === 'owner';
  return (
    <div className="people-ticket" data-testid="invite-ticket">
      <p className="small muted people-ticket-note">{own ? t('invite.own.onlyFor', { count: days, n: formatNumber(days) }) : t('invite.onlyFor', { name: invite.name, count: days, n: formatNumber(days) })}</p>
      <Tabs
        label={t('invite.handLabel')}
        group={group}
        value={hand}
        tabs={[
          { id: 'text', label: t('invite.asText') },
          { id: 'qr', label: t('invite.asQr') },
        ]}
        onChange={setHand}
      />
      <TabPanel group={group} tab={hand} className="people-ticket-panel">
        {hand === 'text' ? (
          <p className="mono small people-ticket-text" data-testid="invite-ticket-text">
            {invite.ticket}
          </p>
        ) : (
          <div className="people-ticket-qr">
            <QrCode text={invite.ticket} label={own ? t('invite.own.qrLabel') : t('invite.qrLabel', { name: invite.name })} maxVersion={TICKET_QR_VERSION} />
            <p className="small muted">{own ? t('invite.own.qrHint') : t('invite.qrHint', { name: invite.name })}</p>
          </div>
        )}
      </TabPanel>
      <div className="people-ticket-actions">
        <CopyButton text={invite.ticket} label={t('invite.copy')} shown named className="btn-small" />
        {canShare() && (
          <button
            type="button"
            className="btn btn-small"
            onClick={() => void navigator.share({ title: t('invite.shareTitle', { project: project.name }), text: invite.ticket }).catch(() => undefined)}
          >
            <Share2 {...ICON_SM} />
            {t('invite.share')}
          </button>
        )}
      </div>
    </div>
  );
}
