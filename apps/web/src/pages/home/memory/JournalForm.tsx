import type { CreateJournalEntryRequest, JournalEntry } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ListPlus, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, keys } from '../../../api';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { Segmented } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { useSharing } from '../../../lib/api/mesh-projects';
import { entryTitle } from './DecisionCard';

/** What a decision's form holds once "Add structure" opens it */
export interface Structure {
  title: string;
  context: string;
  decided: string;
  rejected: Array<{ option: string; why: string }>;
}

const EMPTY_STRUCTURE: Structure = { title: '', context: '', decided: '', rejected: [] };

/** The most options a decision keeps as rejected, as the log does */
const MAX_REJECTED = 32;

/** The request the form makes: free text, or the structure, with the decision it replaces */
export function journalRequest(kind: 'decision' | 'note', text: string, structure: Structure | null, supersedes: string | null): CreateJournalEntryRequest {
  if (kind === 'note') return { kind, text: text.trim() };
  if (!structure) return { kind, text: text.trim(), ...(supersedes ? { supersedes } : {}) };
  const rejected = structure.rejected.map((r) => ({ option: r.option.trim(), why: r.why.trim() || null })).filter((r) => r.option);
  return {
    kind,
    ...(structure.title.trim() ? { title: structure.title.trim() } : {}),
    ...(structure.context.trim() ? { context: structure.context.trim() } : {}),
    decided: structure.decided.trim(),
    ...(rejected.length ? { rejected } : {}),
    ...(supersedes ? { supersedes } : {}),
  };
}

/**
 * "Add to the journal" (decision 9.4): a note, or a decision as free text with an optional "Add
 * structure" that opens its title, context, what was decided and the options rejected. In a shared
 * project a decision is proposed, and binds once the approval rule's approvals are in. `supersedes`
 * proposes one that replaces a binding decision; `proposal` turns a chat's draft for the journal into
 * the person's own decision (9.4 C: the agent drafts, a person proposes).
 */
