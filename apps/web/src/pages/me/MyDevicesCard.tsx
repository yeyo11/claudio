import type { MyDevicesLimits, MyDevicesRetention, MyDevicesSettings, OwnDevicesWakePolicy, UpdateMyDevicesSettingsRequest, UpdateOwnDevicesWakePolicyRequest } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { NumberInput } from '@claudio/ui/components/controls/NumberInput';
import { Switch } from '@claudio/ui/components/controls/Toggle';
import { useConfirm } from '@claudio/ui/components/Dialog';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { myDevicesSettingsApi, myDevicesSettingsKeys, useMyDevicesSettings, useOwnDevicesWake } from '../../lib/api/my-devices-settings';

/*
 * The My devices card on the Tú page (plan §6.3, docs/my-devices-channel.md): the settings of the
 * private space between the person's own devices, on this device. Waking between them is on by default;
 * every limit is off, a switch that reveals its number, filled with the suggestion when it is turned on.
 * The copy states the owner's rule: no limit is on unless the person turns it on. Each change saves at
 * once, as a switch does; a retention that drops history asks first and says what it drops.
 */

const MINUTE_MS = 60_000;

/** What each optional limit fills in when switched on (plan §4.5) */
export const SUGGESTED = {
  dailyCap: 50,
  intervalMinutes: 2,
  maxAgeDays: 30,
  maxOpsPerScope: 20_000,
  maxScopes: 256,
  postsPerHour: 120,
  messagesPerHour: 60,
  topicClaims: 256,
} as const;

export type RetentionKey = keyof MyDevicesRetention;
export type LimitKey = keyof MyDevicesLimits;

/** The number a limit shows: its stored value, or the suggestion while it is off */
export const shownValue = (stored: number | null, suggested: number): number => stored ?? suggested;

/** What a switch saves: the number shown when it goes on, null when it goes off */
export const switchValue = (on: boolean, shown: number | undefined, suggested: number): number | null => (on ? (shown ?? suggested) : null);

/** The body of `PUT /me/my-devices/settings` for one retention or limit */
export function settingsChange(group: 'retention', key: RetentionKey, value: number | null): UpdateMyDevicesSettingsRequest;
export function settingsChange(group: 'limits', key: LimitKey, value: number | null): UpdateMyDevicesSettingsRequest;
export function settingsChange(group: 'retention' | 'limits', key: string, value: number | null): UpdateMyDevicesSettingsRequest {
  return { [group]: { [key]: value } };
}

/** The body of `PUT /me/my-devices/wake` for the interval in minutes, stored in milliseconds */
export const intervalChange = (minutes: number | null): UpdateOwnDevicesWakePolicyRequest => ({ minIntervalMs: minutes === null ? null : minutes * MINUTE_MS });

/** Whether every limit and retention is off: "Guardar todo" is what the history says then */
export const keepsEverything = (settings: MyDevicesSettings): boolean => Object.values(settings.retention).every((v) => v === null);

/**
 * What turning a retention on drops, said before it applies: how many ops this device would delete now,
 * as the daemon's dry run counted them (`POST /me/my-devices/settings/preview`), when it answered; what
 * goes, in every repository on this device; and that the other devices keep their copy.
 */
export function retentionNotice(t: TFunction<'me'>, key: RetentionKey, value: number, wouldDrop?: number | null): string {
  const n = formatNumber(value);
  const what = key === 'maxAgeDays' ? t('myDevices.history.dropAge', { n }) : key === 'maxOpsPerScope' ? t('myDevices.history.dropOps', { n }) : t('myDevices.history.dropScopes', { n });
  const count = wouldDrop === undefined || wouldDrop === null || wouldDrop === 0 ? null : t('myDevices.history.dropsCount', { count: wouldDrop, n: formatNumber(wouldDrop) });
  return [count, what, t('myDevices.history.othersKeep')].filter((part): part is string => part !== null).join(' ');
}

/**
 * The waking budgets' rows, which apply only while waking is on. Switched off on this card, they are
 * hidden but keep their room until the card is left (`kept`): the card would otherwise shrink under the
 * pointer, and at the foot of a scrolled page the switch the person just pressed would move from under
 * it. Found off when the card is drawn, they take no room (`gone`).
 */
