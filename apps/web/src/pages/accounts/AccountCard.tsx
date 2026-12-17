import type { Account, AccountCreditsUse } from '@claudio/shared';
import { CircleCheck, CirclePause, FolderCog, LogIn, Star, Trash2, TriangleAlert, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MoreActions, type MenuItem } from '@claudio/ui/components/controls';
import { ICON_SM } from '@claudio/ui/components/icons';
import { usageTone } from '@claudio/ui/components/motion';
import { Tag } from '@claudio/ui/components/ui';
import { formatDateTime, formatPercent, timeAgo, toMs } from '@claudio/ui/lib/format';
import { AccountConfigLine } from './AccountConfigLine';
import { accountExhausted, accountName, canSignInAgain, creditsView, isDefaultAccount, onCredits, planOf, scopedRows, signInProblem, timeToReset, USAGE_MAX_AGE_MS, usagePct, windowRows, type ScopedRow, type WindowRow } from '../../lib/accounts';

/** `in 2 d 10 h`, or `back in 19 min` for a window that is spent: sentence case, never a title. */
function useResetText() {
  const { t } = useTranslation('accountsConfig');
  return (resetsAt: string | null, spent: boolean): string | null => {
    const left = timeToReset(resetsAt);
    if (left === null) return null;
    if (left === 0) return t('reset.now');
    return spent ? t('reset.back', { duration: left }) : t('reset.in', { duration: left });
  };
}

/** `paying`: the account's credits cover its spent plan, which the card's own tag says once */
function WindowMeter({ row, paying = false }: { row: WindowRow | ScopedRow; paying?: boolean }) {
  const { t } = useTranslation('accountsConfig');
  const resetText = useResetText();
  const spent = row.pct >= 100;
  // A spent window the account's credits cover is a price, not a stop: warn, with its word
  const tone = spent && paying ? 'warn' : usageTone(row.pct, spent);
  const label = 'model' in row ? t('window.scoped', { model: row.model }) : row.key === 'five_hour' ? t('window.fiveHour') : row.key === 'seven_day' ? t('window.sevenDay') : row.key;
  const reset = resetText(row.resetsAt, spent);
  return (
    <div className="account-meter">
      <div className="account-meter-head">
        <span className="account-meter-label">{label}</span>
        {/* Near the limit is a warning whatever the bar's colour: only a spent window is bad */}
        {spent ? <Tag tone={paying ? 'warn' : 'bad'}>{t(paying ? 'card.onCredits' : 'card.exhausted')}</Tag> : tone !== 'neutral' ? <Tag tone="warn">{t('card.runningHigh')}</Tag> : null}
        {reset && <span className="account-meter-reset">{reset}</span>}
        {row.resetsAt && <span className="sr-only">({formatDateTime(row.resetsAt)})</span>}
        <span className="account-meter-pct">
          {formatPercent(row.pct)}<span className="sr-only"> {t('card.used')}</span>
        </span>
      </div>
      <div className="meter-track" aria-hidden>
        <div className={`meter-fill ${tone === 'neutral' ? '' : `is-${tone}`}`.trim()} style={{ width: `${row.pct}%` }} />
      </div>
    </div>
  );
}

/**
 * The credits an account may spend beyond its plan: nothing until they were ever set up, then on, off
 * or at their cap, and whether Claudio's work may spend them (its credits setting). On credits, the
 * month's amount is always said beside the state: money is never a surprise.
 */
function CreditsLine({ account, use }: { account: Account; use: AccountCreditsUse }) {
  const { t } = useTranslation('accountsConfig');
  const view = creditsView(account.limits?.cli?.credits);
  if (!view) return null;
  if (view.kind === 'off') return <p className="account-credits tnum">{t('card.credits.none')}</p>;
  return (
    <p className="account-credits tnum">
      {view.limit ? t('card.credits.used', { used: view.used, limit: view.limit }) : t('card.credits.usedNoLimit', { used: view.used })}
      {view.kind === 'reached' && <Tag tone="warn">{t('card.credits.limitReached')}</Tag>}
      {view.kind === 'on' && <span className="account-credits-use">{t(`card.credits.use.${use}`)}</span>}
    </p>
  );
}

