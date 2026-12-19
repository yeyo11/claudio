import type { MeshIdentity } from '@claudio/shared';
import { useMutation } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { CopyButton, ErrorBox, Field } from '@claudio/ui/components/ui';
import { formatList } from '@claudio/ui/lib/format';
import { meApi } from '../../lib/api/me';
import { WaitLabel, waitStates } from './WaitLabel';
import { meErrorWords } from './words';

/** The person id as the page shows it: its start, enough to tell two apart, in mono since it is a key */
export const shortPerson = (person: string): string => person.slice(0, 8);

/** Who the person is, and whether this device holds their key (and, if not, which devices do) */
export function PersonCard({ identity, holders }: { identity: MeshIdentity; holders: string[] }) {
  const { t } = useTranslation('me');
  const { t: tSharing } = useTranslation('sharing');
  const person = identity.person ?? '';
  const name = identity.personName ?? '';
  return (
    <section className="card me-card me-person" aria-label={t('person.label')} data-testid="me-person">
      <div className="me-person-head">
        <PersonMark person={person} name={name} size={40} me />
        <span className="me-person-who">
          <span className="me-person-name">{name}</span>
          <span className="me-person-id-row">
            <Tooltip content={person}>
              <span className="mono small muted me-person-id" tabIndex={0}>
                {shortPerson(person)}
              </span>
            </Tooltip>
            {/* What someone who shares a project with this person needs (decision 8.2 C): the whole id */}
            {person && <CopyButton text={person} label={tSharing('personId.copy')} className="me-person-id-copy" />}
          </span>
        </span>
      </div>
      {identity.holdsPersonKey ? (
        <p className="me-word" data-testid="me-holds-key">
          <KeyRound {...ICON_SM} />
          {t('person.holdsKey')}
        </p>
      ) : (
        <p className="small muted" data-testid="me-no-key">
          {holders.length > 0 ? t('person.keyElsewhere', { devices: formatList(holders) }) : t('person.keyNowhere')}
        </p>
      )}
    </section>
  );
}

/** Recuperación: the recovery file, the way back when every device is lost */
export function RecoveryCard({ canExport, onCreate }: { canExport: boolean; onCreate: () => void }) {
  const { t } = useTranslation('me');
  return (
    <section className="card me-card me-recovery" aria-labelledby="me-recovery-title" data-testid="me-recovery">
      <div className="card-head">
        <h2 id="me-recovery-title">{t('recovery.title')}</h2>
      </div>
      <p className="small muted me-card-note">{t('recovery.body')}</p>
      {canExport ? (
        <div className="me-card-actions">
          <button type="button" className="btn btn-small" onClick={onCreate} data-testid="me-recovery-create">
            {t('recovery.create')}
          </button>
        </div>
      ) : (
        <p className="small muted me-card-note">{t('recovery.needsKey')}</p>
      )}
    </section>
  );
}

/** Hands the file to the browser as a download: Claudio keeps no copy */
function download(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'claudio-recovery.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const MIN_PASSPHRASE = 12;

/**
 * "Guarda tu archivo de recuperación" (decision 1.5 A): asked right after the person was created, and
 * from the Recovery card. The passphrase seals the file; the file is downloaded and never kept. The
 * export waits for the person's confirmation of the signature, since the file carries the key.
 */
export function RecoveryDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('me');
  const toast = useToast();
  const [passphrase, setPassphrase] = useState('');
  const make = useMutation({
    mutationFn: () => meApi.recoveryFile(passphrase),
    onSuccess: (file) => {
      download(file);
      toast.success(t('recovery.done'));
      onClose();
    },
  });
  const ready = [...passphrase].length >= MIN_PASSPHRASE;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) make.mutate();
  };
  return (
    <Dialog
      title={t('recovery.dialogTitle')}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} data-testid="me-recovery-later">
            {t('recovery.later')}
          </button>
          <button type="submit" form="me-recovery-form" className="btn btn-primary me-submit" disabled={!ready || make.isPending} data-testid="me-recovery-download" {...waitStates(make.isPending)}>
            <WaitLabel label={t('recovery.download')} />
          </button>
        </>
      }
    >
      <form id="me-recovery-form" className="stack" onSubmit={submit} data-testid="me-recovery-dialog">
        <p>{t('recovery.why')}</p>
        <Field label={t('recovery.passphrase')} hint={t('recovery.passphraseHint', { n: MIN_PASSPHRASE })}>
          <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="new-password" data-autofocus data-testid="me-recovery-passphrase" />
        </Field>
        {make.error ? <ErrorBox error={make.error} title={meErrorWords(t, make.error) ?? t('recovery.failed')} /> : null}
      </form>
    </Dialog>
  );
}
