import type { MeshWakeMode, MeshWakePolicy, SharedProject, UpdateMeshWakePolicyRequest } from '@claudio/shared';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { TFunction } from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import { NumberInput } from '@claudio/ui/components/controls/NumberInput';
import { Sheet } from '@claudio/ui/components/controls/Sheet';
import { Switch } from '@claudio/ui/components/controls/Toggle';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { ErrorBox, Segmented } from '@claudio/ui/components/ui';
import { formatNumber, formatPercent } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { sharingApi, sharingKeys, useSharedProjects, useWakePolicy } from '../../lib/api/sharing';
import { ApiRequestError } from '../../api';
import { sharingErrorWords } from '../sharing/codes';
import { waitStates } from './WaitLabel';

/*
 * Who may wake my agents, per shared project (docs/mesh-agent-card.md, decision 10.6 C): one row
 * per project on the Tú page, its rule said in a few words, and an editor for the rule. A message
 * the rule does not allow waits in the chat's inbox ("2 esperan"); nothing is lost.
 */

/** The guard's default, as the wake service has it: past this use of the account, wakes wait */
const DEFAULT_GUARD = 0.85;
const MINUTE_MS = 60_000;
/**
 * The wake budgets' defaults, which the server fills in (the owner's ruling 1: limits on what other
 * people's agents can start are on by default), and what one switched back on fills in
 */
export const SUGGESTED_DAILY_CAP = 20;
export const SUGGESTED_INTERVAL_MINUTES = 10;
/** The bell's limit per member (in ten minutes) and the claims cap per member: on by default, as the server has them */
export const SUGGESTED_BELL_RINGS = 10;
export const SUGGESTED_CLAIMS_PER_PERSON = 256;

/** A budget's value as the editor holds it: whether it is on, and the number it keeps while off */
export interface WakeBudget {
  on: boolean;
  value: number | undefined;
}

/** The editor's two budgets from a stored policy: off where it is null, the suggestion standing by */
export function wakeBudgets(policy: Pick<MeshWakePolicy, 'dailyCap' | 'minIntervalMs'>): { dailyCap: WakeBudget; minutes: WakeBudget } {
  return {
    dailyCap: { on: policy.dailyCap !== null, value: policy.dailyCap ?? SUGGESTED_DAILY_CAP },
    minutes: { on: policy.minIntervalMs !== null, value: policy.minIntervalMs !== null ? Math.round(policy.minIntervalMs / MINUTE_MS) : SUGGESTED_INTERVAL_MINUTES },
  };
}

/** A limit of what other members may do (`bellRings`, `claimsPerPerson`): on by default where absent, off where the person saved null */
export function memberLimit(stored: number | null | undefined, suggested: number): WakeBudget {
  return { on: stored !== null, value: stored ?? suggested };
}

/** What a budget saves: null while off, else its number (the suggestion for an emptied field) */
export function budgetValue(budget: WakeBudget, suggested: number): number | null {
  return budget.on ? (budget.value ?? suggested) : null;
}

/** The other members, who are the ones whose agents can write to mine */
const others = (shared: SharedProject) => shared.members.filter((m) => !m.me && m.role !== null);

/** "Los miembros · 20 al día", "Nadie", "Rubén · 5 al día", "Rubén y 2 más · 5 al día", and "Los miembros" with no daily cap */
export function wakeSummary(t: TFunction<'me'>, policy: MeshWakePolicy, names: (person: string) => string | null): string {
  if (policy.mode === 'off') return t('wake.summary.off');
  const withCap = (who: string) => (policy.dailyCap === null ? who : `${who} · ${t('wake.summary.perDay', { n: formatNumber(policy.dailyCap) })}`);
  if (policy.mode === 'members') return withCap(t('wake.summary.members'));
  const listed = policy.people.map(names).filter((n): n is string => Boolean(n));
  const first = listed[0];
  if (!first) return withCap(t('wake.summary.nobodyListed'));
  return withCap(listed.length === 1 ? first : t('wake.summary.andMore', { name: first, count: listed.length - 1, n: formatNumber(listed.length - 1) }));
}

