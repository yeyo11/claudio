import type { AppSettings, AppSettingValues, PermissionMode, UpdateAppSettingsRequest } from '@claudio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, keys, useSpend } from '../../api';
import { NumberInput, Select, Switch } from '@claudio/ui/components/controls';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Field, Skeleton, Tag } from '@claudio/ui/components/ui';
import { formatCost, formatNumber, formatPercent } from '@claudio/ui/lib/format';
import { PERMISSION_MODES } from '../../components/ui';
import { modeLabel } from '@claudio/chat-ui/lib/wire-words';
import { SaveButton, SettingsReveal, SettingsRow } from './groups/Block';
import { ServerSettingChange } from './SettingChange';

/** The variable that sets each one, named where the UI says it cannot change it. */
export const APP_SETTING_ENV: Record<keyof AppSettingValues, string> = {
  allowedHosts: 'CLAUDIO_ALLOWED_HOSTS',
  maxConcurrentRuns: 'CLAUDIO_MAX_CONCURRENT_RUNS',
  defaultPermissionMode: 'CLAUDIO_DEFAULT_PERMISSION_MODE',
  setupSeen: 'CLAUDIO_SETUP_SEEN',
  dailySpendCapUsd: 'CLAUDIO_DAILY_SPEND_CAP_USD',
  evalsPhase2: 'CLAUDIO_EVALS_PHASE2',
  openaiToolCallTimeoutMinutes: 'CLAUDIO_OPENAI_TOOL_CALL_TIMEOUT_MINUTES',
  telemetry: 'CLAUDIO_TELEMETRY',
  telemetryNoticeSeen: 'CLAUDIO_TELEMETRY_NOTICE_SEEN',
};

// The server's own bounds; a value outside them is refused with a 400
const MIN_RUNS = 1;
const MAX_RUNS = 64;
/** The daily cap's bounds, in USD, rounded to cents: the server's own (`MAX_DAILY_SPEND_CAP_USD`) */
const MIN_CAP = 0.01;
const MAX_CAP = 100_000;

/** The amount as the server keeps it, or null when it is not one it accepts. */
export function validCap(amount: number | undefined): number | null {
  if (amount === undefined || !Number.isFinite(amount)) return null;
  const cents = Math.round(amount * 100) / 100;
  return cents >= MIN_CAP && cents <= MAX_CAP ? cents : null;
}

/** One name per line, as the person wrote them, without the blanks. */
export const parseHosts = (text: string): string[] =>
  text
    .split(/[\s,]+/)
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

/**
 * What a `PUT` carries: only the keys the draft names whose value moved, and never one the
 * environment set. The server refuses a key the environment owns even when its value is unchanged,
 * because writing it to the file would do nothing until the variable goes away, and then change
 * behaviour by surprise. `allowedHosts` is the exception: the draft holds only the hosts added here,
 * which add to the environment's, so it is compared with that layer and always sendable.
 */
export function changedSettings(saved: AppSettings, draft: Partial<AppSettingValues>): UpdateAppSettingsRequest {
  const out: UpdateAppSettingsRequest = {};
  if (draft.allowedHosts !== undefined && draft.allowedHosts.join('\n') !== saved.allowedHostLayers.file.join('\n')) out.allowedHosts = draft.allowedHosts;
  if (draft.maxConcurrentRuns !== undefined && saved.sources.maxConcurrentRuns !== 'env' && draft.maxConcurrentRuns !== saved.maxConcurrentRuns) {
    out.maxConcurrentRuns = draft.maxConcurrentRuns;
  }
  if (draft.defaultPermissionMode !== undefined && saved.sources.defaultPermissionMode !== 'env' && draft.defaultPermissionMode !== saved.defaultPermissionMode) {
    out.defaultPermissionMode = draft.defaultPermissionMode;
  }
  if (draft.dailySpendCapUsd !== undefined && saved.sources.dailySpendCapUsd !== 'env' && draft.dailySpendCapUsd !== saved.dailySpendCapUsd) {
    out.dailySpendCapUsd = draft.dailySpendCapUsd;
  }
  if (draft.evalsPhase2 !== undefined && saved.sources.evalsPhase2 !== 'env' && draft.evalsPhase2 !== saved.evalsPhase2) out.evalsPhase2 = draft.evalsPhase2;
  return out;
}

