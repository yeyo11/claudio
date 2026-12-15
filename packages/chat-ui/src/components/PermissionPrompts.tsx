import type { PermissionDecision, PermissionRequest, PermissionUpdate } from '@claudio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCheck, ChevronLeft, ChevronRight, ClipboardList, MessageCircleQuestion, Plug, ShieldQuestion, SkipForward, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router-dom';
import { upperFirst, useAgentName } from '../lib/agent';
import { describeWrite, previewLines, previewLoading, scheduleToCheck, templateLines, templateLoading, templateToShow } from '../lib/write-prompts';
import { modeLabel, toolKindLabel } from '../lib/wire-words';
import i18n from 'i18next';
import { chatKeys, useChatUi } from '../lib/context';
import { useChatPermissions } from '../lib/chats';
import { PROMPT_PARAM } from '../lib/permission-param';
import { questionAnswer } from '../lib/question-answer';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { ICON_SM } from '@claudio/ui/components/icons';
import { formatDateTimeIn, localTimeZone } from '@claudio/ui/lib/format';
import { RichText } from './Transcript';
import { RiskLine, useToolRisk } from './RiskTag';
import { ErrorBox, TabPanel, Tabs, useTabGroup } from '@claudio/ui/components/ui';

const promptDomId = (permissionId: string) => `prompt-${permissionId}`;

/** The shell command, the file, the url — whatever this particular tool is actually about. */
function summarize(request: PermissionRequest): string {
  const input = request.input;
  for (const key of ['command', 'file_path', 'path', 'url', 'pattern', 'query']) {
    const value = input[key];
    if (typeof value === 'string' && value) return value;
  }
  return JSON.stringify(input);
}

/** What accepting a suggestion would remember, in words. */
function describeSuggestion(update: PermissionUpdate): string {
  if (update.type === 'setMode' && typeof update.mode === 'string') return i18n.t('chat:permissions.switchTo', { mode: modeLabel(update.mode) });
  if (update.type === 'addRules' && Array.isArray(update.rules)) {
    const rules = (update.rules as Array<{ toolName?: string; ruleContent?: string }>).map((r) =>
      r.ruleContent ? `${r.toolName ?? ''}(${r.ruleContent})` : (r.toolName ?? ''),
    );
    return i18n.t('chat:permissions.alwaysAllow', { rules: rules.join(', ') });
  }
  if (update.type === 'addDirectories' && Array.isArray(update.directories)) return i18n.t('chat:permissions.allowDirectories', { directories: update.directories.join(', ') });
  return update.type;
}