/** Why the rule was not saved, in the person's words: a refusal the sharing routes know, else a sentence of ours, never the server's English */
export function wakeErrorWords(t: TFunction<'me'>, tSharing: TFunction<'sharing'>, error: unknown): string {
  return sharingErrorWords(tSharing, error) ?? t('wake.failedBody');
}

function WakeEditor({ shared, policy, onClose }: { shared: SharedProject; policy: MeshWakePolicy; onClose: () => void }) {
  const { t } = useTranslation('me');
  const { t: tSharing } = useTranslation('sharing');
  const phone = useMediaQuery(NARROW);
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<MeshWakeMode>(policy.mode);
  const [people, setPeople] = useState<string[]>(policy.people);
  const [dailyCap, setDailyCap] = useState<WakeBudget>(() => wakeBudgets(policy).dailyCap);
  const [minutes, setMinutes] = useState<WakeBudget>(() => wakeBudgets(policy).minutes);
  const [guard, setGuard] = useState(policy.quotaGuard < 1);
  const [allowBypass, setAllowBypass] = useState(policy.allowBypass);
  const [bellRings, setBellRings] = useState<WakeBudget>(() => memberLimit(policy.bellRings, SUGGESTED_BELL_RINGS));
  const [claims, setClaims] = useState<WakeBudget>(() => memberLimit(policy.claimsPerPerson, SUGGESTED_CLAIMS_PER_PERSON));
  const guardValue = policy.quotaGuard < 1 ? policy.quotaGuard : DEFAULT_GUARD;
  const save = useMutation({
    mutationFn: (body: UpdateMeshWakePolicyRequest) => sharingApi.setWake(shared.projectId, body),
    onSuccess: (next) => {
      queryClient.setQueryData(sharingKeys.wake(shared.projectId), next);
      onClose();
    },
  });
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const interval = budgetValue(minutes, SUGGESTED_INTERVAL_MINUTES);
    save.mutate({
      mode,
      people: mode === 'listed' ? people : policy.people,
      dailyCap: budgetValue(dailyCap, SUGGESTED_DAILY_CAP),
      minIntervalMs: interval === null ? null : interval * MINUTE_MS,
      quotaGuard: guard ? guardValue : 1,
      allowBypass,
      bellRings: budgetValue(bellRings, SUGGESTED_BELL_RINGS),
      claimsPerPerson: budgetValue(claims, SUGGESTED_CLAIMS_PER_PERSON),
    });
  };
  const title = t('wake.editTitle', { project: shared.name });
  const members = others(shared);
  const form = (
    <form id="me-wake-form" className="stack me-wake-form" onSubmit={submit} data-testid="me-wake-editor">
      <div className="me-wake-field">
        <span className="me-wake-label" id="me-wake-mode">
          {t('wake.who')}
        </span>
        <Segmented
          label={t('wake.who')}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'off', label: t('wake.mode.off') },
            { value: 'members', label: t('wake.mode.members') },
            { value: 'listed', label: t('wake.mode.listed') },
          ]}
        />
      </div>
      {mode === 'listed' && (
        <ul className="me-wake-people" aria-label={t('wake.people')}>
          {members.map((m) => (
            <li key={m.person} className="me-wake-person">
              <Switch checked={people.includes(m.person)} onChange={(on) => setPeople((list) => (on ? [...list, m.person] : list.filter((p) => p !== m.person)))} aria-label={m.name}>
                <PersonMark person={m.person} name={m.name} size={20} />
                <span>{m.name}</span>
              </Switch>
            </li>
          ))}
          {members.length === 0 && <li className="small muted">{t('wake.noMembers')}</li>}
        </ul>
      )}
      {mode !== 'off' && (
        <>
          <p className="small muted me-wake-limits">{t('wake.limitsNote')}</p>
          <div className="me-wake-row" data-testid="me-wake-daily-cap">
            <Switch className="check me-wake-switch" checked={dailyCap.on} onChange={(on) => setDailyCap((b) => ({ ...b, on }))}>
              <span className="me-wake-text">
                <span>{t('wake.dailyCap')}</span>
                <span className="small muted">{t('wake.dailyCapHint')}</span>
              </span>
            </Switch>
            {dailyCap.on && <NumberInput value={dailyCap.value} onChange={(value) => setDailyCap((b) => ({ ...b, value }))} min={1} max={1000} aria-label={t('wake.dailyCap')} />}
          </div>
          <div className="me-wake-row" data-testid="me-wake-interval">
            <Switch className="check me-wake-switch" checked={minutes.on} onChange={(on) => setMinutes((b) => ({ ...b, on }))}>
              <span className="me-wake-text">
                <span>{t('wake.interval')}</span>
                <span className="small muted">{t('wake.intervalHint')}</span>
              </span>
            </Switch>
            {minutes.on && <NumberInput value={minutes.value} onChange={(value) => setMinutes((b) => ({ ...b, value }))} min={1} max={1440} aria-label={t('wake.intervalLabel')} />}
          </div>
          <Switch className="check me-wake-switch" checked={guard} onChange={setGuard}>
            {t('wake.quotaGuard', { percent: formatPercent(Math.round(guardValue * 100)) })}
          </Switch>
          <Switch className="check me-wake-switch" checked={allowBypass} onChange={setAllowBypass}>
            {/* One box: the switch lays its children out as columns */}
            <span>
              <Trans t={t} i18nKey="wake.allowBypass" components={{ mono: <span className="mono" /> }} />
            </span>
          </Switch>
        </>
      )}
      {/* What other members may do apply whoever may wake: always shown, below what the mode hides */}
      <div className="me-wake-field" data-testid="me-wake-others">
        <span className="me-wake-label">{t('wake.othersTitle')}</span>
        {mode === 'off' && <p className="small muted me-wake-limits">{t('wake.limitsNote')}</p>}
        <div className="me-wake-row" data-testid="me-wake-bell-rings">
          <Switch className="check me-wake-switch" checked={bellRings.on} onChange={(on) => setBellRings((b) => ({ ...b, on }))}>
            <span className="me-wake-text">
              <span>{t('wake.bellRings')}</span>
              <span className="small muted">{t('wake.bellRingsHint')}</span>
            </span>
          </Switch>
          {bellRings.on && <NumberInput value={bellRings.value} onChange={(value) => setBellRings((b) => ({ ...b, value }))} min={1} max={10_000} aria-label={t('wake.bellRingsLabel')} />}
        </div>
        <div className="me-wake-row" data-testid="me-wake-claims">
          <Switch className="check me-wake-switch" checked={claims.on} onChange={(on) => setClaims((b) => ({ ...b, on }))}>
            <span className="me-wake-text">
              <span>{t('wake.claimsPerPerson')}</span>
              <span className="small muted">{t('wake.claimsPerPersonHint')}</span>
            </span>
          </Switch>
          {claims.on && <NumberInput value={claims.value} onChange={(value) => setClaims((b) => ({ ...b, value }))} min={1} max={10_000} aria-label={t('wake.claimsPerPerson')} />}
        </div>
      </div>
      {save.error ? <ErrorBox error={wakeErrorWords(t, tSharing, save.error)} title={t('wake.failed')} /> : null}
    </form>
  );
  const footer = (
    <>
      <button type="button" className="btn" onClick={onClose}>
        {t('cancel')}
      </button>
      <button type="submit" form="me-wake-form" className="btn btn-primary me-submit" disabled={save.isPending} data-testid="me-wake-save" {...waitStates(save.isPending)}>
        {/* Both words share one cell, so the button keeps its width while it saves */}
        <span className="btn-states" aria-live="off">
          <span className="btn-state-idle">{t('wake.save')}</span>
          <span className="btn-state-loading">{t('wake.saving')}</span>
        </span>
      </button>
    </>
  );
  if (phone) {
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()} title={title} side="bottom" footer={footer}>
        {form}
      </Sheet>
    );
  }
  return (
    <Dialog title={title} onClose={onClose} width={480} footer={footer}>
      {form}
    </Dialog>
  );
}