/** "Set by the environment", with the variable to change instead. */
export function EnvNote({ setting }: { setting: keyof AppSettingValues }) {
  return (
    <p className="small muted">
      <EnvHint variable={APP_SETTING_ENV[setting]} />
    </p>
  );
}

/** "Set by the environment (VARIABLE): …", the variable in mono: it is a literal the person types where Claudio runs. */
function EnvHint({ variable }: { variable: string }) {
  const { t } = useTranslation('config');
  return <Trans t={t} i18nKey="appSettings.envHint" values={{ variable }} components={{ mono: <span className="mono" /> }} />;
}

function useSaveAppSettings(onSaved: (next: AppSettings) => void, savedText: string) {
  const { t } = useTranslation('config');
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: api.updateAppSettings,
    onSuccess: (next) => {
      queryClient.setQueryData(keys.appSettings, next);
      onSaved(next);
      toast.success(savedText);
    },
    onError: (err) => toast.error(t('appSettings.saveFailed'), err),
  });
}

/**
 * The layered settings (`GET /settings/app`) a section draws once they are read: a skeleton of the
 * rows it waits for until then, and the error in its place if the read fails.
 */
export function WithAppSettings({ rows, children }: { rows: number; children: (saved: AppSettings) => ReactNode }) {
  const { data, error, isLoading } = useQuery({ queryKey: keys.appSettings, queryFn: api.appSettings });
  return (
    <>
      <ErrorBox error={error} />
      {isLoading && <Skeleton rows={rows} />}
      {data && children(data)}
    </>
  );
}

// Each section is remounted from the server's copy, so a draft never outlives a change made
// elsewhere; the tunnel's host coming or going is not such a change, and the hosts' draft stays

/** Runs & spend → Runs. */
export function RunsSettings() {
  return (
    <WithAppSettings rows={3}>
      {(saved) => (
        <RunsCard
          // Not keyed by the values or their sources (a Reset turns `file` into `default`): a remount
          // would drop the other row's unsaved edit and the slot's announcement; the card takes a new
          // saved value into that one field instead, and reads the sources on every render
          saved={saved}
        />
      )}
    </WithAppSettings>
  );
}

/** Runs & spend → Daily spend cap. */
export function SpendSettings() {
  // Not keyed by the value, as Runs is not: a remount on Reset would drop the slot's announcement and
  // the focus it moves to the switch; the card takes a new saved value into its draft instead
  return <WithAppSettings rows={3}>{(saved) => <SpendCard saved={saved} />}</WithAppSettings>;
}

/** Runs & spend → Evals. */
export function EvalsSettings() {
  // Not keyed by the value, for the same reason as the cap
  return <WithAppSettings rows={2}>{(saved) => <EvalsCard saved={saved} />}</WithAppSettings>;
}

/** Access & safety → Allowed hosts. */
export function HostsSettings() {
  return <WithAppSettings rows={4}>{(saved) => <HostsCard key={`hosts:${saved.allowedHostLayers.file.join(',')}`} saved={saved} />}</WithAppSettings>;
}

/** The switch of the instruction evals' second phase: pressure levels, judged expectations, the promotion gate and case drafting. */
export function EvalsCard({ saved }: { saved: AppSettings }) {
  const { t } = useTranslation('config');
  const [on, setOn] = useState(saved.evalsPhase2);
  // A value saved elsewhere, or reset to its default, replaces the draft
  useEffect(() => setOn(saved.evalsPhase2), [saved.evalsPhase2]);
  const fromEnv = saved.sources.evalsPhase2 === 'env';
  const change = changedSettings(saved, { evalsPhase2: on });
  const dirty = Object.keys(change).length > 0;
  const save = useSaveAppSettings((next) => setOn(next.evalsPhase2), t('appSettings.evals.saved'));
  return (
    <form
      className="form"
      data-setting="evals.phase-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty) save.mutate(change);
      }}
    >
      <SourceTag settings={saved} keys={['evalsPhase2']} />
      <p className="small muted">{t('appSettings.evals.intro')}</p>
      <div className="setting-change-row">
        <Switch checked={on} onChange={setOn} disabled={fromEnv}>
          {t('appSettings.evals.switch')}
        </Switch>
        <ServerSettingChange id="evals.phase-2" label={t('appSettings.evals.switch')} invalidate={[keys.appSettings]} />
      </div>
      {fromEnv ? (
        <EnvNote setting="evalsPhase2" />
      ) : (
        <div className="form-actions">
          <SaveButton label={t('shared.save')} savingLabel={t('shared.saving')} dirty={dirty} pending={save.isPending} />
        </div>
      )}
    </form>
  );
}

