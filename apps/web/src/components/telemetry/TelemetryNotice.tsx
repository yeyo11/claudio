import { Info } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { noticeDue, useTelemetry, useUpdateTelemetry } from '../../lib/api/telemetry';
import { useHubOnlyHidden } from '../../lib/server-scope';
import { settingsHref } from '../../pages/config/settingsGroups';
import { ConsentSwitches, LockedNote } from './Consent';

/** Answered on this page load: a server that cannot store it (read-only) must not ask on every visit to Home */
let answered = false;

/**
 * The one-time card of an installation that predates telemetry: the setup assistant never comes back
 * for it, so Home says what is sent, asks about usage counts with the switch off, and offers the way
 * out. Any of the three answers marks the notice as seen.
 */
export function TelemetryNotice() {
  const { t } = useTranslation('telemetry');
  const elsewhere = useHubOnlyHidden('/settings/general#privacy');
  const { data: state } = useTelemetry();
  const update = useUpdateTelemetry();
  const toast = useToast();
  const [, setAnswered] = useState(answered);

  if (elsewhere || answered || !state || !noticeDue(state)) return null;

  const close = () => {
    answered = true;
    setAnswered(true);
    // The card takes its buttons with it: focus goes on to the page, never to the body
    document.getElementById('main')?.focus();
  };
  const seen = () => {
    close();
    update.mutate({ noticeSeen: true });
  };
  const turnOff = async () => {
    try {
      await update.mutateAsync({ level: 'off', noticeSeen: true });
      close();
      toast.success(t('notice.offDone'));
    } catch (error) {
      toast.error(t('saveFailed'), error);
    }
  };

  return (
    <section className="alert alert-info telemetry-notice" aria-labelledby="telemetry-notice-title">
      <Info className="alert-icon" {...ICON_SM} aria-hidden />
      <div className="alert-body telemetry-notice-body">
        <h2 id="telemetry-notice-title" className="telemetry-notice-title">
          {t('notice.title')}
        </h2>
        <p>{t('ask.body')}</p>
        <LockedNote state={state} />
        <ConsentSwitches state={state} errors={false} busy={update.isPending} onChange={(level) => update.mutate({ level }, { onError: (error) => toast.error(t('saveFailed'), error) })} />
        <div className="telemetry-notice-actions">
          {state.forcedBy === undefined && (
            <button type="button" className="btn btn-quiet btn-small" data-action="telemetry-off" disabled={update.isPending} onClick={() => void turnOff()}>
              {t('notice.turnOff')}
            </button>
          )}
          <Link className="btn btn-quiet btn-small" data-action="telemetry-what" to={settingsHref('general', { detail: 'telemetry' })} onClick={seen}>
            {t('whatWeSend')}
          </Link>
          <button type="button" className="btn btn-small" data-action="telemetry-seen" onClick={seen}>
            {t('notice.gotIt')}
          </button>
        </div>
      </div>
    </section>
  );
}
