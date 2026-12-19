import type { SetSharedProjectApprovalRequest, SharedProject, SharedProjectApproval, SharedProjectApprovalRule } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { NumberInput } from '@claudio/ui/components/controls';
import { ICON_SM } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Field, Segmented, Skeleton } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { meshProjectKeys, meshProjectsApi, useApprovalRule } from '../../../lib/api/mesh-projects';

/*
 * The approval rule of a shared project's memory (decision 9.5 C: on the members screen, the
 * "Personas" tab). It sits beside who can approve: who approves decisions (every member who writes,
 * only the owner, or the owner and the people named) and how many approvals make one binding. Only the
 * owner changes it; the others read it as a sentence.
 */

/** The members who may approve under a rule: writers only, never a viewer or someone removed */
export function approversOf(rule: Pick<SharedProjectApprovalRule, 'approvers' | 'people'>, shared: Pick<SharedProject, 'owner' | 'members'>): string[] {
  const writers = shared.members.filter((m) => m.role === 'owner' || m.role === 'member').map((m) => m.person);
  if (rule.approvers === 'owner') return writers.filter((p) => p === shared.owner);
  if (rule.approvers === 'people') return writers.filter((p) => p === shared.owner || rule.people.includes(p));
  return writers;
}

type Approvers = SharedProjectApprovalRule['approvers'];

/**
 * The rule's controls, for the Personas tab to mount under its member list. `shared` is the project's
 * sharing (`GET /projects/:id/sharing`); the rule is read and written here.
 */
export function ApprovalRule({ projectId, shared }: { projectId: string; shared: SharedProject }) {
  const { t } = useTranslation('mesh');
  const toast = useToast();
  const queryClient = useQueryClient();
  const headingId = useId();
  const approval = useApprovalRule(projectId);
  const me = shared.members.find((m) => m.me);
  const owner = me?.person === shared.owner;
  const save = useMutation({
    mutationFn: (body: SetSharedProjectApprovalRequest) => meshProjectsApi.setApproval(projectId, body),
    onSuccess: (next: SharedProjectApproval) => {
      queryClient.setQueryData(meshProjectKeys.approval(projectId), next);
      void queryClient.invalidateQueries({ queryKey: meshProjectKeys.forYou });
    },
    onError: (error) => toast.error(t('approvalRule.saveFailed'), error),
  });

  const rule = approval.data?.rule;
  const body = (() => {
    if (approval.error && !approval.data) return <ErrorBox error={approval.error} />;
    if (!rule) return <Skeleton rows={2} height={20} />;
    const approvers = approversOf(rule, shared);
    const unmet = rule.required > approvers.length;
    const put = (patch: Partial<SetSharedProjectApprovalRequest>) => {
      const next: SetSharedProjectApprovalRequest = { approvers: rule.approvers, required: rule.required, ...(rule.approvers === 'people' ? { people: rule.people } : {}), ...patch };
      if (next.approvers !== 'people') delete next.people;
      save.mutate(next);
    };
    const others = shared.members.filter((m) => m.person !== shared.owner && (m.role === 'member' || m.role === 'owner'));
    if (!owner)
      return (
        <p className="small approval-rule-read">
          {t(`approvalRule.read.${rule.approvers}`, { count: rule.required, n: formatNumber(rule.required) })}
          {approval.data?.mayApprove && <span className="muted"> · {t('approvalRule.youApprove')}</span>}
        </p>
      );
    return (
      <div className="form approval-rule-form">
        <Field label={t('approvalRule.who')}>
          <Segmented<Approvers>
            label={t('approvalRule.who')}
            value={rule.approvers}
            disabled={save.isPending}
            onChange={(approvers) => put({ approvers, ...(approvers === 'people' ? { people: rule.people } : {}) })}
            options={[
              { value: 'members', label: t('approvalRule.members') },
              { value: 'owner', label: t('approvalRule.owner') },
              { value: 'people', label: t('approvalRule.people') },
            ]}
          />
        </Field>
        {rule.approvers === 'people' && (
          <div className="chips approval-rule-people" role="group" aria-label={t('approvalRule.pickPeople')}>
            {others.length === 0 && <span className="small muted">{t('approvalRule.noOthers')}</span>}
            {others.map((member) => {
              const on = rule.people.includes(member.person);
              return (
                <button
                  key={member.person}
                  type="button"
                  className={`chip ${on ? 'chip-on' : ''}`.trim()}
                  aria-pressed={on}
                  disabled={save.isPending}
                  onClick={() => put({ people: on ? rule.people.filter((p) => p !== member.person) : [...rule.people, member.person] })}
                >
                  {on ? <Check size={12} strokeWidth={2.2} aria-hidden /> : <PersonMark person={member.person} name={member.name} size={16} />}
                  {member.name}
                </button>
              );
            })}
          </div>
        )}
        <Field label={t('approvalRule.required')} hint={t('approvalRule.requiredHint', { count: approvers.length, n: formatNumber(approvers.length) })}>
          <NumberInput aria-label={t('approvalRule.required')} min={1} max={16} value={rule.required} disabled={save.isPending} onChange={(required) => required && put({ required })} />
        </Field>
        {unmet && (
          <p className="alert alert-warn small approval-rule-unmet" role="status">
            <TriangleAlert className="alert-icon" {...ICON_SM} />
            <span className="alert-body">{t('approvalRule.unmet', { count: approvers.length, n: formatNumber(approvers.length) })}</span>
          </p>
        )}
      </div>
    );
  })();

  return (
    <section className="approval-rule" aria-labelledby={headingId}>
      <h3 id={headingId} className="approval-rule-title">
        {t('approvalRule.title')}
      </h3>
      {approval.data && approval.data.proposed > 0 && <p className="small muted">{t('approvalRule.waiting', { count: approval.data.proposed, n: formatNumber(approval.data.proposed) })}</p>}
      {body}
    </section>
  );
}