/** "Set by the environment", on a line of its own above the fields it fixed; nothing when it set none. */
function SourceTag({ settings, keys: owned }: { settings: AppSettings; keys: ReadonlyArray<keyof AppSettingValues> }) {
  const { t } = useTranslation('config');
  return owned.some((key) => settings.sources[key] === 'env') ? (
    <div className="settings-block-head">
      <Tag>{t('appSettings.fromEnv')}</Tag>
    </div>
  ) : null;
}

/**
 * The environment's hosts and the tunnel's are listed, each tagged with who put it there, because
 * nobody may edit them here; the field holds only the hosts added here, which answer beside them.
 */
export function HostsCard({ saved }: { saved: AppSettings }) {
  const { t } = useTranslation(['config', 'common']);
  const layers = saved.allowedHostLayers;
  const [text, setText] = useState(layers.file.join('\n'));
  const hosts = parseHosts(text);
  const change = changedSettings(saved, { allowedHosts: hosts });
  const dirty = Object.keys(change).length > 0;
  const save = useSaveAppSettings((next) => setText(next.allowedHostLayers.file.join('\n')), t('appSettings.hosts.saved'));
  const fixed = [...layers.env.map((host) => ({ host, tag: t('appSettings.fromEnv') })), ...layers.runtime.map((host) => ({ host, tag: t('appSettings.hosts.fromTunnel') }))];
  // Every name it answers to besides localhost, counted once: the environment's, the tunnel's and the draft's
  const answering = new Set([...layers.env, ...layers.runtime, ...hosts]).size;

  return (
    <>
      <p className="small muted">{t('appSettings.hosts.intro')}</p>
      {fixed.length > 0 && (
        <>
          <ul className="app-settings-hosts" data-testid="fixed-hosts">
            {fixed.map(({ host, tag }) => (
              <li key={host} className="app-settings-host">
                <span className="mono">{host}</span>
                <Tag>{tag}</Tag>
              </li>
            ))}
          </ul>
          {layers.env.length > 0 && <EnvNote setting="allowedHosts" />}
        </>
      )}
      <form
        className="form"
        data-setting="hosts.allowed"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty) save.mutate(change);
        }}
      >
        <Field label={t('appSettings.hosts.label')} hint={layers.env.length > 0 ? t('appSettings.hosts.hintBesideEnv') : t('appSettings.hosts.hint')}>
          <textarea
            className="mono"
            rows={4}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            placeholder={t('appSettings.hosts.placeholder')}
            value={text}
            onChange={(event) => setText(event.target.value)}
            data-testid="allowed-hosts"
          />
        </Field>
        <p className="small muted tnum">
          {answering === 0 ? t('appSettings.hosts.consequenceNone') : t('appSettings.hosts.consequence', { count: answering, formatted: formatNumber(answering) })}
        </p>
        <div className="form-actions">
          <SaveButton label={t('shared.save')} savingLabel={t('shared.saving')} dirty={dirty} pending={save.isPending} />
          {dirty && (
            <button type="button" className="btn" onClick={() => setText(layers.file.join('\n'))}>
              {t('shared.discard')}
            </button>
          )}
        </div>
      </form>
    </>
  );
}

