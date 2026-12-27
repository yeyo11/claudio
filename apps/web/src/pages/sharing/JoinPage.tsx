import type { JoinSharedProjectResult, SharedProjectTicket } from '@claudio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Collapsible, Select } from '@claudio/ui/components/controls';
import { ICON_SM, Monogram } from '@claudio/ui/components/icons';
import { CopyButton, Empty, Field, Skeleton, usePageTitle } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { keys, useWorkItemList } from '../../api';
import { WorkItemKey } from '../../components/work-item-icons';
import { PageHeader } from '../../components/PageHeader';
import { isEnrolled, useMeshStatus } from '../../lib/api/me';
import { sharingApi, sharingKeys } from '../../lib/api/sharing';
import { meshOff } from '../../lib/me-model';
import { MyIntakeDialog } from '../home/sharing/Intake';
import { daysUntil, encodeRequest, joinHref, sharingRefusal, ticketIn, ticketProblem } from './codes';

/*
 * Joining a shared project (decisions 8.4 C and 8.5 B, docs/mesh-members-screen.md): a full page that
 * says, before anything is shared, which project and owner the invite is from, the role it gives,
 * which local checkout of the repository the project maps onto, and which of this person's own items
 * that checkout holds, since joining shares them too. Without an invite it is where one is pasted, and
 * where the person makes the request code they send the owner (8.2 C).
 */

/** How many of the person's own items the page lists before it says how many more */
const ITEMS_SHOWN = 5;

export function JoinPage() {
  const { t } = useTranslation('sharing');
  const [params] = useSearchParams();
  const ticket = ticketIn(params.get('ticket') ?? '');
  usePageTitle(t('join.pageTitle'));
  return (
    <div className="join-page">
      <Link to="/projects" className="join-back small muted">
        <ChevronLeft {...ICON_SM} />
        {t('join.back')}
      </Link>
      {ticket ? <Invite ticket={ticket} /> : <Paste />}
    </div>
  );
}

/** No invite yet: paste one, or make the code that asks for one */
function Paste() {
  const { t } = useTranslation('sharing');
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const found = ticketIn(text);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (found) navigate(joinHref(found));
  };
  return (
    <>
      <PageHeader title={t('join.pasteTitle')} subtitle={t('join.pasteSubtitle')} />
      <form className="card join-card" onSubmit={submit} noValidate data-testid="join-paste">
        <Field label={t('join.pasteLabel')} hint={<Trans t={t} i18nKey="join.pasteHint" components={{ mono: <span className="mono" /> }} />}>
          <textarea className="mono join-code" rows={4} value={text} spellCheck={false} autoComplete="off" placeholder="claudio-invite:1:…" onChange={(e) => setText(e.target.value)} data-testid="join-paste-input" />
        </Field>
        <p className={`people-problem ${tried && !found ? 'tone-warn' : 'is-empty'}`}>{tried && !found ? t('join.notAnInvite') : null}</p>
        <div className="join-actions">
          <button type="submit" className="btn btn-primary" data-testid="join-paste-open">
            {t('join.open')}
          </button>
        </div>
      </form>
      <RequestCode />
    </>
  );
}

/** "Pedir unirme": the person's id and name as one code, for the owner's invite dialog */
function RequestCode() {
  const { t } = useTranslation(['sharing', 'me']);
  const status = useMeshStatus();
  const identity = status.data?.identity;
  const off = meshOff(status.data);
  const code = isEnrolled(status.data) && identity?.person && identity.personName ? encodeRequest({ person: identity.person, name: identity.personName }) : null;
  return (
    <section className="card join-card" aria-labelledby="join-request-title" data-testid="join-request">
      <div className="card-head">
        <h2 id="join-request-title">{t('join.requestTitle')}</h2>
      </div>
      {code ? (
        <>
          <p className="small muted">{t('join.requestBody')}</p>
          <p className="mono small join-request-code" data-testid="join-request-code">
            {code}
          </p>
          <div className="join-actions">
            <CopyButton text={code} label={t('join.copyRequest')} shown named className="btn-small" />
          </div>
        </>
      ) : status.isPending ? (
        <Skeleton rows={2} />
      ) : (
        <p className="small muted">
          {off ? t('join.requestOff', { reason: t(`me:off.short.${off}`) }) : t('join.requestNoPerson')}{' '}
          {!off && (
            <Link to="/me" className="link">
              {t('people.goToMe')}
            </Link>
          )}
        </p>
      )}
    </section>
  );
}