export function wakeRows(mode: OwnDevicesWakePolicy['mode'], switchedOffHere: boolean): 'shown' | 'kept' | 'gone' {
  if (mode === 'wake') return 'shown';
  return switchedOffHere ? 'kept' : 'gone';
}

/** Whether turning a retention on asks first: not when the daemon's dry run counted nothing to delete */
export const retentionAsks = (wouldDrop: number | null): boolean => wouldDrop !== 0;

/** Whether saving this retention can drop something now: it goes on, or it tightens */
export const retentionDrops = (before: number | null, after: number | null): boolean => after !== null && (before === null || after < before);

/**
 * The number a limit row shows: the draft while the row is being edited or its save is in flight
 * (`undefined` for an emptied field), else what is stored. `null` means not edited: a draft that
 * outlived its save would show a retention refused at the confirmation, or a save that failed, or one
 * another device replaced, as if it were in force.
 */
export const rowShown = (draft: number | undefined | null, stored: number | null, suggested: number): number | undefined => (draft === null ? shownValue(stored, suggested) : draft);

/**
 * Leaving an edited row: what to save (null for nothing) and the draft. A number that saves stays on
 * screen until its save settles (`rowSettled`): no save writes the cache before the server answers, and a
 * retention first counts what it drops and may ask, so dropping it here showed the old number all along,
 * as if the edit were undone. A row with nothing to save drops its draft at once.
 */
export function rowLeft(draft: number | undefined | null, stored: number | null, suggested: number): { save: number | null; draft: number | null } {
  if (draft === null) return { save: null, draft: null };
  const next = draft ?? suggested;
  return next === stored ? { save: null, draft: null } : { save: next, draft: next };
}

/**
 * A row's draft once its save settled (saved, refused at the confirmation, or failed): dropped, so the row
 * reads what is in force, unless the person typed something else while it was saving
 */
export const rowSettled = (draft: number | undefined | null, saved: number): number | undefined | null => (draft === saved ? null : draft);