/** What a new run gets by default: the permission mode and how many may work at once, each with what it does. */
export function RunsCard({ saved }: { saved: AppSettings }) {
  const { t } = useTranslation(['config', 'common']);
  const [mode, setMode] = useState<PermissionMode>(saved.defaultPermissionMode);
  const [runs, setRuns] = useState<number | undefined>(saved.maxConcurrentRuns);
  // A value saved elsewhere, or reset to its default, replaces that field's draft and leaves the other's
  useEffect(() => setMode(saved.defaultPermissionMode), [saved.defaultPermissionMode]);
  useEffect(() => setRuns(saved.maxConcurrentRuns), [saved.maxConcurrentRuns]);
  const modeFromEnv = saved.sources.defaultPermissionMode === 'env';
  const runsFromEnv = saved.sources.maxConcurrentRuns === 'env';
  const runsValid = runs !== undefined && Number.isInteger(runs) && runs >= MIN_RUNS && runs <= MAX_RUNS;
  const change = changedSettings(saved, { defaultPermissionMode: mode, maxConcurrentRuns: runsValid ? runs : saved.maxConcurrentRuns });
  const save = useSaveAppSettings(
    (next) => {
      setMode(next.defaultPermissionMode);
      setRuns(next.maxConcurrentRuns);
    },
    t('appSettings.runs.saved'),
  );
  const envHint = (variable: string) => (
    <>
      {' '}
      <EnvHint variable={variable} />
    </>
  );

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (runsValid && Object.keys(change).length > 0) save.mutate(change);
      }}
    >
      <SourceTag settings={saved} keys={['defaultPermissionMode', 'maxConcurrentRuns']} />
      <p className="small muted">{t('appSettings.runs.intro')}</p>
      <div className="form-grid">
        <div className="setting-change-row" data-setting="runs.permission-mode">
          <Field
            label={t('appSettings.runs.mode')}
            hint={
              <>
                {t(`appSettings.runs.modeConsequence.${mode}`)}
                {modeFromEnv && envHint(APP_SETTING_ENV.defaultPermissionMode)}
              </>
            }
          >
            <Select
              aria-label={t('appSettings.runs.mode')}
              value={mode}
              onChange={setMode}
              disabled={modeFromEnv}
              options={PERMISSION_MODES.map((value) => ({ value, label: modeLabel(value) }))}
            />
          </Field>
          <ServerSettingChange
            id="runs.permission-mode"
            label={t('appSettings.runs.mode')}
            wording={(value) => modeLabel(PERMISSION_MODES.find((mode) => mode === value) ?? mode)}
            invalidate={[keys.appSettings]}
          />
        </div>
        <div className="setting-change-row" data-setting="runs.concurrent">
          <Field
            label={t('appSettings.runs.concurrent')}
            hint={
              <span className="tnum">
                {runsValid
                  ? t('appSettings.runs.concurrentConsequence', { count: runs, formatted: formatNumber(runs) })
                  : t('appSettings.runs.concurrentRange', { min: formatNumber(MIN_RUNS), max: formatNumber(MAX_RUNS) })}
                {runsFromEnv && envHint(APP_SETTING_ENV.maxConcurrentRuns)}
              </span>
            }
          >
            <NumberInput aria-label={t('appSettings.runs.concurrent')} value={runs} onChange={setRuns} min={MIN_RUNS} max={MAX_RUNS} disabled={runsFromEnv} />
          </Field>
          <ServerSettingChange id="runs.concurrent" label={t('appSettings.runs.concurrent')} invalidate={[keys.appSettings]} />
        </div>
      </div>
      {!(modeFromEnv && runsFromEnv) && (
        <div className="form-actions">
          <SaveButton label={t('shared.save')} savingLabel={t('shared.saving')} dirty={Object.keys(change).length > 0} pending={save.isPending} disabled={!runsValid} />
        </div>
      )}
    </form>
  );
}

/** What the cap's section shows for a state: the switch, the amount while it is on, and its consequence. */
export function SpendFields({
  on,
  amount,
  fromEnv,
  invalid,
  spentUsd,
  onToggle,
  onAmount,
  change,
  hold = false,
}: {
  on: boolean;
  amount: number | undefined;
  fromEnv: boolean;
  invalid: boolean;
  /** Today's spend as the CLI reported it; null while the reading is missing */
  spentUsd: number | null;
  onToggle: (on: boolean) => void;
  onAmount: (amount: number | undefined) => void;
  /** The cap's "Changed · Reset" slot, at the end of the switch's line */
  change?: ReactNode;
  /** The amount keeps its room while closed: a Reset, not the person's hand, turned the cap off */
  hold?: boolean;
}) {
  const { t } = useTranslation('config');
  const cap = on ? validCap(amount) : null;
  // The consequence, live: today's spend against the amount as it is typed
  const today =
    cap !== null && spentUsd !== null ? t('appSettings.spend.today', { spent: formatCost(spentUsd), cap: formatCost(cap), percent: formatPercent((spentUsd / cap) * 100) }) : null;
  return (
    <>
      <div className="setting-change-row">
        <SettingsRow>
          <Switch checked={on} onChange={onToggle} disabled={fromEnv}>
            {t('appSettings.spend.switch')}
          </Switch>
          <p className="small muted tnum">{on ? (today ?? t('appSettings.spend.hintOver')) : spentUsd !== null ? t('appSettings.spend.todayOff', { spent: formatCost(spentUsd) }) : t('appSettings.spend.hintOff')}</p>
        </SettingsRow>
        {change}
      </div>
      {/* Mounted either way, revealed while the cap is on, so turning it on moves nothing at once */}
      <SettingsReveal open={on} hold={hold}>
        <Field
          label={t('appSettings.spend.amount')}
          hint={
            invalid ? (
              <span className="field-error" role="alert">
                {t('appSettings.spend.invalid', { max: formatCost(MAX_CAP) })}
              </span>
            ) : undefined
          }
        >
          <NumberInput aria-label={t('appSettings.spend.amount')} value={amount} onChange={onAmount} min={MIN_CAP} max={MAX_CAP} step={1} decimal disabled={fromEnv} />
        </Field>
        {/* Held, the line stays too: the room kept is the room the open cap took */}
        {(today !== null || hold) && <p className="small muted">{t('appSettings.spend.hintOver')}</p>}
      </SettingsReveal>
      <p className="small muted">{t('appSettings.spend.hintApi')}</p>
    </>
  );
}

