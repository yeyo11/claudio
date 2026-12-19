import type { MeshSignatureRequest, MeshStatus } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { formatCountdown, formatNumber } from '@claudio/ui/lib/format';
import { meApi, meKeys, useSignatures } from '../lib/api/me';
import { secondsUntil } from '../lib/me-model';

/*
 * The confirmation of a signature with the person key (docs/decisions/mesh-person-key-sealed.md,
 * docs/me-page.md): whatever the person key signs waits until the person confirms it here, and this
 * dialog is where. It sits in the shell, over any page, because a shared project's invite waits on
 * the board as an enrolment waits on the Me page. It says in words what will be signed, from the
 * request's `data`, never only the daemon's English summary; a kind this build does not know shows
 * that summary as the daemon wrote it.
 */

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What will be signed, as sentences in the person's language */
export function SignatureWords({ request }: { request: MeshSignatureRequest }) {
  const { t } = useTranslation('me');
  const d = request.data;
  const name = <strong className="sign-name" />;
  const mono = <code className="mono" />;
  let lines: ReactNode[];
  switch (request.kind) {
    case 'enrol':
      lines = [
        <Trans key="what" t={t} i18nKey="sign.enrol.what" values={{ name: str(d.name) }} components={{ name }} />,
        d.withPersonKey === true ? t('sign.enrol.withKey') : t('sign.enrol.withoutKey'),
        ...(str(d.replacesName) ? [<Trans key="replaces" t={t} i18nKey="sign.enrol.replaces" values={{ name: str(d.replacesName) }} components={{ name }} />] : []),
      ];
      break;
    case 'revoke':
      lines = [
        <Trans key="what" t={t} i18nKey="sign.revoke.what" values={{ name: str(d.name) }} components={{ name }} />,
        t('sign.revoke.final'),
        ...(str(d.reason) ? [t('sign.revoke.reason', { reason: str(d.reason) })] : []),
      ];
      break;
    case 'rename':
      lines = [<Trans key="what" t={t} i18nKey="sign.rename.what" values={{ from: str(d.from), to: str(d.to) }} components={{ name }} />, t('sign.rename.everywhere')];
      break;
    case 'recovery-export':
      lines = [t('sign.recovery.what'), t('sign.recovery.keep')];
      break;
    case 'project-create':
      lines = [
        <Trans key="what" t={t} i18nKey="sign.projectCreate.what" values={{ name: str(d.name) }} components={{ name }} />,
        ...(str(d.remote) ? [<Trans key="remote" t={t} i18nKey="sign.projectCreate.remote" values={{ remote: str(d.remote) }} components={{ mono }} />] : []),
      ];
      break;
    case 'project-invite':
      lines = [
        <Trans key="what" t={t} i18nKey="sign.projectInvite.what" values={{ name: str(d.name), project: str(d.projectName) }} components={{ name }} />,
        t(d.role === 'viewer' ? 'sign.projectInvite.viewer' : 'sign.projectInvite.member'),
        ...(str(d.person) ? [<Trans key="person" t={t} i18nKey="sign.projectInvite.person" values={{ id: str(d.person).slice(0, 12) }} components={{ mono }} />] : []),
      ];
      break;
    case 'project-owner':
      lines = [<Trans key="what" t={t} i18nKey="sign.projectOwner.what" values={{ project: str(d.projectName) }} components={{ name }} />, <q key="summary" className="sign-summary">{request.summary}</q>];
      break;
    default:
      lines = [t('sign.other'), <q key="summary" className="sign-summary">{request.summary}</q>];
  }
  return (
    <div className="sign-words" data-testid="signature-words">
      {lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
    </div>
  );
}

/** The confirm button's words: what saying yes does, by kind */
function confirmKey(kind: string): 'sign.confirm.enrol' | 'sign.confirm.revoke' | 'sign.confirm.rename' | 'sign.confirm.recovery' | 'sign.confirm.sign' {
  switch (kind) {
    case 'enrol':
      return 'sign.confirm.enrol';
    case 'revoke':
      return 'sign.confirm.revoke';
    case 'rename':
      return 'sign.confirm.rename';
    case 'recovery-export':
      return 'sign.confirm.recovery';
    default:
      return 'sign.confirm.sign';
  }
}

/** The dialog for the oldest signature waiting, while this device can sign at all */
export function SignatureHost({ status }: { status: MeshStatus | undefined }) {
  const can = status?.availability === 'running' && status.identity?.state === 'enrolled' && status.identity.holdsPersonKey === true;
  const list = useSignatures(can);
  const waiting = (list.data ?? []).slice().sort((a, b) => a.atMs - b.atMs);
  const first = waiting[0];
  if (!can || !first) return null;
  return <SignatureDialog key={first.id} request={first} more={waiting.length - 1} />;
}

export function SignatureDialog({ request, more }: { request: MeshSignatureRequest; more: number }) {
  const { t } = useTranslation('me');
  const toast = useToast();
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const settled = () => void queryClient.invalidateQueries({ queryKey: meKeys.signatures });
  const approve = useMutation({ mutationFn: () => meApi.approveSignature(request.id), onSettled: settled, onError: (err) => toast.error(t('sign.failed'), err) });
  const deny = useMutation({ mutationFn: () => meApi.denySignature(request.id), onSettled: settled, onError: (err) => toast.error(t('sign.failed'), err) });
  const busy = approve.isPending || deny.isPending;
  const left = secondsUntil(request.expiresMs, now);
  const destructive = request.kind === 'revoke';

  return (
    <Dialog
      title={t('sign.title')}
      onClose={() => !busy && deny.mutate()}
      width={460}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={() => deny.mutate()} data-testid="signature-deny">
            {t('sign.deny')}
          </button>
          <button type="button" className={`btn ${destructive ? 'btn-danger' : 'btn-primary'} sign-submit`} disabled={busy || left === 0} onClick={() => approve.mutate()} data-autofocus data-testid="signature-approve">
            {t(confirmKey(request.kind))}
          </button>
        </>
      }
    >
      <div className="sign-body" data-testid="signature-dialog" data-kind={request.kind}>
        <SignatureWords request={request} />
        <p className="sign-key">
          <KeyRound {...ICON_SM} />
          <span>{t('sign.withKey')}</span>
        </p>
        <p className="small muted tnum" aria-live="off">
          {left === 0 ? t('sign.expired') : t('sign.expires', { time: formatCountdown(left) })}
          {more > 0 ? ` · ${t('sign.more', { count: more, n: formatNumber(more) })}` : ''}
        </p>
      </div>
    </Dialog>
  );
}