/** One optional limit: a switch with its words, and its number beside it, whose room is kept while off. Saves at once */
export function LimitRow({
  label,
  hint,
  numberLabel,
  stored,
  suggested,
  min = 1,
  max,
  onSave,
  testid,
}: {
  /** Its words; a function of the number shown when the label names it ("Keep 30 days") */
  label: string | ((n: number) => string);
  /** What happens once the limit is reached, in one line */
  hint: string;
  numberLabel: string;
  stored: number | null;
  suggested: number;
  min?: number;
  max: number;
  /** Settles when the save does, however it ends (saved, refused at a confirmation, failed) */
  onSave: (value: number | null) => Promise<unknown>;
  testid: string;
}) {
  const [draft, setDraft] = useState<number | undefined | null>(null);
  const shown = rowShown(draft, stored, suggested);
  const on = stored !== null;
  return (
    <div
      className="me-wake-row me-md-row"
      data-testid={testid}
      data-on={on || undefined}
      // A typed number saves when focus leaves the row, not at every key
      onBlur={(event) => {
        if (!on || event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        const left = rowLeft(draft, stored, suggested);
        setDraft(left.draft);
        const saving = left.save;
        if (saving === null) return;
        const settle = () => setDraft((current) => rowSettled(current, saving));
        void onSave(saving).then(settle, settle);
      }}
    >
      <Switch className="check me-wake-switch" checked={on} onChange={(next) => void onSave(switchValue(next, shown, suggested)).catch(() => undefined)}>
        <span className="me-wake-text">
          <span>{typeof label === 'string' ? label : label(shown ?? suggested)}</span>
          <span className="small muted">{hint}</span>
        </span>
      </Switch>
      {/* Its room is kept while the limit is off, hidden and out of reach, so switching it on moves nothing */}
      <div className={on ? 'me-md-number' : 'me-md-number is-off'}>
        <NumberInput value={shown} onChange={setDraft} min={min} max={max} disabled={!on} aria-label={numberLabel} />
      </div>
    </div>
  );
}

function Waking({ wake }: { wake: OwnDevicesWakePolicy }) {
  const { t } = useTranslation('me');
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (body: UpdateOwnDevicesWakePolicyRequest) => myDevicesSettingsApi.setWake(body),
    onSuccess: (next) => client.setQueryData(myDevicesSettingsKeys.wake, next),
  });
  const minutes = wake.minIntervalMs === null ? null : Math.round(wake.minIntervalMs / MINUTE_MS);
  const [switchedOff, setSwitchedOff] = useState(false);
  const rows = wakeRows(wake.mode, switchedOff);
  return (
    <fieldset className="me-md-group" data-testid="me-my-devices-waking">
      <legend className="me-md-legend">{t('myDevices.waking.title')}</legend>
      <Switch className="check me-wake-switch" checked={wake.mode === 'wake'} onChange={(on) => {
          if (!on) setSwitchedOff(true);
          save.mutate({ mode: on ? 'wake' : 'off' });
        }}
      >
        <span className="me-wake-text" data-testid="me-my-devices-wake-mode" data-on={wake.mode === 'wake' || undefined}>
          <span>{t('myDevices.waking.mode')}</span>
          <span className="small muted">{t('myDevices.waking.modeHint')}</span>
        </span>
      </Switch>
      {rows !== 'gone' && (
        // Hidden, its room kept: not seen, not focusable, not read, and nothing below it moves
        <div className={rows === 'kept' ? 'me-md-rows is-off' : 'me-md-rows'} aria-hidden={rows === 'kept' || undefined} data-testid="me-my-devices-wake-budgets" data-rows={rows}>
          <LimitRow
            label={t('myDevices.waking.dailyCap')}
            hint={t('myDevices.waking.dailyCapHint')}
            numberLabel={t('myDevices.waking.dailyCapLabel')}
            stored={wake.dailyCap}
            suggested={SUGGESTED.dailyCap}
            max={100_000}
            onSave={(dailyCap) => save.mutateAsync({ dailyCap })}
            testid="me-my-devices-daily-cap"
          />
          <LimitRow
            label={t('myDevices.waking.interval')}
            hint={t('myDevices.waking.intervalHint')}
            numberLabel={t('myDevices.waking.intervalLabel')}
            stored={minutes}
            suggested={SUGGESTED.intervalMinutes}
            max={1440}
            onSave={(value) => save.mutateAsync(intervalChange(value))}
            testid="me-my-devices-interval"
          />
        </div>
      )}
      {save.error ? <ErrorBox error={t('myDevices.failedBody')} title={t('myDevices.failed')} /> : null}
    </fieldset>
  );
}

