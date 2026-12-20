import type { Project, SharedProject, SharedProjectApprovalRule } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NumberInput, Switch } from '@claudio/ui/components/controls';
import { ICON_SM } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { Segmented, Skeleton } from '@claudio/ui/components/ui';
import { formatList, formatNumber } from '@claudio/ui/lib/format';
import { meshProjectKeys } from '../../../lib/api/mesh-projects';
import { sharingApi, sharingKeys, useSharingApproval } from '../../../lib/api/sharing';
import type { TFunction } from 'i18next';
import { approversOf, MAX_REQUIRED, sharingRefusal } from '../../sharing/codes';

/** A button's words that change while it works, in one width: the other label holds the space unseen */
export function StableLabel({ shown, other }: { shown: string; other: string }) {
  return (
    <span className="people-stable-label">
      <span>{shown}</span>
      <span aria-hidden>{other}</span>
    </span>
  );
}

/*
 * "Aprobación de decisiones" (decision 9.5 C): who approves a decision or a memory entry of the shared
 * project, and how many approvals make it binding. It sits beside the people it names. The owner
 * changes it, a signed entry of the membership chain; everyone else reads it and whether they approve.
 */

const sameRule = (a: SharedProjectApprovalRule, b: SharedProjectApprovalRule) =>
  a.approvers === b.approvers && a.required === b.required && a.people.length === b.people.length && a.people.every((p) => b.people.includes(p));

export function ApprovalRuleCard({ project, shared, holdsKey }: { project: Project; shared: SharedProject; holdsKey: boolean }) {
  const { t } = useTranslation('sharing');
  const approval = useSharingApproval(project.id, true);
  if (approval.isPending) return <Skeleton rows={2} height={18} />;
  if (!approval.data) return null;
  const rule = approval.data.rule;
  return (
    <section className="card people-rule" aria-labelledby="people-rule-title" data-testid="people-rule">
      <div className="card-head">
        <h2 id="people-rule-title">{t('rule.title')}</h2>
        {approval.data.proposed > 0 && (
          <span className="people-rule-waiting tnum">{t('rule.waiting', { count: approval.data.proposed, n: formatNumber(approval.data.proposed) })}</span>
        )}
      </div>
      {/* A device without the person key cannot sign the rule: the owner reads it, and where to change it */}
      {shared.role === 'owner' && holdsKey ? (
        <RuleEditor project={project} shared={shared} rule={rule} />
      ) : (
        <RuleReader
          shared={shared}
          rule={rule}
          why={shared.role === 'owner' ? t('people.needsKeyRule') : approval.data.mayApprove ? t('rule.youApprove') : t('rule.ownerSets', { owner: shared.ownerName })}
        />
      )}
    </section>
  );
}

/**
 * The rule in one sentence, for whoever cannot change it: "Aprueba Yeyo; con 1 aprobación una decisión
 * obliga." The approvers are named (the person reading as "tú"), and the verb agrees with how many.
 */
export function ruleSentence(t: TFunction<'sharing'>, rule: SharedProjectApprovalRule, shared: SharedProject): string {
  const approvers = approversOf(rule, shared.members, shared.owner);
  const needed = t('rule.readNeeded', { count: rule.required, n: formatNumber(rule.required) });
  const only = approvers.length === 1 ? approvers[0] : undefined;
  if (rule.approvers !== 'members' && only?.me) return t('rule.readSentence', { approvers: t('rule.readYou'), needed });
  const who = rule.approvers === 'members' ? t('rule.whoWord.members') : formatList([...approvers].sort((a, b) => Number(a.me) - Number(b.me)).map((m) => (m.me ? t('rule.you') : m.name)));
  // "los miembros" is a plural word, whoever they are now
  const one = rule.approvers !== 'members' && only !== undefined;
  return t('rule.readSentence', { approvers: t('rule.readApprovers', { who, count: one ? 1 : 2 }), needed });
}

function RuleReader({ shared, rule, why }: { shared: SharedProject; rule: SharedProjectApprovalRule; why: string }) {
  const { t } = useTranslation('sharing');
  return (
    <div className="people-rule-read" data-testid="people-rule-read">
      <p className="people-rule-sentence">{ruleSentence(t, rule, shared)}</p>
      <p className="small muted">{why}</p>
    </div>
  );
}

/** "Some people" with nobody chosen is no rule at all: the server would refuse it */
export const ruleReady = (rule: SharedProjectApprovalRule): boolean => rule.approvers !== 'people' || rule.people.length > 0;

/**
 * The most approvals a rule may ask for: no more than the people who may approve, or no decision would
 * ever bind (the server refuses such a rule too). Never below 1, the least any rule asks.
 */
