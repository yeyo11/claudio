import type { MeshIdentity } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleSlash, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { Empty, ErrorBox, Field } from '@claudio/ui/components/ui';
import { meApi, meKeys } from '../../lib/api/me';
import { canCheckAgain, cleanDigits, type MeshOff } from '../../lib/me-model';
import { MIN_PASSPHRASE } from './Person';
import { meErrorWords } from './words';

/**
 * No person on this device yet (a system state, so the page's one illustration): create the person
 * here, or join the person of another Claudio by the code it shows, or come back from a recovery file.
 */
export function StartView({ onCreated }: { onCreated: () => void }) {
  const { t } = useTranslation('me');
  const [open, setOpen] = useState<'create' | 'join' | 'recover' | null>(null);
  return (
    <>
      <Empty
        illustration="machines"
        size="lg"
        title={t('start.title')}
        action={
          <div className="me-start-actions">
            <button type="button" className="btn btn-primary" onClick={() => setOpen('create')} data-testid="me-create">
              {t('start.create')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen('join')} data-testid="me-join">
              {t('start.join')}
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setOpen('recover')} data-testid="me-recover">
              {t('start.recover')}
            </button>
          </div>
        }
      >
        <span className="me-start-text">{t('start.body')}</span>
      </Empty>
      {open === 'create' && (
        <CreateDialog
          onClose={() => setOpen(null)}
          onCreated={() => {
            setOpen(null);
            onCreated();
          }}
        />
      )}
      {open === 'join' && <JoinDialog onClose={() => setOpen(null)} />}
      {open === 'recover' && <RecoverDialog onClose={() => setOpen(null)} />}
    </>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useTranslation('me');
  const queryClient = useQueryClient();
  const [personName, setPersonName] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const create = useMutation({
    mutationFn: () => meApi.createPerson({ personName: personName.trim(), deviceName: deviceName.trim() }),
    onSuccess: (status) => {
      queryClient.setQueryData(meKeys.status, status);
      void queryClient.invalidateQueries({ queryKey: meKeys.all });
      onCreated();
    },
  });
  const ready = personName.trim() !== '' && deviceName.trim() !== '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) create.mutate();
  };
  return (
    <Dialog
      title={t('create.title')}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('cancel')}
          </button>
          <button type="submit" form="me-create-form" className="btn btn-primary me-submit" disabled={!ready || create.isPending} data-testid="me-create-submit">
            {t('create.confirm')}
          </button>
        </>
      }
    >
      <form id="me-create-form" className="stack" onSubmit={submit}>
        <p className="muted">{t('create.body')}</p>
        <Field label={t('create.personName')}>
          <input value={personName} onChange={(e) => setPersonName(e.target.value)} maxLength={64} autoComplete="name" data-autofocus data-testid="me-create-person" />
        </Field>
        <Field label={t('create.deviceName')} hint={t('create.deviceHint')}>
          <input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={64} data-testid="me-create-device" />
        </Field>
        {create.error ? <ErrorBox error={create.error} title={meErrorWords(t, create.error) ?? t('create.failed')} /> : null}
      </form>
    </Dialog>
  );
}

/** On the new device: the code another of the person's Claudios showed, pasted, and this device's name */
function JoinDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('me');
  const queryClient = useQueryClient();
  const [qr, setQr] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const join = useMutation({
    mutationFn: () => meApi.enrolStart({ qr: qr.trim(), deviceName: deviceName.trim() }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: meKeys.status });
      onClose();
    },
  });
  const ready = qr.trim() !== '' && deviceName.trim() !== '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) join.mutate();
  };
  return (
    <Dialog
      title={t('join.title')}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('cancel')}
          </button>
          <button type="submit" form="me-join-form" className="btn btn-primary me-submit" disabled={!ready || join.isPending} data-testid="me-join-submit">
            {t('join.confirm')}
          </button>
        </>
      }
    >
      <form id="me-join-form" className="stack" onSubmit={submit}>
        <Field label={t('join.deviceName')}>
          <input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={64} data-autofocus data-testid="me-join-device" />
        </Field>
        <Field label={t('join.code')} hint={t('join.codeHint')}>
          <textarea className="mono me-join-code" value={qr} onChange={(e) => setQr(e.target.value)} rows={3} spellCheck={false} autoComplete="off" data-testid="me-join-code" />
        </Field>
        {join.error ? <ErrorBox error={join.error} title={meErrorWords(t, join.error) ?? t('join.failed')} /> : null}
      </form>
    </Dialog>
  );
}

