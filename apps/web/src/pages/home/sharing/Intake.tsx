import type { PersonIntakeMode, SharedIntakeArrival, SharedIntakeCreate, SharedProject, SharedProjectIntake, SharedProjectIntakePolicy, UpdatePersonIntakeRequest } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@claudio/ui/components/Dialog';
import { Select, type SelectOption } from '@claudio/ui/components/controls/Select';
import { Switch } from '@claudio/ui/components/controls/Toggle';
import { DeviceMark, PersonMark } from '@claudio/ui/components/marks';
import { Segmented, Skeleton } from '@claudio/ui/components/ui';
import { useTeam } from '../../../api';
import { useMyDevices } from '../../../lib/api/me';
import { sharingApi, sharingKeys, useSharingIntake } from '../../../lib/api/sharing';
import { sharedErrorWords } from './words';

/*
 * A shared project's intake (docs/mesh-shared-projects.md, decisions 6.4 A, 6.5 C and 6.6): the
 * owner's policy (who creates items, who a new one arrives assigned to) and this person's own intake
 * (what their Claudio does with an item assigned to them, and which of their devices acts). The
 * agent intake runs with the acting device's default permission mode, and the screen says nothing
 * about it (6.6).
 */

/** My intake as the form edits it: an agent only with `agent`, the device that acts */
export interface IntakeDraft {
  mode: PersonIntakeMode;
  agent: string;
  device: string;
}

export const draftOf = (intake: SharedProjectIntake | undefined, here: string | null): IntakeDraft => ({
  mode: intake?.mine.mode ?? 'manual',
  agent: intake?.mine.agent ?? '',
  device: intake?.mine.device ?? here ?? '',
});

/** What `PUT …/intake/mine` takes: the agent only for the agent intake, the device whenever one is chosen */
export function intakeRequest(draft: IntakeDraft): UpdatePersonIntakeRequest {
  return { mode: draft.mode, ...(draft.mode === 'agent' && draft.agent ? { agent: draft.agent } : {}), ...(draft.device ? { device: draft.device } : {}) };
}

/** The agent intake needs an agent to start as; the others are complete as they are */
export const draftReady = (draft: IntakeDraft): boolean => draft.mode !== 'agent' || draft.agent !== '';