function Invite({ ticket }: { ticket: string }) {
  const { t } = useTranslation(['sharing', 'me']);
  const status = useMeshStatus();
  const enrolled = isEnrolled(status.data);
  const inspect = useQuery({ queryKey: [...sharingKeys.all, 'inspect', ticket], queryFn: () => sharingApi.inspect(ticket), enabled: enrolled, retry: false, staleTime: 60_000 });
  if (status.isPending || (enrolled && inspect.isPending)) return <Skeleton rows={5} height={18} />;
  if (!enrolled) {
    const off = meshOff(status.data);
    return (
      <Empty
        illustration="team"
        title={t('join.notReadyTitle')}
        action={
          off ? undefined : (
            <Link to="/me" className="btn btn-primary">
              {t('people.goToMe')}
            </Link>
          )
        }
      >
        {off ? t('join.requestOff', { reason: t(`me:off.short.${off}`) }) : t('join.requestNoPerson')}
      </Empty>
    );
  }
  if (inspect.error || !inspect.data) {
    return (
      <Empty illustration="team" tone="bad" title={t('join.badTicketTitle')} action={<Link to="/projects/join" className="btn">{t('join.pasteAnother')}</Link>}>
        {inspect.error ? sharingRefusal(t, inspect.error) : null}
      </Empty>
    );
  }
  return <Preview ticket={ticket} info={inspect.data} />;
}