/** Back from the recovery file, on a device with no person: the file, its passphrase and this device's name */
function RecoverDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('me');
  const queryClient = useQueryClient();
  const toast = useToast();
  const [file, setFile] = useState('');
  const [fileName, setFileName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const recover = useMutation({
    mutationFn: () => meApi.recover({ file, passphrase, deviceName: deviceName.trim() }),
    onSuccess: (status) => {
      queryClient.setQueryData(meKeys.status, status);
      void queryClient.invalidateQueries({ queryKey: meKeys.all });
      toast.success(t('recover.done'));
      onClose();
    },
  });
  const ready = file !== '' && [...passphrase].length >= MIN_PASSPHRASE && deviceName.trim() !== '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) recover.mutate();
  };
  return (
    <Dialog
      title={t('recover.title')}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('cancel')}
          </button>
          <button type="submit" form="me-recover-form" className="btn btn-primary me-submit" disabled={!ready || recover.isPending} data-testid="me-recover-submit">
            {t('recover.confirm')}
          </button>
        </>
      }
    >
      <form id="me-recover-form" className="stack" onSubmit={submit}>
        <Field label={t('recover.file')} hint={fileName || t('recover.fileHint')}>
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => {
              const picked = e.target.files?.[0];
              if (!picked) return;
              setFileName(picked.name);
              void picked.text().then(setFile);
            }}
            data-testid="me-recover-file"
          />
        </Field>
        <Field label={t('recovery.passphrase')}>
          <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="current-password" data-testid="me-recover-passphrase" />
        </Field>
        <Field label={t('join.deviceName')}>
          <input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={64} data-testid="me-recover-device" />
        </Field>
        {recover.error ? <ErrorBox error={recover.error} title={meErrorWords(t, recover.error) ?? t('recover.failed')} /> : null}
      </form>
    </Dialog>
  );
}

/** On the new device, while the other one approves: the code to type there, large, and the wait */
export function EnrollingView({ identity }: { identity: MeshIdentity }) {
  const { t } = useTranslation('me');
  const enrol = identity.enrol;
  if (enrol.state === 'failed') {
    return (
      <div className="alert alert-bad" role="alert" data-testid="me-enrol-failed">
        <TriangleAlert {...ICON} className="alert-icon" />
        <div className="alert-body">
          <strong>{t('enrolling.failed')}</strong>
          <div>{enrol.reason}</div>
        </div>
      </div>
    );
  }
  const code = enrol.state === 'waiting' ? cleanDigits(enrol.code) : '';
  return (
    <section className="card me-card me-enrolling" data-testid="me-enrolling">
      <p>{t('enrolling.body')}</p>
      <code className="mono me-code-big" aria-label={t('enrolling.codeLabel', { code: code.split('').join(' ') })}>
        <span>{code.slice(0, 3)}</span>
        <span>{code.slice(3)}</span>
      </code>
      <p className="small muted">{t('enrolling.waiting')}</p>
    </section>
  );
}

/** The mesh does not run here (decision X5 B): why, in words, and what to do about it */
export function MeshOffNote({ off, message }: { off: MeshOff; message: string | null }) {
  const { t } = useTranslation('me');
  const queryClient = useQueryClient();
  const again = useMutation({
    mutationFn: () => meApi.checkAgain(),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: meKeys.status }),
  });
  return (
    <div className="alert alert-warn me-off" role="status" data-testid="me-off" data-reason={off}>
      <CircleSlash {...ICON} className="alert-icon" />
      <div className="alert-body stack">
        <strong>{t('off.title')}</strong>
        <div>
          <Trans t={t} i18nKey={`off.reason.${off}`} components={{ mono: <span className="mono" /> }} />
        </div>
        <div className="muted">{t(`off.remedy.${off}`)}</div>
        {/* The daemon's own words add what went wrong only where the reason alone does not say it */}
        {message && (off === 'kept-dying' || off === 'unsafe-socket-dir') && <div className="small muted">{message}</div>}
        {canCheckAgain(off) && (
          <div>
            <button type="button" className="btn btn-small" onClick={() => again.mutate()} disabled={again.isPending} data-testid="me-check-again">
              {t('off.checkAgain')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** This device's keys are not in its vault, or it was revoked: it cannot come back as itself */
export function LostView({ kind }: { kind: 'keys-missing' | 'revoked' }) {
  const { t } = useTranslation('me');
  return (
    <div className="alert alert-bad" role="alert" data-testid={`me-${kind}`}>
      <ShieldAlert {...ICON} className="alert-icon" />
      <div className="alert-body">
        <strong>{t(`lost.${kind}.title`)}</strong>
        <div>{t(`lost.${kind}.body`)}</div>
      </div>
    </div>
  );
}