/** The agents a chat may start as here: the project's team members' files and the ones no member uses */
function useAgentOptions(projectId: string): string[] {
  const team = useTeam(projectId).data;
  const names = [...(team?.members.map((m) => m.agent) ?? []), ...(team?.unassignedAgents ?? [])];
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/**
 * "Cuando me llega una tarea": A mano, Con el flujo, Con un agente; the agent and the device beside
 * it when they apply. Controlled: the dialog after joining and the Compartir tab both hold the draft.
 */
export function MyIntakeFields({ projectId, value, onChange, disabled = false }: { projectId: string; value: IntakeDraft; onChange: (next: IntakeDraft) => void; disabled?: boolean }) {
  const { t } = useTranslation('sharedWork');
  const agents = useAgentOptions(projectId);
  const devices = useMyDevices(true).data ?? [];
  const agentOptions: SelectOption<string>[] = agents.map((name) => ({ value: name, label: <span className="mono">{name}</span> }));
  const deviceOptions: SelectOption<string>[] = devices.map((d) => ({
    value: d.device,
    disabled: !d.online && !d.self,
    label: (
      <span className="shared-device-option">
        <DeviceMark device={d.device} name={d.name} kind={d.kind ?? 'unknown'} size={20} />
        <span className="ellipsis">{d.self ? t('intake.thisDevice', { name: d.name }) : d.name}</span>
      </span>
    ),
  }));
  return (
    <div className="shared-intake-fields" data-testid="shared-intake-mine">
      <div className="shared-field">
        <span className="shared-field-label" id={`intake-mode-${projectId}`}>
          {t('intake.when')}
        </span>
        <Segmented<PersonIntakeMode>
          label={t('intake.when')}
          value={value.mode}
          disabled={disabled}
          onChange={(mode) => onChange({ ...value, mode })}
          options={[
            { value: 'manual', label: t('intake.mode.manual') },
            { value: 'flow', label: t('intake.mode.flow') },
            { value: 'agent', label: t('intake.mode.agent') },
          ]}
        />
        <p className="shared-consequence">{t(`intake.means.${value.mode}`)}</p>
      </div>
      {value.mode !== 'manual' && (
        <div className="shared-intake-pair">
          {value.mode === 'agent' && (
            <div className="shared-field">
              <span className="shared-field-label">{t('intake.agent')}</span>
              {agents.length === 0 ? (
                <p className="shared-consequence" data-testid="shared-intake-no-agents">
                  {t('intake.noAgents')}
                </p>
              ) : (
              <Select<string>
                aria-label={t('intake.agent')}
                value={value.agent}
                placeholder={agents.length ? t('intake.agentPick') : t('intake.noAgents')}
                disabled={disabled || agents.length === 0}
                options={agentOptions}
                onChange={(agent) => onChange({ ...value, agent })}
              />
              )}
            </div>
          )}
          <div className="shared-field">
            <span className="shared-field-label">{t('intake.device')}</span>
            <Select<string>
              aria-label={t('intake.device')}
              value={value.device}
              placeholder={t('intake.devicePick')}
              disabled={disabled || deviceOptions.length === 0}
              options={deviceOptions}
              onChange={(device) => onChange({ ...value, device })}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function useSaveMine(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (draft: IntakeDraft) => sharingApi.setMyIntake(projectId, intakeRequest(draft)),
    onSuccess: (intake) => {
      client.setQueryData(sharingKeys.intake(projectId), intake);
      void client.invalidateQueries({ queryKey: sharingKeys.project(projectId) });
    },
  });
}

/**
 * Asked once, right after joining (decision 6.5 C): "Te has unido a claudio", how its items reach me.
 * "Más tarde" keeps the default (A mano), which the Compartir tab changes at any time.
 */
export function MyIntakeDialog({ projectId, projectName, open, onClose }: { projectId: string; projectName: string; open: boolean; onClose: () => void }) {
  const { t } = useTranslation('sharedWork');
  const intake = useSharingIntake(projectId, open);
  const here = useMyDevices(open).data?.find((d) => d.self)?.device ?? null;
  const [draft, setDraft] = useState<IntakeDraft | null>(null);
  const save = useSaveMine(projectId);
  if (!open) return null;
  const value = draft ?? draftOf(intake.data, here);
  return (
    <Dialog
      title={t('intake.joinedTitle', { name: projectName })}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} data-testid="shared-intake-later">
            {t('intake.later')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="shared-intake-save"
            disabled={!draftReady(value) || save.isPending}
            onClick={() => save.mutate(value, { onSuccess: onClose })}
          >
            {t('intake.save')}
          </button>
        </>
      }
    >
      <div className="shared-intake-dialog" data-testid="shared-intake-dialog">
        <p className="muted">{t('intake.joinedLead')}</p>
        {intake.isLoading ? <Skeleton rows={2} height={20} /> : <MyIntakeFields projectId={projectId} value={value} onChange={setDraft} />}
        {save.error && (
          <p className="field-error" role="alert">
            {sharedErrorWords(t, save.error)}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** "Mi entrada" in the Compartir tab: the same fields, saved with their own button */
export function MyIntakeSection({ shared }: { shared: SharedProject }) {
  const { t } = useTranslation('sharedWork');
  const projectId = shared.projectId;
  const intake = useSharingIntake(projectId, true);
  const here = useMyDevices(true).data?.find((d) => d.self)?.device ?? null;
  const [draft, setDraft] = useState<IntakeDraft | null>(null);
  const save = useSaveMine(projectId);
  const stored = draftOf(intake.data, here);
  const value = draft ?? stored;
  const changed = draft !== null && JSON.stringify(intakeRequest(draft)) !== JSON.stringify(intakeRequest(stored));
  const readOnly = shared.role === null;
  return (
    <SharedSection title={t('intake.mineTitle')} testId="shared-intake-mine-section">
      {intake.isLoading ? (
        <Skeleton rows={2} height={20} />
      ) : (
        <>
          <MyIntakeFields projectId={projectId} value={value} onChange={setDraft} disabled={readOnly} />
          {readOnly && <p className="muted small">{t('policy.removed')}</p>}
          {!readOnly && (
            <div className="shared-section-actions">
              {save.error && (
                <span className="field-error" role="alert">
                  {sharedErrorWords(t, save.error)}
                </span>
              )}
              <button
                type="button"
                className="btn"
                data-testid="shared-intake-mine-save"
                disabled={!changed || !draftReady(value) || save.isPending}
                onClick={() => save.mutate(value, { onSuccess: () => setDraft(null) })}
              >
                {t('intake.saveMine')}
              </button>
            </div>
          )}
        </>
      )}
    </SharedSection>
  );
}

/** A titled block of the Compartir tab: no card inside a card, the title and space carry it */
export function SharedSection({ title, testId, children, aside }: { title: string; testId?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="card shared-section" data-testid={testId}>
      <div className="shared-section-head">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** The members a policy may name: everyone but the owner, who always may */
function PeoplePicker({ shared, value, onChange, label, disabled }: { shared: SharedProject; value: string[]; onChange: (next: string[]) => void; label: string; disabled: boolean }) {
  const { t } = useTranslation('sharedWork');
  const people = shared.members.filter((m) => m.role !== null && m.person !== shared.owner);
  if (people.length === 0) return <p className="muted small">{t('policy.nobodyElse')}</p>;
  return (
    <div className="shared-people" role="group" aria-label={label}>
      {people.map((m) => {
        const on = value.includes(m.person);
        return (
          <button
            key={m.person}
            type="button"
            className={`chip shared-person-chip ${on ? 'chip-on' : ''}`.trim()}
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((p) => p !== m.person) : [...value, m.person])}
          >
            <PersonMark person={m.person} name={m.name} size={18} me={m.me} />
            {m.name}
          </button>
        );
      })}
    </div>
  );
}

const samePolicy = (a: SharedProjectIntakePolicy, b: SharedProjectIntakePolicy) => JSON.stringify(a) === JSON.stringify(b);

/**
 * "Política de entrada", the owner's (decision 6.4 A): who may create items, who a new item arrives
 * assigned to, and whether the members' agents may create too. A member sees it read-only, with why.
 */
export function IntakePolicySection({ shared }: { shared: SharedProject }) {
  const { t } = useTranslation('sharedWork');
  const projectId = shared.projectId;
  const client = useQueryClient();
  const intake = useSharingIntake(projectId, true);
  const [draft, setDraft] = useState<SharedProjectIntakePolicy | null>(null);
  const owner = shared.role === 'owner';
  const save = useMutation({
    mutationFn: (policy: SharedProjectIntakePolicy) =>
      sharingApi.setPolicy(projectId, {
        create: policy.create,
        agents: policy.agents,
        arrival: policy.arrival,
        ...(policy.create === 'people' ? { creators: policy.creators } : {}),
        ...(policy.arrival === 'people' ? { arrivalPeople: policy.arrivalPeople } : {}),
      }),
    onSuccess: (next) => {
      client.setQueryData(sharingKeys.intake(projectId), next);
      setDraft(null);
    },
  });
  const stored = intake.data?.policy;
  const value = draft ?? stored;
  const set = (patch: Partial<SharedProjectIntakePolicy>) => value && setDraft({ ...value, ...patch });
  const changed = Boolean(draft && stored && !samePolicy(draft, stored));
  return (
    <SharedSection title={t('policy.title')} testId="shared-policy">
      {!value ? (
        <Skeleton rows={7} height={24} />
      ) : (
        <>
          {!owner && <p className="muted small">{t('policy.ownerOnly', { owner: shared.ownerName })}</p>}
          <div className="shared-field">
            <span className="shared-field-label">{t('policy.create')}</span>
            <Segmented<SharedIntakeCreate>
              label={t('policy.create')}
              value={value.create}
              disabled={!owner}
              onChange={(create) => set({ create })}
              options={[
                { value: 'members', label: t('policy.createMembers') },
                { value: 'owner', label: t('policy.createOwner') },
                { value: 'people', label: t('policy.somePeople') },
              ]}
            />
            <p className="shared-consequence">{t(`policy.createMeans.${value.create}`)}</p>
            {value.create === 'people' && <PeoplePicker shared={shared} label={t('policy.create')} value={value.creators} disabled={!owner} onChange={(creators) => set({ creators })} />}
          </div>
          <div className="shared-field">
            <span className="shared-field-label">{t('policy.arrival')}</span>
            <Segmented<SharedIntakeArrival>
              label={t('policy.arrival')}
              value={value.arrival}
              disabled={!owner}
              onChange={(arrival) => set({ arrival })}
              options={[
                { value: 'nobody', label: t('policy.arrivalNobody') },
                { value: 'creator', label: t('policy.arrivalCreator') },
                { value: 'people', label: t('policy.somePeople') },
              ]}
            />
            <p className="shared-consequence">{t(`policy.arrivalMeans.${value.arrival}`)}</p>
            {value.arrival === 'people' && (
              <PeoplePicker shared={shared} label={t('policy.arrival')} value={value.arrivalPeople} disabled={!owner} onChange={(arrivalPeople) => set({ arrivalPeople })} />
            )}
          </div>
          <Switch className="check shared-switch" checked={value.agents} disabled={!owner} onChange={(agents) => set({ agents })}>
            {t('policy.agents')}
          </Switch>
          {owner && (
            <div className="shared-section-actions">
              {save.error && (
                <span className="field-error" role="alert">
                  {sharedErrorWords(t, save.error)}
                </span>
              )}
              <button type="button" className="btn" data-testid="shared-policy-save" disabled={!changed || save.isPending} onClick={() => draft && save.mutate(draft)}>
                {t('policy.save')}
              </button>
            </div>
          )}
        </>
      )}
    </SharedSection>
  );
}