/** Whether a card says how old its reading is: only one older than the page's own "read … ago" can be trusted to, so a fresh one is not said twice. */
function readingStale(observedAt: string, now = Date.now()): boolean {
  const at = toMs(observedAt);
  return at === null || now - at > USAGE_MAX_AGE_MS;
}

/** One account: who it is, how much of each window it used and how old that reading is, and what can be done with it. */
export function AccountCard({
  account,
  creditsUse = 'never',
  current,
  preferred = false,
  busy,
  onToggle,
  onRemove,
  onPrefer,
  onSignInAgain,
  onSwitchConfig,
  onRepairConfig,
  onUseSharedItem,
  reservedFor,
  sameAs,
}: {
  account: Account;
  /** What Claudio's work may do with the account's usage credits (its credits setting) */
  creditsUse?: AccountCreditsUse;
  /** New work would start on this account */
  current: boolean;
  /** The person chose it as the account new work starts on while it has room */
  preferred?: boolean;
  busy: boolean;
  onToggle: () => void;
  onRemove: () => void;
  /** Makes it the preferred account; absent where no preference can be set */
  onPrefer?: () => void;
  onSignInAgain: () => void;
  /** Opens the mode switch to the other configuration; absent for the default account, which has no mode */
  onSwitchConfig?: () => void;
  onRepairConfig?: () => void;
  onUseSharedItem?: (item: string) => void;
  /** The projects whose rule keeps headroom on this account while they have work */
  reservedFor?: string;
  /** The names of the other accounts signed in as the same Claude account, as one list */
  sameAs?: string;
}) {
  const { t } = useTranslation(['accountsConfig', 'common']);
  const resetText = useResetText();
  const name = accountName(account);
  // A spent plan its credits pay for is `overage`: warn with its word, never the bad of a stop
  const paying = onCredits(account.limits);
  const exhausted = accountExhausted(account) && !paying;
  const pct = usagePct(account.limits);
  const backIn = exhausted || paying ? resetText(account.limits?.resetsAt ?? null, true) : null;
  // The plan tag already says "API key", so its kind is not said again
  const sub = [account.alias ? account.email : null, account.organization, account.kind !== 'api-key' ? t(`kind.${account.kind}`) : null].filter(Boolean).join(' · ');
  const plan = planOf(account);
  const planText = plan ? ('key' in plan ? t(`plan.${plan.key}`) : plan.raw) : null;
  const toggleLabel = account.enabled ? t('card.holdOut') : t('card.returnToRotation');
  const rows = [...windowRows(account.limits), ...scopedRows(account.limits)];
  const problem = signInProblem(account);

  // Hold out is the card's own button; the menu holds only what is not on the card
  const config = account.config;
  const menu: MenuItem[] = isDefaultAccount(account)
    ? []
    : [
        ...(config && onSwitchConfig
          ? [{ id: 'config', label: t(config.mode === 'shared' ? 'config.switchToOwn' : 'config.switchToShared'), icon: FolderCog, disabled: busy, onSelect: onSwitchConfig }]
          : []),
        { id: 'remove', label: t('card.remove'), icon: Trash2, destructive: true, disabled: busy, onSelect: onRemove },
      ];
  // Preferring one twin over the other changes nothing: they share one limit
  const canPrefer = onPrefer !== undefined && !preferred && account.enabled && account.signedIn && !sameAs;
  const classes = ['card', 'account-card', current ? 'grad-border glow-top is-active' : '', exhausted || problem ? 'is-exhausted' : ''].filter(Boolean).join(' ');

  return (
    <li className={classes}>
      <div className="account-head">
        <span className="account-avatar" aria-hidden>
          {name.charAt(0).toUpperCase()}
        </span>
        <span className="account-id">
          <span className="account-name">
            <span className="account-email">{name}</span>
            {planText && <Tag tone="muted">{planText}</Tag>}
            {preferred && <Tag tone="muted">{t('card.preferred')}</Tag>}
            {current && <span className="badge badge-grad">{t('card.inUse')}</span>}
            {isDefaultAccount(account) && <Tag tone="muted">{t('card.default')}</Tag>}
            {!account.enabled && <Tag tone="muted">{t('card.outOfRotation')}</Tag>}
            {problem ? (
              <Tag tone="bad">
                <TriangleAlert {...ICON_SM} /> {t(problem === 'expired' ? 'card.signInExpired' : 'card.signInIncomplete')}
              </Tag>
            ) : (
              !account.signedIn && <Tag tone="warn">{t('card.signedOut')}</Tag>
            )}
            {exhausted && <Tag tone="bad">{t('card.exhausted')}</Tag>}
            {paying && <Tag tone="warn">{t('card.onCredits')}</Tag>}
            {/* On the added card only: the CLI's own login has its notice, and enough tags already */}
            {sameAs && !isDefaultAccount(account) && (
              <Tag tone="warn" icon={Users}>
                {t('card.duplicate')}
              </Tag>
            )}
          </span>
          {sub && (
            <span className="account-sub">
              <span className="account-org" title={sub}>{sub}</span>
            </span>
          )}
        </span>
        {pct !== null && (
          <span className="account-figure">
            <span className={`account-figure-value ${exhausted ? 'text-bad' : paying ? 'text-warn' : current ? 'grad-text' : ''}`.trim()}>
              {formatPercent(100 - pct)}<span className="sr-only"> {t('card.free')}</span>
            </span>
            <span className="section-label" aria-hidden={!backIn}>
              {backIn ?? t('card.free')}
            </span>
          </span>
        )}
      </div>

      {problem && (
        <p className="account-notice small" role="status">
          {t(problem === 'expired' ? 'card.expiredHint' : 'card.incompleteHint')}
        </p>
      )}

      {sameAs && (
        <p className="account-notice is-warn small" role="status">
          {t('card.duplicateHint', { names: sameAs })}
        </p>
      )}

      <div className="account-meters">
        {rows.length > 0 ? (
          rows.map((row) => <WindowMeter key={row.key} row={row} paying={paying && !('model' in row)} />)
        ) : (
          <p className="muted small">{account.kind === 'api-key' ? t('card.noLimitsApiKey') : account.limits?.cli?.available === false ? t('card.noLimitsToken') : t('card.noUsage')}</p>
        )}
        <CreditsLine account={account} use={creditsUse} />
        {reservedFor && <p className="account-reserve small">{t('card.reservedFor', { projects: reservedFor })}</p>}
        {account.limits && readingStale(account.limits.observedAt) && (
          // The cache can be days old and a stream reading is as old as the run that sent it: an old one says how old
          <p className="muted small tnum" title={formatDateTime(account.limits.observedAt)}>
            {t(`card.source.${account.limits.source}`, { ago: timeAgo(account.limits.observedAt) })}
          </p>
        )}
      </div>

      {config && (
        <AccountConfigLine config={config} name={name} busy={busy} onRepair={() => onRepairConfig?.()} onUseShared={(item) => onUseSharedItem?.(item)} />
      )}

      <div className="account-foot">
        <span className="account-actions">
          {problem && canSignInAgain(account) && (
            <button type="button" className="btn btn-small btn-primary" onClick={onSignInAgain} disabled={busy} aria-label={t('card.signInAgainFor', { name })}>
              <LogIn {...ICON_SM} />
              <span className="account-action-text">{t('card.signInAgain')}</span>
            </button>
          )}
          {/* The added one goes, never the CLI's own login: removal is the existing one, with its confirmation */}
          {sameAs && !isDefaultAccount(account) && (
            <button type="button" className="btn btn-small" onClick={onRemove} disabled={busy} aria-label={t('card.removeDuplicateFor', { name })}>
              <Trash2 {...ICON_SM} />
              <span className="account-action-text">{t('card.removeDuplicate')}</span>
            </button>
          )}
          {canPrefer && (
            <button type="button" className="btn btn-small" onClick={onPrefer} disabled={busy} aria-label={t('card.preferFor', { name })}>
              <Star {...ICON_SM} />
              <span className="account-action-text">{t('card.prefer')}</span>
            </button>
          )}
          <button type="button" className="btn btn-small" onClick={onToggle} disabled={busy} aria-label={`${toggleLabel}: ${name}`}>
            {account.enabled ? <CirclePause {...ICON_SM} /> : <CircleCheck {...ICON_SM} />}
            <span className="account-action-text">{toggleLabel}</span>
          </button>
          {menu.length > 0 && <MoreActions label={t('card.more', { name })} title={name} entries={menu} className="account-more" />}
        </span>
      </div>
    </li>
  );
}