export function AddJournalDialog({
  projectId,
  onClose,
  supersedes = null,
  proposal = null,
}: {
  projectId: string;
  onClose: () => void;
  supersedes?: JournalEntry | null;
  proposal?: { id: string; text: string } | null;
}) {
  const { t } = useTranslation(['home', 'mesh', 'common']);
  const qc = useQueryClient();
  const toast = useToast();
  const sharing = useSharing(projectId);
  const shared = Boolean(sharing.data?.shared);
  const fixedDecision = Boolean(supersedes || proposal);
  const [kind, setKind] = useState<'decision' | 'note'>('decision');
  const [text, setText] = useState(proposal?.text ?? '');
  const [structure, setStructure] = useState<Structure | null>(proposal ? { ...EMPTY_STRUCTURE, decided: proposal.text } : null);
  const request = journalRequest(kind, text, structure, supersedes?.id ?? null);
  const ready = structure && kind === 'decision' ? Boolean(structure.decided.trim()) : Boolean(text.trim());
  const add = useMutation({
    mutationFn: async () => {
      if (!proposal) {
        await api.addJournalEntry(projectId, request);
        return;
      }
      const { title, context, decided, rejected } = request;
      await api.approveMemoryProposal(proposal.id, { decision: { ...(title ? { title } : {}), ...(context ? { context } : {}), ...(decided ? { decided } : {}), ...(rejected ? { rejected } : {}) } });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.journal(projectId) });
      if (proposal) void qc.invalidateQueries({ queryKey: keys.memoryProposalsOf(projectId) });
      onClose();
    },
    onError: (error) => toast.error(t('memoryTab.journal.addFailed'), error),
  });
  // "Add structure" goes away as the fields appear: the title takes the focus it held
  const titleRef = useRef<HTMLInputElement>(null);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    if (opening && structure) {
      titleRef.current?.focus();
      setOpening(false);
    }
  }, [opening, structure]);
  const set = (patch: Partial<Structure>) => setStructure((current) => ({ ...(current ?? EMPTY_STRUCTURE), ...patch }));
  const rejected = structure?.rejected ?? [];
  const proposes = shared && kind === 'decision';
  return (
    <Dialog
      title={supersedes ? t('mesh:memory.supersedeTitle') : proposal ? t('mesh:memory.fromChatTitle') : t('memoryTab.journal.addTitle')}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={!ready || add.isPending} onClick={() => add.mutate()}>
            {proposes ? t('mesh:memory.propose') : t('memoryTab.journal.add')}
          </button>
        </>
      }
    >
      <div className="form journal-form">
        {supersedes && <p className="small muted journal-form-replaces">{t(shared ? 'mesh:memory.replacesTitle' : 'mesh:memory.replacesTitleLocal', { title: entryTitle(supersedes) })}</p>}
        {!fixedDecision && (
          <Segmented<'decision' | 'note'>
            label={t('memoryTab.journal.kindLabel')}
            value={kind}
            onChange={setKind}
            options={[
              { value: 'decision', label: t('memoryTab.journal.kind.decision') },
              { value: 'note', label: t('memoryTab.journal.kind.note') },
            ]}
          />
        )}
        {kind === 'decision' && structure ? (
          <>
            <label className="field">
              <span className="field-label">{t('mesh:memory.form.title')}</span>
              <input ref={titleRef} data-autofocus value={structure.title} onChange={(e) => set({ title: e.target.value })} />
              <span className="field-hint">{t('mesh:memory.form.titleHint')}</span>
            </label>
            <label className="field">
              <span className="field-label">{t('mesh:memory.context')}</span>
              <textarea rows={2} value={structure.context} onChange={(e) => set({ context: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">{t('mesh:memory.decided')}</span>
              <textarea rows={3} value={structure.decided} onChange={(e) => set({ decided: e.target.value })} />
              <span className={`field-hint ${structure.decided.trim() === '' ? '' : 'field-hint-reserved'}`.trim()}>{t('mesh:memory.form.decidedHint')}</span>
            </label>
            <div className="field journal-form-rejected" role="group" aria-labelledby="journal-form-rejected">
              <span id="journal-form-rejected" className="field-label">
                {t('mesh:memory.rejected')}
              </span>
              {rejected.map((option, index) => (
                <div key={index} className="journal-form-option">
                  <input
                    aria-label={t('mesh:memory.form.option', { n: formatNumber(index + 1) })}
                    placeholder={t('mesh:memory.form.optionPlaceholder')}
                    value={option.option}
                    onChange={(e) => set({ rejected: rejected.map((r, i) => (i === index ? { ...r, option: e.target.value } : r)) })}
                  />
                  <input
                    aria-label={t('mesh:memory.form.why', { n: formatNumber(index + 1) })}
                    placeholder={t('mesh:memory.form.whyPlaceholder')}
                    value={option.why}
                    onChange={(e) => set({ rejected: rejected.map((r, i) => (i === index ? { ...r, why: e.target.value } : r)) })}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={t('mesh:memory.form.removeOption', { n: formatNumber(index + 1) })}
                    onClick={() => set({ rejected: rejected.filter((_, i) => i !== index) })}
                  >
                    <X {...ICON_SM} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn btn-small btn-quiet journal-form-add-option"
                disabled={rejected.length >= MAX_REJECTED}
                onClick={() => set({ rejected: [...rejected, { option: '', why: '' }] })}
              >
                <Plus {...ICON_SM} />
                {t('mesh:memory.form.addOption')}
              </button>
            </div>
          </>
        ) : (
          <label className="field">
            <span className="field-label">{kind === 'decision' ? t('memoryTab.journal.decisionLabel') : t('memoryTab.journal.noteLabel')}</span>
            <textarea data-autofocus rows={4} value={text} onChange={(e) => setText(e.target.value)} />
            <span className="field-hint">{proposes ? t('mesh:memory.form.proposeHint') : t('memoryTab.journal.addHint')}</span>
          </label>
        )}
        {kind === 'decision' && !structure && (
          <button
            type="button"
            className="btn btn-small btn-quiet journal-form-structure"
            onClick={() => {
              setStructure({ ...EMPTY_STRUCTURE, decided: text });
              setOpening(true);
            }}
          >
            <ListPlus {...ICON_SM} />
            {t('mesh:memory.form.addStructure')}
          </button>
        )}
      </div>
    </Dialog>
  );
}