/** One mutation per prompt; answering removes it from the list the panel polls. */
function useAnswer(request: PermissionRequest) {
  const queryClient = useQueryClient();
  const { client } = useChatUi();
  return useMutation({
    // `runId` on a request is the chat it belongs to
    mutationFn: (decision: PermissionDecision) => client.answerPermission(request.runId, request.id, decision),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.chatPermissions(request.runId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/**
 * What a schedule the assistant asks to create or change will do, from the server: its expression in
 * words and its next fires. A schedule runs later with nobody watching, so the person reads this
 * before answering. A line says it is being read while it loads; the lines are empty when the client
 * has no preview and when the read fails, since the expression itself is already in the prompt.
 * `reading` holds the answers back until the read has settled, either way (the request times out).
 */
function useScheduleLines(request: PermissionRequest): { lines: string[]; reading: boolean } {
  const { client } = useChatUi();
  const check = scheduleToCheck(request.toolName, request.input);
  const asks = check !== null && client.schedulePreview !== undefined;
  const preview = useQuery({
    queryKey: ['schedule-prompt-preview', check?.cron, check?.timezone ?? ''],
    queryFn: () => (client.schedulePreview && check ? client.schedulePreview(check.cron, check.timezone) : Promise.reject(new Error('no preview'))),
    enabled: asks,
    retry: false,
    staleTime: 60_000,
  });
  if (preview.data) return { lines: previewLines(preview.data, formatDateTimeIn, localTimeZone()), reading: false };
  const reading = asks && preview.isPending;
  return { lines: reading ? [previewLoading()] : [], reading };
}

/**
 * What a launch from a saved template will run with, from the server: the permission mode,
 * prompts, allowed tools, guards and checks the template stores, which the call does not repeat.
 * Like the schedule's preview it holds the answers back while it reads, and says nothing when the
 * client cannot read it or the read fails.
 */
function useTemplateLines(request: PermissionRequest): { lines: string[]; reading: boolean } {
  const { client } = useChatUi();
  const templateId = templateToShow(request.toolName, request.input);
  const asks = templateId !== null && client.orchestrationTemplate !== undefined;
  const template = useQuery({
    queryKey: ['template-prompt', templateId],
    queryFn: () => (client.orchestrationTemplate && templateId ? client.orchestrationTemplate(templateId) : Promise.reject(new Error('no template'))),
    enabled: asks,
    retry: false,
    staleTime: 10_000,
  });
  if (template.data) return { lines: templateLines(template.data.spec as unknown as Record<string, unknown>), reading: false };
  const reading = asks && template.isPending;
  return { lines: reading ? [templateLoading()] : [], reading };
}

/** Deny with a reason the model can read: one it can learn from beats one it can only retry blindly. */
function DenyReason({ value, onChange, disabled, placeholder }: { value: string; onChange: (v: string) => void; disabled: boolean; placeholder: string }) {
  return <input className="permission-reason" aria-label={placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} disabled={disabled} />;
}

function ToolPrompt({ request }: { request: PermissionRequest }) {
  const { t } = useTranslation('chat');
  const answer = useAnswer(request);
  const [reason, setReason] = useState('');
  // A write tool of the assistant is said in the person's words, and never offers to be remembered
  const write = describeWrite(request.toolName, request.input);
  // Said beside the input block, which is monospace and holds literals
  const schedule = useScheduleLines(request);
  const template = useTemplateLines(request);
  const beside = [...schedule.lines, ...template.lines];
  const reading = schedule.reading || template.reading;
  const suggestions = write ? [] : (request.suggestions ?? []);
  const described = request.description ?? request.input.description;
  const description = !write && typeof described === 'string' ? described : '';
  const risk = useToolRisk(request.toolName, request.input);
  const deny = () => answer.mutate({ behavior: 'deny', ...(reason.trim() ? { message: reason.trim() } : {}) });

  return (
    <li className="permission" id={promptDomId(request.id)} tabIndex={-1} aria-live="polite">
      <div className="permission-head">
        {write ? <Plug {...ICON_SM} aria-hidden /> : <ShieldQuestion {...ICON_SM} aria-hidden />}
        <strong>{write ? write.title : toolKindLabel(request.toolName)}</strong>
        {!write && <span className="muted small">{t('permissions.wantsToRun')}</span>}
      </div>
      <RiskLine risk={risk} />
      {/* A write is said in sentences, which wrap; a tool's raw input is a literal in mono, focusable so a long command can be scrolled sideways from the keyboard */}
      {write ? (
        write.detail && (
          <div className="permission-input is-prose" role="group" aria-label={t('permissions.whatItWantsToRun')}>
            {write.detail}
          </div>
        )
      ) : (
        <pre className="permission-input" role="group" aria-label={t('permissions.whatItWantsToRun')} tabIndex={0}>
          {summarize(request)}
        </pre>
      )}
      {description && <p className="muted small">{description}</p>}
      {beside.length > 0 && (
        <div className="permission-preview">
          {beside.map((line) => (
            <p key={line} className="muted small">
              {line}
            </p>
          ))}
        </div>
      )}
      <div className={reading ? 'permission-actions is-waiting' : 'permission-actions'}>
        <button type="button" className="btn btn-primary btn-small" disabled={answer.isPending} onClick={() => answer.mutate({ behavior: 'allow' })}>
          <Check {...ICON_SM} /> {t('permissions.allow')}
        </button>
        {suggestions.length > 0 && (
          <button
            type="button"
            className="btn btn-small"
            disabled={answer.isPending}
            onClick={() => answer.mutate({ behavior: 'allow', updatedPermissions: suggestions })}
          >
            <CheckCheck {...ICON_SM} /> {t('permissions.allowAnd', { what: suggestions.map(describeSuggestion).join('; ') })}
          </button>
        )}
        <button type="button" className="btn btn-danger btn-small" disabled={answer.isPending} onClick={deny}>
          <X {...ICON_SM} /> {t('permissions.deny')}
        </button>
        <DenyReason value={reason} onChange={setReason} disabled={answer.isPending} placeholder={t('permissions.denyReason')} />
      </div>
      <ErrorBox error={answer.error} />
    </li>
  );
}

interface Question {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: Array<{ label: string; description?: string }>;
}

/**
 * Arrow keys move through the options of a single-choice question. They only move focus: choosing
 * one advances to the next question, which would take focus away in the middle of the arrowing.
 */
function radioArrows(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]:not(:disabled)')];
  const at = radios.findIndex((r) => r === document.activeElement);
  const next = radios[(at + step + radios.length) % radios.length];
  if (at < 0 || !next) return;
  event.preventDefault();
  next.focus();
}

/** The question's panel is named by its tab when there are tabs, and is a plain block when there is one question. */
function Panel({ group, tab, tabbed, children }: { group: string; tab: string; tabbed: boolean; children: ReactNode }) {
  return tabbed ? (
    <TabPanel group={group} tab={tab} className="question">
      {children}
    </TabPanel>
  ) : (
    <div className="question">{children}</div>
  );
}

/**
 * `AskUserQuestion`: the CLI waits for the answers inside the tool call itself, so they travel back
 * as the call's input — `answers` maps each question to the chosen labels.
 *
 * One question at a time behind tabs: the model can ask several at once, and laid out together
 * they bury the conversation they are about.
 */
function QuestionPrompt({ request }: { request: PermissionRequest }) {
  const { t } = useTranslation('chat');
  const agent = useAgentName();
  const answer = useAnswer(request);
  const group = useTabGroup();
  const questions = (Array.isArray(request.input.questions) ? request.input.questions : []) as Question[];
  const [tab, setTab] = useState('0');
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  // A question skipped counts as settled; choosing or writing an answer to it takes the skip back
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');

  const index = Math.min(Number(tab), Math.max(questions.length - 1, 0));
  const current = questions[index];
  const valueOf = (q: Question) => [...(picked[q.question] ?? []), ...(other[q.question]?.trim() ? [other[q.question]?.trim() ?? ''] : [])];
  const settled = (q: Question) => valueOf(q).length > 0 || skipped.has(q.question);
  const unskip = (q: Question) => {
    if (!skipped.has(q.question)) return;
    const next = new Set(skipped);
    next.delete(q.question);
    setSkipped(next);
  };
  const answered = questions.filter((q) => valueOf(q).length > 0).length;
  const skippedCount = questions.filter((q) => valueOf(q).length === 0 && skipped.has(q.question)).length;
  const complete = questions.length > 0 && questions.every(settled);
  const go = (i: number) => setTab(String(Math.max(0, Math.min(i, questions.length - 1))));

  /** After a single choice, move on to the next question still open; stay put on the last one. */
  const advanceFrom = (i: number, justAnswered: string) => {
    const next = questions.findIndex((q, j) => j > i && q.question !== justAnswered && !settled(q));
    if (next !== -1) go(next);
  };
  const toggle = (q: Question, label: string) => {
    const chosen = picked[q.question] ?? [];
    unskip(q);
    if (q.multiSelect) {
      setPicked({ ...picked, [q.question]: chosen.includes(label) ? chosen.filter((l) => l !== label) : [...chosen, label] });
      return;
    }
    const off = chosen[0] === label;
    setOther({ ...other, [q.question]: '' });
    setPicked({ ...picked, [q.question]: off ? [] : [label] });
    if (!off) advanceFrom(index, q.question);
  };
  const submit = () =>
    answer.mutate({
      behavior: 'allow',
      updatedInput: questionAnswer(request.input, questions, (question) => valueOf({ question }), skipped),
    });
  /** A skip settles the question and brings up the next open one; the answers still go when the person sends them */
  const skip = (q: Question) => {
    const next = new Set(skipped).add(q.question);
    setPicked({ ...picked, [q.question]: [] });
    setOther({ ...other, [q.question]: '' });
    setSkipped(next);
    const open = questions.findIndex((o, j) => j !== index && valueOf(o).length === 0 && !next.has(o.question));
    if (open !== -1) go(open);
  };

  return (
    <li className="permission permission-question" id={promptDomId(request.id)} tabIndex={-1} aria-live="polite">
      <div className="permission-head">
        <MessageCircleQuestion {...ICON_SM} aria-hidden />
        <strong>{t('permissions.agentIsAsking', { agent: upperFirst(agent) })}</strong>
        {questions.length > 1 && (
          <span className="muted small">
            {t('permissions.answeredCount', { answered, total: questions.length })}
            {skippedCount > 0 && ` · ${t('permissions.skippedCount', { count: skippedCount })}`}
          </span>
        )}
      </div>
      {questions.length > 1 && (
        <Tabs
          inline
          label={t('permissions.questions')}
          group={group}
          value={String(index)}
          onChange={setTab}
          tabs={questions.map((q, i) => ({
            id: String(i),
            label: (
              <>
                {valueOf(q).length > 0 ? (
                  <>
                    <Check {...ICON_SM} className="text-ok" />
                    <span className="sr-only">{t('permissions.answered')}: </span>
                  </>
                ) : skipped.has(q.question) ? (
                  <>
                    <SkipForward {...ICON_SM} className="muted" />
                    <span className="sr-only">{t('permissions.skipped')}: </span>
                  </>
                ) : (
                  <span className="question-num">{i + 1}</span>
                )}
                {q.header || t('permissions.question', { n: i + 1 })}
              </>
            ),
          }))}
        />
      )}
      {current && (
        <Panel key={index} group={group} tab={String(index)} tabbed={questions.length > 1}>
          <p className="question-text">
            {current.question}
            {current.multiSelect && <span className="muted small"> · {t('permissions.pickAny')}</span>}
            {skipped.has(current.question) && <span className="muted small"> · {t('permissions.skipped')}</span>}
          </p>
          <div
            className="question-options"
            role={current.multiSelect ? 'group' : 'radiogroup'}
            aria-label={current.question}
            onKeyDown={current.multiSelect ? undefined : radioArrows}
          >
            {(current.options ?? []).map((o, at) => {
              const on = (picked[current.question] ?? []).includes(o.label);
              // One tab stop for the radios: the chosen one, or the first while none is
              const stop = current.multiSelect || on || ((picked[current.question] ?? []).length === 0 && at === 0);
              return (
                <button
                  key={o.label}
                  type="button"
                  role={current.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  tabIndex={stop ? 0 : -1}
                  className={`question-option ${on ? 'is-on' : ''} ${current.multiSelect ? 'is-multi' : ''}`}
                  disabled={answer.isPending}
                  onClick={() => toggle(current, o.label)}
                >
                  <span className="question-mark" aria-hidden>
                    {on && <Check {...ICON_SM} />}
                  </span>
                  <span className="question-label">
                    <span className="strong">{o.label}</span>
                    {o.description && <span className="muted small">{o.description}</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <input
            className="question-other"
            placeholder={t('permissions.otherAnswer')}
            aria-label={t('permissions.otherAnswerTo', { question: current.question })}
            value={other[current.question] ?? ''}
            disabled={answer.isPending}
            onChange={(e) => {
              const value = e.target.value;
              if (value.trim()) unskip(current);
              setOther({ ...other, [current.question]: value });
              // A written answer replaces the picked one where only one is allowed
              if (!current.multiSelect && value.trim()) setPicked({ ...picked, [current.question]: [] });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && valueOf(current).length) {
                e.preventDefault();
                if (complete) submit();
                else advanceFrom(index, current.question);
              }
            }}
          />
        </Panel>
      )}
      {declining ? (
        <div className="permission-actions">
          <DenyReason value={reason} onChange={setReason} disabled={answer.isPending} placeholder={t('permissions.declineReason')} />
          <button
            type="button"
            className="btn btn-danger btn-small"
            disabled={answer.isPending}
            // The default reasons are read by the model, not the person, so they stay in English
            onClick={() => answer.mutate({ behavior: 'deny', message: reason.trim() || 'The user declined to answer' })}
          >
            <X {...ICON_SM} /> {t('permissions.decline')}
          </button>
          <button type="button" className="btn btn-small" disabled={answer.isPending} onClick={() => setDeclining(false)}>
            {t('permissions.backToQuestions')}
          </button>
        </div>
      ) : (
        <div className="permission-actions question-footer">
          {questions.length > 1 && (
            <>
              <button type="button" className="btn btn-small" disabled={index === 0} onClick={() => go(index - 1)}>
                <ChevronLeft {...ICON_SM} /> {t('permissions.previous')}
              </button>
              <button type="button" className="btn btn-small" disabled={index === questions.length - 1} onClick={() => go(index + 1)}>
                {t('permissions.next')} <ChevronRight {...ICON_SM} />
              </button>
            </>
          )}
          {current && (
            <button type="button" className="btn btn-small question-skip" disabled={answer.isPending || skipped.has(current.question)} onClick={() => skip(current)}>
              <SkipForward {...ICON_SM} /> {t('permissions.skip')}
            </button>
          )}
          <span className="question-spacer" />
          <button type="button" className="btn btn-small" disabled={answer.isPending} onClick={() => setDeclining(true)}>
            <X {...ICON_SM} /> {t('permissions.decline')}
          </button>
          <button type="button" className="btn btn-primary btn-small" disabled={!complete || answer.isPending} onClick={submit}>
            <Check {...ICON_SM} /> {complete || questions.length === 1 ? t('permissions.answer') : t('permissions.answerProgress', { answered, total: questions.length })}
          </button>
        </div>
      )}
      <ErrorBox error={answer.error} />
    </li>
  );
}

/** `ExitPlanMode`: approving lets the model start working; rejecting keeps it planning, with feedback. */
function PlanPrompt({ request }: { request: PermissionRequest }) {
  const { t } = useTranslation('chat');
  const answer = useAnswer(request);
  const [feedback, setFeedback] = useState('');
  const plan = typeof request.input.plan === 'string' ? request.input.plan : summarize(request);

  return (
    <li className="permission permission-plan" id={promptDomId(request.id)} tabIndex={-1} aria-live="polite">
      <div className="permission-head">
        <ClipboardList {...ICON_SM} aria-hidden />
        <strong>{t('permissions.planReady')}</strong>
      </div>
      <div className="permission-plan-body" role="group" aria-label={t('permissions.plan')} tabIndex={0}>
        <RichText text={plan} />
      </div>
      <div className="permission-actions">
        <button type="button" className="btn btn-primary btn-small" disabled={answer.isPending} onClick={() => answer.mutate({ behavior: 'allow' })}>
          <Check {...ICON_SM} /> {t('permissions.approve')}
        </button>
        <Tooltip content={t('permissions.approveAcceptEditsHint')}>
          <button
            type="button"
            className="btn btn-small"
            disabled={answer.isPending}
            onClick={() => answer.mutate({ behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] })}
          >
            <CheckCheck {...ICON_SM} /> {t('permissions.approveAcceptEdits')}
          </button>
        </Tooltip>
        <button
          type="button"
          className="btn btn-danger btn-small"
          disabled={answer.isPending}
          onClick={() => answer.mutate({ behavior: 'deny', message: feedback.trim() || 'The user wants to keep planning' })}
        >
          <X {...ICON_SM} /> {t('permissions.keepPlanning')}
        </button>
        <DenyReason value={feedback} onChange={setFeedback} disabled={answer.isPending} placeholder={t('permissions.planFeedback')} />
      </div>
      <ErrorBox error={answer.error} />
    </li>
  );
}

function Prompt({ request }: { request: PermissionRequest }) {
  if (request.toolName === 'AskUserQuestion') return <QuestionPrompt request={request} />;
  if (request.toolName === 'ExitPlanMode') return <PlanPrompt request={request} />;
  return <ToolPrompt request={request} />;
}

/**
 * What the chat is holding until someone decides: tool calls, questions, plans. Fetched rather than
 * pushed: a request that arrives while the page is closed must still be waiting when it opens. The
 * event feed says when the list changes; a slow poll only covers the feed being down.
 */
export function PermissionPrompts({ chatId, live }: { chatId: string; live: boolean }) {
  const { t } = useTranslation('chat');
  const { data } = useChatPermissions(chatId, live);

  // A notification links to its prompt: bring it into view once per visit, not on every refetch
  const { key } = useLocation();
  const wanted = useSearchParams()[0].get(PROMPT_PARAM);
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!wanted || !data) return;
    const element = document.getElementById(promptDomId(wanted));
    const visit = `${key}:${wanted}`;
    if (!element || shownFor.current === visit) return;
    shownFor.current = visit;
    element.scrollIntoView({ block: 'center' });
    element.focus({ preventScroll: true });
  }, [data, wanted, key]);

  if (!data?.length) return null;
  return (
    <section className="permission-list" aria-label={t('permissions.waitingForYou')}>
      <ul>
        {data.map((request) => (
          <Prompt key={request.id} request={request} />
        ))}
      </ul>
    </section>
  );
}