function Limits({ settings }: { settings: MyDevicesSettings }) {
  const { t } = useTranslation('me');
  const client = useQueryClient();
  const confirm = useConfirm();
  const save = useMutation({
    mutationFn: (body: UpdateMyDevicesSettingsRequest) => myDevicesSettingsApi.setSettings(body),
    onSuccess: (next) => client.setQueryData(myDevicesSettingsKeys.settings, next),
  });
  // Each settles when its save does, so the row keeps the typed number on screen until then
  const retention = (key: RetentionKey) => async (value: number | null): Promise<unknown> => {
    if (!retentionDrops(settings.retention[key], value) || value === null) return save.mutateAsync(settingsChange('retention', key, value));
    // The daemon counts what would go now; a preview that fails still lets the person decide on the sentence
    const wouldDrop = await myDevicesSettingsApi.preview(settingsChange('retention', key, value)).then((preview) => preview.wouldDrop, () => null);
    const ok = retentionAsks(wouldDrop) ? await confirm({ title: t('myDevices.history.confirmTitle'), body: retentionNotice(t, key, value, wouldDrop), confirmLabel: t('myDevices.history.confirm'), danger: true }) : true;
    return ok ? save.mutateAsync(settingsChange('retention', key, value)) : undefined;
  };
  const limit = (key: LimitKey) => (value: number | null) => save.mutateAsync(settingsChange('limits', key, value));
  const r = settings.retention;
  const everything = keepsEverything(settings);
  const l = settings.limits;
  return (
    <>
      <fieldset className="me-md-group" data-testid="me-my-devices-history">
        <legend className="me-md-legend">{t('myDevices.history.title')}</legend>
        {/* Always there, its words following the state; both sentences share one cell, so its height
            is the longer one's in either state and nothing below moves */}
        <p className="small muted me-md-everything" data-testid="me-my-devices-everything">
          <span className={everything ? undefined : 'is-off'}>{t('myDevices.history.everything')}</span>
          <span className={everything ? 'is-off' : undefined}>{t('myDevices.history.trimmed')}</span>
        </p>
        <LimitRow
          label={(n) => t('myDevices.history.maxAgeDays', { n: formatNumber(n) })}
          hint={t('myDevices.history.maxAgeDaysHint')}
          numberLabel={t('myDevices.history.maxAgeDaysLabel')}
          stored={r.maxAgeDays}
          suggested={SUGGESTED.maxAgeDays}
          max={36_500}
          onSave={retention('maxAgeDays')}
          testid="me-my-devices-max-age"
        />
        <LimitRow
          label={(n) => t('myDevices.history.maxOpsPerScope', { n: formatNumber(n) })}
          hint={t('myDevices.history.maxOpsPerScopeHint')}
          numberLabel={t('myDevices.history.maxOpsPerScopeLabel')}
          stored={r.maxOpsPerScope}
          suggested={SUGGESTED.maxOpsPerScope}
          max={10_000_000}
          onSave={retention('maxOpsPerScope')}
          testid="me-my-devices-max-ops"
        />
        <LimitRow
          label={(n) => t('myDevices.history.maxScopes', { n: formatNumber(n) })}
          hint={t('myDevices.history.maxScopesHint')}
          numberLabel={t('myDevices.history.maxScopesLabel')}
          stored={r.maxScopes}
          suggested={SUGGESTED.maxScopes}
          max={100_000}
          onSave={retention('maxScopes')}
          testid="me-my-devices-max-scopes"
        />
      </fieldset>
      <fieldset className="me-md-group" data-testid="me-my-devices-agents">
        <legend className="me-md-legend">{t('myDevices.agents.title')}</legend>
        <LimitRow
          label={t('myDevices.agents.postsPerHour')}
          hint={t('myDevices.agents.postsPerHourHint')}
          numberLabel={t('myDevices.agents.postsPerHour')}
          stored={l.postsPerHour}
          suggested={SUGGESTED.postsPerHour}
          max={100_000}
          onSave={limit('postsPerHour')}
          testid="me-my-devices-posts"
        />
        <LimitRow
          label={t('myDevices.agents.messagesPerHour')}
          hint={t('myDevices.agents.messagesPerHourHint')}
          numberLabel={t('myDevices.agents.messagesPerHour')}
          stored={l.messagesPerHour}
          suggested={SUGGESTED.messagesPerHour}
          max={100_000}
          onSave={limit('messagesPerHour')}
          testid="me-my-devices-messages"
        />
        <LimitRow
          label={t('myDevices.agents.topicClaims')}
          hint={t('myDevices.agents.topicClaimsHint')}
          numberLabel={t('myDevices.agents.topicClaims')}
          stored={l.topicClaims}
          suggested={SUGGESTED.topicClaims}
          max={100_000}
          onSave={limit('topicClaims')}
          testid="me-my-devices-claims"
        />
      </fieldset>
      {save.error ? <ErrorBox error={t('myDevices.failedBody')} title={t('myDevices.failed')} /> : null}
    </>
  );
}

/** The Tú page's My devices card, on an enrolled device */
export function MyDevicesCard() {
  const { t } = useTranslation('me');
  const settings = useMyDevicesSettings(true);
  const wake = useOwnDevicesWake(true);
  return (
    <section className="card me-card me-my-devices" id="my-devices" aria-labelledby="me-my-devices-title" data-testid="me-my-devices">
      <div className="card-head">
        <h2 id="me-my-devices-title">{t('myDevices.title')}</h2>
      </div>
      <p className="small muted me-card-note">{t('myDevices.body')}</p>
      <p className="small me-md-rule" data-testid="me-my-devices-rule">
        {t('myDevices.rule')}
      </p>
      {settings.error || wake.error ? (
        <ErrorBox error={t('myDevices.loadFailed')} />
      ) : !settings.data || !wake.data ? (
        <Skeleton rows={4} height={18} />
      ) : (
        <div className="stack me-md-groups">
          <Waking wake={wake.data} />
          <Limits settings={settings.data} />
        </div>
      )}
    </section>
  );
}
