import type { TelemetryState } from '@claudio/shared';
import { Activity } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { useUpdateTelemetry } from '../../lib/api/telemetry';
import { ConsentSwitches, LockedNote } from './Consent';
import { WhatIsSent } from './WhatIsSent';

/**
 * The setup assistant's telemetry card, on its first step: what is sent and what never is, and the
 * two switches, usage off. "What we send" opens here, because the app's own page of it is behind the
 * assistant.
 */
export function SetupTelemetry({ state }: { state: TelemetryState }) {
  const { t } = useTranslation('telemetry');
  const update = useUpdateTelemetry();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  return (
    <section className="card telemetry-ask" aria-labelledby="setup-telemetry-title">
      <div className="setup-card-head">
        <Activity {...ICON} className="muted" aria-hidden />
        <h2 id="setup-telemetry-title" className="grow">
          {t('ask.title')}
        </h2>
      </div>
      {/* The assistant's foot names another tab of Settings, so the card says where these two live */}
      <p className="small muted">
        {t('ask.body')} {t('ask.where')}
      </p>
      <LockedNote state={state} />
      <ConsentSwitches state={state} busy={update.isPending} onChange={(level) => update.mutate({ level }, { onError: (error) => toast.error(t('saveFailed'), error) })} />
      <button type="button" className="link-btn small telemetry-ask-more" onClick={() => setOpen(true)}>
        {t('whatWeSend')}
      </button>
      {open && (
        <Dialog title={t('whatWeSend')} onClose={() => setOpen(false)}>
          <WhatIsSent inDialog />
        </Dialog>
      )}
    </section>
  );
}