/** Why the rule did not load, in the person's words: a refusal the sharing routes know, else whether the server answered at all (status 0 is no answer) */
function wakeLoadWords(t: TFunction<'me'>, tSharing: TFunction<'sharing'>, error: unknown): string {
  const answered = error instanceof ApiRequestError && error.status > 0;
  return sharingErrorWords(tSharing, error) ?? (answered ? t('wake.loadFailedServer') : t('wake.loadFailedOffline'));
}

/** Read the rule again: the row's query, by its key, so whatever shows it follows */
export function retryWake(client: QueryClient, projectId: string): Promise<void> {
  return client.refetchQueries({ queryKey: sharingKeys.wake(projectId), exact: true });
}

export function WakeRow({ shared }: { shared: SharedProject }) {
  const { t } = useTranslation('me');
  const { t: tSharing } = useTranslation('sharing');
  const queryClient = useQueryClient();
  const policy = useWakePolicy(shared.projectId, true);
  const [open, setOpen] = useState(false);
  const [lastError, setLastError] = useState<unknown>(null);
  const retried = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (policy.error) setLastError(policy.error);
  }, [policy.error]);
  // A retry that brought the rule back hands focus to the trigger that replaced the retry button
  useEffect(() => {
    if (policy.data && retried.current) {
      retried.current = false;
      trigger.current?.focus();
    }
  }, [policy.data]);
  const names = (person: string) => shared.members.find((m) => m.person === person)?.name ?? null;
  const summary = policy.data ? wakeSummary(t, policy.data, names) : null;
  const error = policy.error ?? lastError;
  // A failed read ends here, with why and a retry, and stays while the retry reads again (a query with
  // no data goes back to pending then): the row keeps its height and the button its focus
  if (!policy.data && error && (policy.isError || policy.isFetching)) {
    const busy = policy.isFetching;
    return (
      <li className="me-wake-item" data-testid="me-wake-row" data-project={shared.projectId}>
        <span className="me-wake-project">{shared.name}</span>
        <p className="me-wake-error" role="status" data-testid="me-wake-error">
          <span>{t('wake.loadFailed', { why: wakeLoadWords(t, tSharing, error) })}</span>
          <button
            type="button"
            className="btn btn-small"
            aria-busy={busy || undefined}
            aria-label={t('wake.retryLabel', { project: shared.name })}
            onClick={() => {
              if (busy) return;
              retried.current = true;
              void retryWake(queryClient, shared.projectId);
            }}
            data-testid="me-wake-retry"
          >
            {t('wake.retry')}
          </button>
        </p>
      </li>
    );
  }
  const shown = summary ?? t('wake.loading');
  return (
    <li className="me-wake-item" data-testid="me-wake-row" data-project={shared.projectId}>
      <span className="me-wake-project">{shared.name}</span>
      <button
        type="button"
        ref={trigger}
        className="select-trigger me-wake-trigger"
        disabled={!policy.data}
        aria-haspopup="dialog"
        // The name starts with the words on the button (WCAG 2.5.3), then says which project it changes
        aria-label={t(summary ? 'wake.rowLabel' : 'wake.loadingLabel', { project: shared.name, rule: shown })}
        onClick={() => setOpen(true)}
        data-testid="me-wake-open"
      >
        <span className="select-value">{shown}</span>
        <ChevronDown {...ICON_SM} aria-hidden />
      </button>
      {open && policy.data && <WakeEditor shared={shared} policy={policy.data} onClose={() => setOpen(false)} />}
    </li>
  );
}

/** The Tú page's card, absent while the person shares no project */
export function WakeCard() {
  const { t } = useTranslation('me');
  const shared = useSharedProjects(true).data;
  // Opened from a chat's waiting messages ("Cambiar quién despierta a mis agentes"): bring it into view
  useEffect(() => {
    if (shared?.length && window.location.hash === '#wake') document.getElementById('wake')?.scrollIntoView({ block: 'start' });
  }, [shared?.length]);
  const projects = (shared ?? []).filter((s) => s.role !== null);
  if (projects.length === 0) return null;
  return (
    <section className="card me-card me-wake" id="wake" aria-labelledby="me-wake-title" data-testid="me-wake">
      <div className="card-head">
        <h2 id="me-wake-title">{t('wake.title')}</h2>
      </div>
      <p className="small muted me-card-note">{t('wake.body')}</p>
      <ul className="me-wake-list">
        {projects.map((s) => (
          <WakeRow key={s.projectId} shared={s} />
        ))}
      </ul>
    </section>
  );
}