export const requiredCap = (approvers: number): number => Math.max(1, Math.min(MAX_REQUIRED, approvers));

/** Whether the owner can save the draft: a complete rule whose approvals some set of approvers can meet */
export const ruleSavable = (rule: SharedProjectApprovalRule, approvers: number): boolean => ruleReady(rule) && rule.required <= requiredCap(approvers);

function RuleEditor({ project, shared, rule }: { project: Project; shared: SharedProject; rule: SharedProjectApprovalRule }) {
  const { t } = useTranslation('sharing');
  const client = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<SharedProjectApprovalRule>(rule);
  // A rule saved elsewhere (another device of the owner's) replaces an untouched draft
  useEffect(() => setDraft(rule), [rule]);
  const save = useMutation({
    mutationFn: () => sharingApi.setApproval(project.id, { approvers: draft.approvers, required: draft.required, ...(draft.approvers === 'people' ? { people: draft.people } : {}) }),
    onSuccess: (next) => {
      client.setQueryData(sharingKeys.approval(project.id), next);
      // Who may approve decides what waits for the person
      void client.invalidateQueries({ queryKey: meshProjectKeys.forYou });
      toast.success(t('rule.saved'));
    },
  });
  const approvers = approversOf(draft, shared.members, shared.owner);
  const others = shared.members.filter((m) => m.role === 'member' && m.person !== shared.owner);
  const cap = requiredCap(approvers.length);
  // A draft can still ask for more than the cap: fewer people chosen, or a rule a removal left behind
  const unmeetable = draft.required > cap;
  const dirty = !sameRule(draft, rule);
  const problem = save.error ? sharingRefusal(t, save.error) : null;
  return (
    <div className="people-rule-edit">
      <div className="people-rule-field">
        <span className="field-label" id="people-rule-who">
          {t('rule.who')}
        </span>
        <Segmented
          label={t('rule.who')}
          value={draft.approvers}
          options={(['members', 'owner', 'people'] as const).map((value) => ({ value, label: t(`rule.approvers.${value}`) }))}
          onChange={(approvers) => setDraft((d) => ({ ...d, approvers, people: approvers === 'people' ? d.people : [] }))}
        />
      </div>
      {draft.approvers === 'people' && (
        <ul className="people-rule-people" aria-label={t('rule.peopleLabel')}>
          {others.length === 0 && <li className="small muted">{t('rule.nobodyElse')}</li>}
          {others.map((member) => (
            <li key={member.person} className="people-rule-person">
              <PersonMark person={member.person} name={member.name} size={24} />
              <span className="people-name">{member.name}</span>
              <Switch
                checked={draft.people.includes(member.person)}
                aria-label={t('rule.approves', { name: member.name })}
                onChange={(on) => setDraft((d) => ({ ...d, people: on ? [...d.people, member.person] : d.people.filter((p) => p !== member.person) }))}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="people-rule-required">
        <span className="people-rule-required-text">
          <span id="people-rule-required">{t('rule.required')}</span>
          <span className="small muted">{t('rule.ofApprovers', { count: approvers.length, n: formatNumber(approvers.length) })}</span>
        </span>
        <NumberInput
          compact
          value={draft.required}
          min={1}
          max={cap}
          aria-label={t('rule.required')}
          onChange={(value) => setDraft((d) => ({ ...d, required: Math.min(cap, Math.max(1, Math.round(value ?? 1))) }))}
        />
      </div>
      <p className={`people-problem ${unmeetable || !ruleReady(draft) ? 'tone-warn' : 'is-empty'}`} role={unmeetable || !ruleReady(draft) ? 'status' : undefined} data-testid="people-rule-unmeetable">
        {!ruleReady(draft) ? (
          <>
            <TriangleAlert {...ICON_SM} aria-hidden />
            {t('rule.pickSomeone')}
          </>
        ) : (
          unmeetable && (
            <>
              <TriangleAlert {...ICON_SM} aria-hidden />
              {t('rule.unmeetable', { count: approvers.length, n: formatNumber(approvers.length) })}
            </>
          )
        )}
      </p>
      {problem && (
        <p className="people-problem tone-bad" role="alert">
          {problem}
        </p>
      )}
      <div className="people-rule-actions">
        <button type="button" className="btn btn-small" disabled={!dirty || !ruleSavable(draft, approvers.length) || save.isPending} onClick={() => save.mutate()} data-testid="people-rule-save">
          <StableLabel shown={save.isPending ? t('rule.saving') : t('rule.save')} other={save.isPending ? t('rule.save') : t('rule.saving')} />
        </button>
      </div>
    </div>
  );
}
