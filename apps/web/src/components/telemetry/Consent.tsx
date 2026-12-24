import type { TelemetryForce, TelemetryState } from '@claudio/shared';
import { Trans, useTranslation } from 'react-i18next';
import { Switch } from '@claudio/ui/components/controls/Toggle';
import { errorsOn, levelFor, usageOn } from '../../lib/api/telemetry';

/*
 * The pieces every place that asks about telemetry shares: why a choice is held, and the two
 * switches of the first-run notice and the setup assistant.
 */

const LOCKED_KEY = { env: 'locked.env', 'do-not-track': 'locked.doNotTrack', ci: 'locked.ci', 'no-dsn': 'locked.noDsn' } as const satisfies Record<TelemetryForce, string>;

/** Why the level cannot be changed here, naming the variable that decided. Nothing when the person decides */
export function LockedNote({ state }: { state: TelemetryState }) {
  const { t } = useTranslation('telemetry');
  if (!state.forcedBy) return null;
  return (
    <p className="small muted telemetry-locked">
      <Trans t={t} i18nKey={LOCKED_KEY[state.forcedBy]} values={{ variable: state.variable ?? 'CLAUDIO_TELEMETRY' }} components={{ mono: <span className="mono" /> }} />
    </p>
  );
}

/** Error reports and usage counts, each with what it sends under its name */
export function ConsentSwitches({ state, busy, onChange, errors = true }: { state: TelemetryState; busy: boolean; onChange: (level: TelemetryState['level']) => void; errors?: boolean }) {
  const { t } = useTranslation('telemetry');
  const held = state.forcedBy !== undefined;
  const on = errorsOn(state.level);
  const usage = usageOn(state.level);
  // Ignored while a save is on its way, not disabled: a disabled switch drops the keyboard's focus
  const change = (level: TelemetryState['level']) => {
    if (!busy) onChange(level);
  };
  return (
    <div className="telemetry-switches">
      {errors && (
        <div className="telemetry-switch" data-consent="errors">
          <Switch checked={on} disabled={held} onChange={(next) => change(levelFor(next, usage))}>
            <span className="telemetry-switch-text">
              <span className="telemetry-switch-name">{t('errors.title')}</span>
              <span className="small muted">{t('errors.hint')}</span>
            </span>
          </Switch>
        </div>
      )}
      <div className="telemetry-switch" data-consent="usage">
        <Switch checked={usage} disabled={held || !on} onChange={(next) => change(levelFor(on, next))}>
          <span className="telemetry-switch-text">
            <span className="telemetry-switch-name">{t('usage.title')}</span>
            <span className="small muted">{t(on || held ? 'usage.hint' : 'usage.needsErrors')}</span>
          </span>
        </Switch>
      </div>
    </div>
  );
}
