import type { HarnessConflict, HarnessDecision, HarnessPlan, HarnessResolution } from '@claudio/shared';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tag } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { ModeBadge } from './parts';

type ConflictAnswer = 'ours' | 'theirs' | 'content';
type DecisionAnswer = 'ours' | 'theirs' | 'adopt';

/** What the plan calls a choice on an existing path, as the request names it */
const DECISION_ANSWER: Record<DecisionAnswer, HarnessResolution['answer']> = { ours: 'skip', theirs: 'replace', adopt: 'adopt' };

const CONFLICT_WORD = { ours: 'keep', theirs: 'take', content: 'edit' } as const;
const DECISION_WORD = { ours: 'skip', theirs: 'replace', adopt: 'adopt' } as const;
const DECISION_HINT = { ours: 'skipHint', theirs: 'replaceHint', adopt: 'adoptHint' } as const;


/**
 * What the plan cannot decide alone, drawn above the files (docs/plans/harnesses.md §4.1): the
 * conflicts of an update, which stop it until each has an answer, and the files that are already
 * there, which have a default (keep yours) the person may change. Each answer plans again, so what
 * the diff shows is always what the answers make.
 */
export function ReviewAnswers({
  plan,
  resolutions,
  onResolve,
  busy,
}: {
  plan: HarnessPlan;
  resolutions: readonly HarnessResolution[];
  onResolve: (resolution: HarnessResolution) => void;
  busy: boolean;
}) {
  const { t } = useTranslation('harness');
  // A conflict that has an answer leaves the plan, but its row stays where it is with its answer
  // pressed: a row that moved away under the finger would shift the page, and the next tap with it
  const remembered = useRef(new Map<string, HarnessConflict>());
  for (const conflict of plan.conflicts) remembered.current.set(conflict.claim, conflict);
  const conflicts = [...remembered.current.values()];
  const pending = plan.conflicts.length;
  if (conflicts.length === 0 && plan.decisions.length === 0) return null;
  return (
    <section className="h-answers" aria-label={t('review.answers.title')} aria-busy={busy}>
      <div className="h-answers-head">
        <h2 className="section-label">{t('review.answers.title')}</h2>
        {conflicts.length > 0 && (pending > 0 ? <Tag tone="warn">{t('review.answers.pendingCount', { count: pending, n: formatNumber(pending) })}</Tag> : <Tag tone="ok">{t('review.answers.allAnswered')}</Tag>)}
      </div>
      {conflicts.length > 0 && (
        <div className="h-answers-group">
          <span className="small muted">{t('review.answers.conflictsTitle')}</span>
          {conflicts.map((conflict) => (
            <ConflictRow key={conflict.claim} conflict={conflict} chosen={resolutions.find((r) => r.claim === conflict.claim)} onResolve={onResolve} />
          ))}
        </div>
      )}
      {plan.decisions.length > 0 && (
        <div className="h-answers-group">
          <span className="small muted">{t('review.answers.decisionsTitle')}</span>
          {plan.decisions.map((decision) => (
            <DecisionRow key={decision.claim} decision={decision} onResolve={onResolve} />
          ))}
        </div>
      )}
    </section>
  );
}

export function Choices<T extends string>({ label, options, chosen, onPick }: { label: string; options: readonly { id: T; text: string }[]; chosen: T | null; onPick: (id: T) => void }) {
  return (
    <div className="h-choices" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" className={`btn btn-small${chosen === option.id ? ' is-chosen' : ''}`} aria-pressed={chosen === option.id} onClick={() => onPick(option.id)}>
          {option.text}
        </button>
      ))}
    </div>
  );
}

function ConflictRow({ conflict, chosen, onResolve }: { conflict: HarnessConflict; chosen: HarnessResolution | undefined; onResolve: (resolution: HarnessResolution) => void }) {
  const { t } = useTranslation('harness');
  const [editing, setEditing] = useState(chosen?.answer === 'content');
  const [draft, setDraft] = useState(chosen?.content ?? conflict.merged ?? conflict.values?.next ?? '');
  const options = conflict.options.map((id) => ({ id, text: t(`review.answers.${CONFLICT_WORD[id]}`) }));
  const pick = (id: ConflictAnswer) => {
    if (id === 'content') setEditing(true);
    else {
      setEditing(false);
      onResolve({ claim: conflict.claim, answer: id });
    }
  };
  return (
    <div className="h-answer">
      <div className="h-answer-line">
        <span className="mono ellipsis">{conflict.path}</span>
        <ModeBadge mode={conflict.mode} />
      </div>
      {/* The engine's own words: what it found in the file, not copy of ours */}
      <p className="small muted">{conflict.detail}</p>
      {conflict.values && (
        <dl className="h-values">
          {(['base', 'current', 'next'] as const).map((key) => (
            <div key={key}>
              <dt className="small muted">{t(`review.answers.${key}`)}</dt>
              <dd className="x-cmd">{conflict.values?.[key]}</dd>
            </div>
          ))}
        </dl>
      )}
      <Choices label={t('review.answers.conflictOne', { path: conflict.path })} options={options} chosen={editing ? 'content' : (chosen?.answer as ConflictAnswer | undefined) ?? null} onPick={pick} />
      {editing && (
        <div className="h-edit">
          <label className="field field-area">
            <span className="sr-only">{t('review.answers.editLabel', { path: conflict.path })}</span>
            <textarea className="mono" rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
          </label>
          <span className="small muted">{t('review.answers.editHint')}</span>
          <button type="button" className="btn btn-small" onClick={() => onResolve({ claim: conflict.claim, answer: 'content', content: draft })}>
            {t('review.answers.useText')}
          </button>
        </div>
      )}
    </div>
  );
}

function DecisionRow({ decision, onResolve }: { decision: HarnessDecision; onResolve: (resolution: HarnessResolution) => void }) {
  const { t } = useTranslation('harness');
  const ids = decision.options.filter((id): id is DecisionAnswer => id === 'ours' || id === 'theirs' || id === 'adopt');
  const options = ids.map((id) => ({ id, text: t(`review.answers.${DECISION_WORD[id]}`) }));
  const chosen = ids.find((id) => id === decision.chosen) ?? null;
  return (
    <div className="h-answer">
      <div className="h-answer-line">
        <span className="mono ellipsis">{decision.path}</span>
        <ModeBadge mode={decision.mode} />
      </div>
      <p className="small muted">{decision.detail}</p>
      <Choices label={decision.path} options={options} chosen={chosen} onPick={(id) => onResolve({ claim: decision.claim, answer: DECISION_ANSWER[id] })} />
      {chosen && <span className="small muted">{t(`review.answers.${DECISION_HINT[chosen]}`)}</span>}
    </div>
  );
}
