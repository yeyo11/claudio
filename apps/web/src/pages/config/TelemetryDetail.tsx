import type { TelemetryLedgerEntry, TelemetryState } from '@claudio/shared';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { CodeBlock } from '@claudio/ui/components/CodeBlock';
import { Collapsible } from '@claudio/ui/components/controls';
import { useToast } from '@claudio/ui/components/Toast';
import { Card, Empty, ErrorBox, Skeleton, Tag } from '@claudio/ui/components/ui';
import { formatDateTime, formatNumber } from '@claudio/ui/lib/format';
import { LockedNote } from '../../components/telemetry/Consent';
import { WhatIsSent } from '../../components/telemetry/WhatIsSent';
import { useSentReports, useTelemetry } from '../../lib/api/telemetry';
import { reportSubject, sendTestReport } from '../../lib/telemetry-report';

/** How many reports show before the rest are asked for: the server keeps 200 */
const PAGE = 20;

/** Status colours mean one thing each: only a report that left is done */
const STATE_TONE = { queued: 'muted', sending: 'muted', sent: 'ok', dropped: 'muted' } as const;

function Status({ state }: { state: TelemetryState }) {
  const { t } = useTranslation('telemetry');
  return (
    <Card title={t('status.title')}>
      <dl className="telemetry-status">
        <div>
          <dt>{t(`status.level.${state.level}`)}</dt>
          {/* A held level says why under it, which says more than where it came from */}
          {!state.forcedBy && <dd className="small muted">{t(`status.source.${state.source}`)}</dd>}
        </div>
      </dl>
      <LockedNote state={state} />
      {state.installId && (
        <p className="small muted">
          {t('installId.title')} <span className="mono telemetry-install-id">{state.installId}</span>
        </p>
      )}
    </Card>
  );
}

function Report({ entry }: { entry: TelemetryLedgerEntry }) {
  const { t } = useTranslation('telemetry');
  const subject = reportSubject(entry.event);
  return (
    <li className="telemetry-report" data-state={entry.state}>
      <Collapsible
        triggerClassName="telemetry-report-head"
        title={
          <>
            <span className="telemetry-report-time tnum">{formatDateTime(entry.createdAt)}</span>
            <span className="telemetry-report-what">
              {t(`ledger.kind.${entry.kind}`)}
              {subject && <span className="mono muted"> {subject}</span>}
            </span>
            <Tag tone={STATE_TONE[entry.state]}>{t(`ledger.state.${entry.state}`)}</Tag>
          </>
        }
      >
        {entry.event ? <CodeBlock header code={JSON.stringify(entry.event, null, 2)} lang="json" /> : <p className="small muted">{t('ledger.unreadable')}</p>}
      </Collapsible>
    </li>
  );
}

function Ledger({ state }: { state: TelemetryState }) {
  const { t } = useTranslation('telemetry');
  const toast = useToast();
  const { data, error, isLoading } = useSentReports();
  const [shown, setShown] = useState(PAGE);
  const list = useRef<HTMLUListElement>(null);
  const off = state.dsn === null;
  // Held off by the machine or the build: nobody can turn it on here, and the status card says why
  const locked = off && state.forcedBy !== undefined;
  // The button goes away with the last page, so focus moves to the first report it brought
  const showMore = () => {
    flushSync(() => setShown(shown + PAGE));
    list.current?.children[shown]?.querySelector('button')?.focus();
  };
  const rest = (data?.length ?? 0) - shown;
  return (
    <div data-setting="privacy.sent">
      <Card title={t('ledger.title')}>
        <p className="small muted">{t('ledger.intro')}</p>
        {!locked && (
          <div className="telemetry-test">
            <button
              type="button"
              className="btn btn-small"
              data-action="telemetry-test"
              disabled={off}
              onClick={() => {
                // The page cannot know whether it was kept: the list below is what shows that
                sendTestReport();
                toast.info(t('ledger.testDone'));
              }}
            >
              {t('ledger.test')}
            </button>
            <span className="small muted">{t(off ? 'ledger.testOff' : 'ledger.testHint')}</span>
          </div>
        )}
        <ErrorBox error={error} />
        {isLoading && <Skeleton rows={3} />}
        {data && data.length === 0 && <Empty title={t('ledger.empty')}>{t('ledger.emptyHint')}</Empty>}
        {data && data.length > 0 && (
          <ul ref={list} className="telemetry-reports">
            {data.slice(0, shown).map((entry) => (
              <Report key={entry.id} entry={entry} />
            ))}
          </ul>
        )}
        {rest > 0 && (
          <button type="button" className="btn btn-quiet btn-small telemetry-more" onClick={showMore}>
            {t('ledger.more', { n: formatNumber(Math.min(rest, PAGE)) })}
          </button>
        )}
      </Card>
    </div>
  );
}

/**
 * Settings → General → What we send: the level and where it came from, the id on error reports, what
 * is and is not sent, and each report of the last days as it left.
 */
export function TelemetryDetail() {
  const { data: state, error, isLoading } = useTelemetry();
  if (!state) {
    return (
      <>
        <ErrorBox error={error} />
        {isLoading && <Skeleton rows={6} />}
      </>
    );
  }
  return (
    <div className="settings-group settings-cards telemetry-detail">
      <Status state={state} />
      <Card>
        <WhatIsSent />
      </Card>
      <Ledger state={state} />
    </div>
  );
}
