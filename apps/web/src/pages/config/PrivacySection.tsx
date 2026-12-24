import { useTranslation } from 'react-i18next';
import { keys } from '../../api';
import { Switch } from '@claudio/ui/components/controls';
import { useConfirm } from '@claudio/ui/components/Dialog';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { LockedNote } from '../../components/telemetry/Consent';
import { errorsOn, levelFor, TELEMETRY_KEY, usageOn, useRegenerateInstallId, useTelemetry, useUpdateTelemetry } from '../../lib/api/telemetry';
import { SettingsDetailRow } from './groups/Section';
import { PrefRow, PrefRows } from './PrefRow';
import { ServerSettingChange } from './SettingChange';
import { settingsHref } from './settingsGroups';

/**
 * Settings → General → Diagnostics and usage (docs/plans/telemetry.md): the two switches over this
 * installation's one level, the id on its error reports and the way to what was sent. A level the
 * machine decided shows held, with why.
 */
export function PrivacySection() {
  const { t } = useTranslation(['telemetry', 'config']);
  const { data: state, error, isLoading } = useTelemetry();
  const update = useUpdateTelemetry();
  const regenerate = useRegenerateInstallId();
  const confirm = useConfirm();
  const toast = useToast();

  if (!state) {
    return (
      <>
        <ErrorBox error={error} />
        {isLoading && <Skeleton rows={4} />}
      </>
    );
  }

  const errors = errorsOn(state.level);
  const usage = usageOn(state.level);
  const held = state.forcedBy !== undefined;
  // Ignored while a save is on its way, not disabled: a disabled switch drops the keyboard's focus
  const save = (level: typeof state.level) => {
    if (!update.isPending) update.mutate({ level }, { onError: (err) => toast.error(t('telemetry:saveFailed'), err) });
  };
  // A held level has nothing a Reset could change: the stored value waits behind the machine's
  const reset = (id: 'privacy.errors' | 'privacy.usage', label: string) =>
    state.forcedBy === undefined ? <ServerSettingChange id={id} label={label} invalidate={[TELEMETRY_KEY, keys.appSettings]} /> : undefined;

  const renew = async () => {
    // Not disabled while it runs: the dialog hands focus back to this button, and a disabled one drops it
    if (regenerate.isPending) return;
    const ok = await confirm({
      title: t('telemetry:installId.confirmTitle'),
      body: t('telemetry:installId.confirmBody'),
      confirmLabel: t('telemetry:installId.regenerate'),
    });
    if (!ok) return;
    regenerate.mutate(undefined, {
      onSuccess: () => toast.success(t('telemetry:installId.done')),
      onError: (err) => toast.error(t('telemetry:installId.failed'), err),
    });
  };

  return (
    <PrefRows>
      <LockedNote state={state} />
      <PrefRow id="privacy-errors" setting="privacy.errors" title={t('telemetry:errors.title')} hint={t('telemetry:errors.hint')} change={reset('privacy.errors', t('telemetry:errors.title'))}>
        <Switch aria-label={t('telemetry:errors.title')} checked={errors} disabled={held} onChange={(on) => save(levelFor(on, usage))} />
      </PrefRow>
      <PrefRow id="privacy-usage" setting="privacy.usage" title={t('telemetry:usage.title')} hint={t(errors || held ? 'telemetry:usage.hint' : 'telemetry:usage.needsErrors')} change={reset('privacy.usage', t('telemetry:usage.title'))}>
        <Switch aria-label={t('telemetry:usage.title')} checked={usage} disabled={held || !errors} onChange={(on) => save(levelFor(errors, on))} />
      </PrefRow>
      <PrefRow
        id="privacy-install-id"
        setting="privacy.install-id"
        title={t('telemetry:installId.title')}
        hint={state.installId ? <span className="mono telemetry-install-id">{state.installId}</span> : t('telemetry:installId.none')}
      >
        {state.installId && (
          <button type="button" className="btn btn-small" onClick={() => void renew()}>
            {t('telemetry:installId.regenerate')}
          </button>
        )}
      </PrefRow>
      <SettingsDetailRow to={settingsHref('general', { detail: 'telemetry' })} label={t('telemetry:whatWeSend')} />
    </PrefRows>
  );
}
