import type { MeshDevice, MeshIdentity, MeshStatus } from '@claudio/shared';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { PageHeader } from '../components/PageHeader';
import { useEnrolPending, useMeshDevices, useMeshProfile, useMeshStatus, useMyDevices } from '../lib/api/me';
import { keyHolders, meshOff, mePhase } from '../lib/me-model';
import { AdvancedFold } from './me/AdvancedFold';
import { DevicesCard, RenameDialog, RevokeDialog } from './me/DevicesCard';
import { LinkDialog } from './me/LinkDialog';
import { PersonCard, RecoveryCard, RecoveryDialog } from './me/Person';
import { ProfileCard } from './me/ProfileCard';
import { WakeCard } from './me/WakeCard';
import { MyDevicesCard } from './me/MyDevicesCard';
import { CopiesCard } from './me/CopiesCard';
import { EnrollingView, LostView, MeshOffNote, StartView } from './me/Start';
import { UpdateResults } from '../components/devices/UpdateAll';

/**
 * Tú (docs/me-page.md): who the person is in the mesh, which devices are theirs, linking and revoking
 * one, the recovery file and what of their configuration follows them. One page with its sections
 * (decision 1.1 A). The confirmation of a signature with the person key is the shell's
 * (`SignatureHost`), since a signature asked anywhere waits for it.
 */
export function Me() {
  const { t } = useTranslation('me');
  const status = useMeshStatus();
  if (status.isLoading) {
    return (
      <div className="stack me-page">
        <PageHeader title={t('title')} />
        <Skeleton rows={6} height={20} />
      </div>
    );
  }
  if (status.error) {
    return (
      <div className="stack me-page">
        <PageHeader title={t('title')} />
        <ErrorBox error={status.error} />
      </div>
    );
  }
  return <MeView status={status.data} />;
}

/** The page from the mesh's status, one screen per phase */
export function MeView({ status }: { status: MeshStatus | undefined }) {
  const { t } = useTranslation('me');
  const [recoveryAsked, setRecoveryAsked] = useState(false);
  const phase = mePhase(status);
  // While the mesh is off its actions show, disabled, so the page says what is missing (decision X5 B)
  const header = (
    <PageHeader
      title={t('title')}
      subtitle={t('subtitle')}
      actions={
        phase === 'off' ? (
          <button type="button" className="btn" disabled data-testid="me-link-open-off">
            <Plus {...ICON_SM} /> {t('link.open')}
          </button>
        ) : undefined
      }
    />
  );

  if (phase === 'enrolled' && status?.identity) return <EnrolledView identity={status.identity} recoveryAsked={recoveryAsked} onRecoveryDone={() => setRecoveryAsked(false)} />;

  let body;
  switch (phase) {
    case 'off': {
      const off = meshOff(status);
      body = off ? <MeshOffNote off={off} message={status?.unavailable?.message ?? null} /> : null;
      break;
    }
    case 'loading':
    case 'starting':
      body = (
        <div className="stack" role="status">
          <p className="small muted">{t('starting')}</p>
          <Skeleton rows={4} height={18} />
        </div>
      );
      break;
    case 'keys-missing':
      body = (
        <>
          <LostView kind="keys-missing" />
          <StartView onCreated={() => setRecoveryAsked(true)} />
        </>
      );
      break;
    case 'revoked':
      body = <LostView kind="revoked" />;
      break;
    case 'enrolling':
      body = status?.identity ? <EnrollingView identity={status.identity} /> : null;
      break;
    default:
      body = <StartView onCreated={() => setRecoveryAsked(true)} />;
  }
  return (
    <div className="stack me-page" data-testid="me-page" data-phase={phase}>
      {header}
      {body}
      <AdvancedFold />
    </div>
  );
}

type Open = { kind: 'link'; device?: string } | { kind: 'rename'; device: MeshDevice } | { kind: 'revoke'; device: MeshDevice } | { kind: 'recovery' } | null;

/** The page of an enrolled device: Dispositivos and Lo que te sigue, then who the person is and Recuperación */
function EnrolledView({ identity, recoveryAsked, onRecoveryDone }: { identity: MeshIdentity; recoveryAsked: boolean; onRecoveryDone: () => void }) {
  const { t } = useTranslation('me');
  const canManage = identity.holdsPersonKey;
  const devices = useMeshDevices(true);
  const mine = useMyDevices(true);
  const pending = useEnrolPending(canManage);
  // Without the profile key the profile cannot be read here: the card says so without asking
  const profile = useMeshProfile(identity.holdsProfileKey);
  const [open, setOpen] = useState<Open>(null);
  // Right after the person was created, the recovery file is asked for once (decision 1.5 A)
  useEffect(() => {
    if (recoveryAsked && canManage) setOpen((now) => now ?? { kind: 'recovery' });
  }, [recoveryAsked, canManage]);
  const close = () => {
    if (open?.kind === 'recovery') onRecoveryDone();
    setOpen(null);
  };
  const thisDevice = identity.deviceName ?? '';
  const list = devices.data?.devices;

  return (
    <div className="stack me-page" data-testid="me-page" data-phase="enrolled">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canManage ? (
            <button type="button" className="btn btn-primary" onClick={() => setOpen({ kind: 'link' })} data-testid="me-link-open">
              <Plus {...ICON_SM} /> {t('link.open')}
            </button>
          ) : undefined
        }
      />
      <div className="me-layout">
        <div className="me-column me-column-main">
          {/* What Update all my devices did, until the person closes it (decision 4.3 A) */}
          <UpdateResults />
          <DevicesCard
            devices={list}
            devicesError={devices.error}
            mine={mine.data}
            waiting={open?.kind === 'link' ? [] : (pending.data ?? [])}
            canManage={canManage}
            actions={{ onRename: (device) => setOpen({ kind: 'rename', device }), onRevoke: (device) => setOpen({ kind: 'revoke', device }) }}
            onApprove={(device) => setOpen({ kind: 'link', device })}
          />
          <CopiesCard />
          <ProfileCard profile={profile.data} error={profile.error} noKey={!identity.holdsProfileKey} thisDevice={thisDevice} />
          <WakeCard />
          <MyDevicesCard />
        </div>
        <div className="me-column me-column-side">
          <PersonCard identity={identity} holders={keyHolders(list ?? [])} />
          <RecoveryCard canExport={canManage} onCreate={() => setOpen({ kind: 'recovery' })} />
        </div>
      </div>
      <AdvancedFold />
      {open?.kind === 'link' && <LinkDialog qr={identity.qr} thisDevice={thisDevice} profile={profile.data?.items} device={open.device ?? null} onClose={close} />}
      {open?.kind === 'rename' && <RenameDialog device={open.device} onClose={close} />}
      {open?.kind === 'revoke' && <RevokeDialog device={open.device} onClose={close} />}
      {open?.kind === 'recovery' && <RecoveryDialog onClose={close} />}
    </div>
  );
}
