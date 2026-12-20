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
import { approversOf, MAX_REQUIRED, sharingErrorWords } from '../../sharing/codes';

/*
 * "Aprobación de decisiones" (decision 9.5 C): who approves a decision or a memory entry of the shared
 * project, and how many approvals make it binding. It sits beside the people it names. The owner
 * changes it, a signed entry of the membership chain; everyone else reads it and whether they approve.
 */

const sameRule = (a: SharedProjectApprovalRule, b: SharedProjectApprovalRule) =>
  a.approvers === b.approvers && a.required === b.required && a.people.length === b.people.length && a.people.every((p) => b.people.includes(p));

export function ApprovalRuleCard({ project, shared }: { project: Project; shared: SharedProject }) {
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
      {shared.role === 'owner' ? <RuleEditor project={project} shared={shared} rule={rule} /> : <RuleReader shared={shared} rule={rule} mayApprove={approval.data.mayApprove} />}
    </section>
  );
}

/** What the rule says, in a sentence, for whoever cannot change it */
function RuleReader({ shared, rule, mayApprove }: { shared: SharedProject; rule: SharedProjectApprovalRule; mayApprove: boolean }) {
  const { t } = useTranslation('sharing');
  const who = rule.approvers === 'people' ? formatList(approversOf(rule, shared.members, shared.owner).map((m) => m.name)) : t(`rule.whoWord.${rule.approvers}`);
  return (
    <div className="people-rule-read" data-testid="people-rule-read">
      <p className="people-rule-sentence">{t('rule.sentence', { who, count: rule.required, n: formatNumber(rule.required) })}</p>
      <p className="small muted">{mayApprove ? t('rule.youApprove') : t('rule.ownerSets', { owner: shared.ownerName })}</p>
    </div>
  );
}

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
  const unmeetable = draft.required > approvers.length;
  const dirty = !sameRule(draft, rule);
  const problem = save.error ? (sharingErrorWords(t, save.error) ?? save.error.message) : null;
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
          max={MAX_REQUIRED}
          aria-label={t('rule.required')}
          onChange={(value) => setDraft((d) => ({ ...d, required: Math.min(MAX_REQUIRED, Math.max(1, Math.round(value ?? 1))) }))}
        />
      </div>
      <p className={`people-problem ${unmeetable ? 'tone-warn' : 'is-empty'}`} role={unmeetable ? 'status' : undefined} data-testid="people-rule-unmeetable">
        {unmeetable && (
          <>
            <TriangleAlert {...ICON_SM} aria-hidden />
            {t('rule.unmeetable', { count: approvers.length, n: formatNumber(approvers.length) })}
          </>
        )}
      </p>
      {problem && (
        <p className="people-problem tone-bad" role="alert">
          {problem}
        </p>
      )}
      <div className="people-rule-actions">
        <button type="button" className="btn btn-small" disabled={!dirty || save.isPending} onClick={() => save.mutate()} data-testid="people-rule-save">
          {save.isPending ? t('rule.saving') : t('rule.save')}
        </button>
      </div>
    </div>
  );
}