function Preview({ ticket, info }: { ticket: string; info: SharedProjectTicket }) {
  const { t } = useTranslation(['sharing', 'common']);
  const navigate = useNavigate();
  const client = useQueryClient();
  const free = info.checkouts.filter((c) => !c.shared);
  const [checkout, setCheckout] = useState(free[0]?.projectId ?? '');
  const [joined, setJoined] = useState<JoinSharedProjectResult | null>(null);
  // Once joined the ticket reads as used: behind the intake dialog that would look like a refusal
  const problem = joined ? null : ticketProblem(info);
  // Joining shares every item the checkout's project holds (docs/mesh-shared-projects.md): listed first.
  // The owner's own ticket shares none: the owner's board is shared already, and this one's rows are paired with it once it arrived
  const own = info.role === 'owner';
  const items = useWorkItemList(checkout || null, {}, problem === null && checkout !== '' && !own);
  const mine = items.data ?? [];
  const join = useMutation({
    mutationFn: () => sharingApi.join({ ticket, ...(free.length > 1 ? { projectId: checkout } : {}) }),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: sharingKeys.all });
      void client.invalidateQueries({ queryKey: keys.projects });
      setJoined(result);
    },
  });
  const days = daysUntil(info.expiresAt);
  // An invite past its date says so in the line below; the head does not count days it no longer has
  const from = info.expired || days === 0 ? t('join.fromExpired', { owner: info.ownerName, role: t(`roles.${info.role}`) }) : t('join.from', { owner: info.ownerName, role: t(`roles.${info.role}`), count: days, n: formatNumber(days) });
  const refusal = join.error ? sharingRefusal(t, join.error) : null;
  const finish = (projectId: string) => navigate(`/?project=${encodeURIComponent(projectId)}&view=board`);
  return (
    <>
      <PageHeader title={t('join.title', { name: info.name })} />
      <section className="card join-card join-preview" data-testid="join-preview" data-problem={problem ?? undefined}>
        <div className="join-project">
          <Monogram name={info.name} size={40} project />
          <span className="join-project-who">
            <span className="join-project-name">{info.name}</span>
            <span className="small muted">{from}</span>
          </span>
        </div>

        {problem ? (
          <p className="people-problem tone-warn join-problem" role="status" data-testid="join-problem">
            <TriangleAlert {...ICON_SM} aria-hidden />
            {t(`join.problem.${problem}`, { name: info.inviteeName, remote: info.remote ?? '' })}
          </p>
        ) : (
          <>
            <div className="join-checkout">
              {free.length > 1 ? (
                <div className="field">
                  <span className="field-label">{t('join.checkout')}</span>
                  <Select aria-label={t('join.checkout')} value={checkout} onChange={setCheckout} options={free.map((c) => ({ value: c.projectId, label: c.path, hint: c.name }))} />
                  <span className="field-hint">{t('join.checkoutsFound', { count: free.length, n: formatNumber(free.length) })}</span>
                </div>
              ) : (
                <div className="field">
                  <span className="field-label">{t('join.checkout')}</span>
                  <span className="mono join-path">{free[0]?.path}</span>
                </div>
              )}
            </div>
            <dl className="join-figures">
              {!own && (
                <div className="join-figure">
                  <dt className="small muted">{t('join.figureMine', { count: mine.length })}</dt>
                  <dd className="join-figure-value">{formatNumber(mine.length)}</dd>
                </div>
              )}
              <div className="join-figure">
                <dt className="small muted">{t('join.figureDays', { count: days })}</dt>
                <dd className="join-figure-value">{formatNumber(days)}</dd>
              </div>
            </dl>
            {own ? (
              <>
                <p className="small muted" data-testid="join-own">
                  {t('join.ownDevices')}
                </p>
                <p className="small" data-testid="join-own-revoke">
                  {t('join.ownRevoke')}
                </p>
                {/* How the two boards meet is there for whoever wants it, not in front of the one decision */}
                <Collapsible className="fold" title={t('join.ownPairingTitle')}>
                  <p className="small muted" data-testid="join-own-pairing">
                    {t('join.ownPairing')}
                  </p>
                </Collapsible>
              </>
            ) : mine.length > 0 ? (
              <>
                <div className="alert alert-warn join-shares" data-testid="join-shares">
                  <TriangleAlert size={16} strokeWidth={1.75} aria-hidden className="alert-icon" />
                  <div className="alert-body">
                    <strong>{t('join.shares', { count: mine.length, n: formatNumber(mine.length) })}</strong>
                    <div>{t('join.sharesHint')}</div>
                  </div>
                </div>
                <ul className="join-items" aria-label={t('join.itemsLabel')}>
                  {mine.slice(0, ITEMS_SHOWN).map((item) => (
                    <li key={item.id} className="join-item">
                      <WorkItemKey value={item.key} />
                      <span className="join-item-title">{item.title}</span>
                    </li>
                  ))}
                  {mine.length > ITEMS_SHOWN && <li className="small muted join-item-more">{t('join.more', { count: mine.length - ITEMS_SHOWN, n: formatNumber(mine.length - ITEMS_SHOWN) })}</li>}
                </ul>
              </>
            ) : (
              <p className="small muted">{t('join.noneOfYours')}</p>
            )}
          </>
        )}
        {refusal && (
          <p className="people-problem tone-bad" role="alert" data-testid="join-refused">
            {refusal}
          </p>
        )}
        <div className="join-actions">
          <Link to="/projects" className="btn">
            {t('common:actions.cancel')}
          </Link>
          {info.joinedAs && !joined ? (
            <button type="button" className="btn btn-primary" onClick={() => finish(info.joinedAs ?? '')}>
              {t('join.openJoined')}
            </button>
          ) : (
            <button type="button" className="btn btn-primary join-submit" disabled={problem !== null || joined !== null || join.isPending || !checkout} onClick={() => join.mutate()} data-testid="join-submit">
              {join.isPending ? t('join.joining') : t('join.submit')}
            </button>
          )}
        </div>
      </section>
      {joined && <MyIntakeDialog projectId={joined.shared.projectId} projectName={joined.shared.name} open onClose={() => finish(joined.shared.projectId)} />}
    </>
  );
}