/**
 * The daily spend cap: one number for what all of Claudio's automation may spend in a day. Off, on,
 * set by the environment (read-only, with its variable), or an amount that cannot be one. What it
 * counts is the cost the CLI reports, and the section says what that means on a subscription.
 */
export function SpendCard({ saved }: { saved: AppSettings }) {
  const { t } = useTranslation(['config', 'common']);
  const spend = useSpend().data;
  const [on, setOn] = useState(saved.dailySpendCapUsd !== null);
  const [amount, setAmount] = useState<number | undefined>(saved.dailySpendCapUsd ?? undefined);
  // Set when the saved cap, not the person's hand, turned an open cap off (a Reset, a save elsewhere):
  // the amount keeps its room until their next toggle
  const [hold, setHold] = useState(false);
  useEffect(() => {
    // `on` is still the draft from before this saved value
    if (on && saved.dailySpendCapUsd === null) setHold(true);
    setOn(saved.dailySpendCapUsd !== null);
    setAmount(saved.dailySpendCapUsd ?? undefined);
    // Only a new saved value may move the draft; the person's own toggles must not re-run this
  }, [saved.dailySpendCapUsd]);
  const fromEnv = saved.sources.dailySpendCapUsd === 'env';
  const cap = on ? validCap(amount) : null;
  const invalid = on && amount !== undefined && cap === null;
  const change = on && cap === null ? {} : changedSettings(saved, { dailySpendCapUsd: cap });
  const dirty = Object.keys(change).length > 0;
  const save = useSaveAppSettings(
    (next) => {
      setOn(next.dailySpendCapUsd !== null);
      setAmount(next.dailySpendCapUsd ?? undefined);
    },
    cap === null ? t('appSettings.spend.savedOff') : t('appSettings.spend.saved'),
  );

  return (
    <form
      className="form"
      data-setting="spend-cap.daily"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty) save.mutate(change);
      }}
    >
      <SourceTag settings={saved} keys={['dailySpendCapUsd']} />
      <SpendFields
        on={on}
        amount={amount}
        fromEnv={fromEnv}
        invalid={invalid}
        spentUsd={spend?.spentUsd ?? null}
        onToggle={(next) => {
          setHold(false);
          setOn(next);
        }}
        onAmount={setAmount}
        hold={hold}
        change={
          <ServerSettingChange
            id="spend-cap.daily"
            label={t('appSettings.spend.switch')}
            wording={(value) => (typeof value === 'number' ? formatCost(value) : t('settings.changeSlot.noCap'))}
            invalidate={[keys.appSettings]}
          />
        }
      />
      {fromEnv ? (
        <EnvNote setting="dailySpendCapUsd" />
      ) : (
        <div className="form-actions">
          <SaveButton label={t('shared.save')} savingLabel={t('shared.saving')} dirty={dirty} pending={save.isPending} />
          {dirty && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setOn(saved.dailySpendCapUsd !== null);
                setAmount(saved.dailySpendCapUsd ?? undefined);
              }}
            >
              {t('shared.discard')}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
