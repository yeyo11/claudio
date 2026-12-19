import type { MeshEnrolRequest, MeshProfileItemView } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info, Minus, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@claudio/ui/components/controls/Toggle';
import { Dialog } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { CopyButton, ErrorBox } from '@claudio/ui/components/ui';
import { formatCountdown, formatNumber } from '@claudio/ui/lib/format';
import { ApiRequestError } from '../../api';
import { QrCode } from '../../components/QrCode';
import { meApi, meKeys, useEnrolPending } from '../../lib/api/me';
import { CODE_DIGITS, MAX_WRONG_CODES, secondsUntil, takesByDefault, takesOf } from '../../lib/me-model';
import { CodeBoxes } from './CodeBoxes';
import { WaitLabel, waitStates } from './WaitLabel';
import { meErrorWords } from './words';

/** A clock for countdowns, ticking once a second while it is needed */
export function useNow(active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [active]);
  return now;
}

/**
 * "Vincular un dispositivo" on the device that is already the person's (decision 1.2 A): it opens the
 * enrolment window and shows the QR with its countdown, then, once the new device asks, the two
 * steps of approving it. Closing the dialog closes the window, so no request is taken unseen.
 */
export function LinkDialog({ qr, thisDevice, profile, onClose, device = null }: { qr: string | null; thisDevice: string; profile: MeshProfileItemView[] | undefined; onClose: () => void; device?: string | null }) {
  const { t } = useTranslation('me');
  const queryClient = useQueryClient();
  const [expiresMs, setExpiresMs] = useState<number | null>(null);
  const open = useMutation({
    mutationFn: () => meApi.enrolOpen(),
    onSuccess: (window) => {
      setExpiresMs(window.expiresMs);
      // The QR is part of the status only while the window is open
      void queryClient.invalidateQueries({ queryKey: meKeys.status });
    },
  });
  const pending = useEnrolPending(expiresMs !== null);
  const now = useNow(expiresMs !== null);
  // The request the person chose from the page's list; otherwise the oldest one still in time
  const [chosen, setChosen] = useState<string | null>(device);

  useEffect(() => {
    open.mutate();
    // Opened once, with the dialog; closing it closes the window
  }, []);

  const close = () => {
    void meApi.enrolClose().catch(() => undefined);
    void queryClient.invalidateQueries({ queryKey: meKeys.status });
    onClose();
  };

  const requests = (pending.data ?? []).filter((r) => r.expiresMs > now);
  const request = requests.find((r) => r.device === chosen) ?? requests[0];
  if (request) {
    return <ApproveSteps key={request.device} request={request} thisDevice={thisDevice} profile={profile} onDone={close} onBack={() => setChosen(null)} />;
  }

  const left = expiresMs === null ? null : secondsUntil(expiresMs, now);
  return (
    <Dialog
      title={t('link.title')}
      onClose={close}
      width={480}
      footer={
        <button type="button" className="btn" onClick={close} data-testid="me-link-close">
          {t('link.closeWindow')}
        </button>
      }
    >
      <div className="me-link" data-testid="me-link">
        {open.error ? <ErrorBox error={open.error} title={meErrorWords(t, open.error) ?? t('link.openFailed')} /> : null}
        <div className="me-link-row">
          <div className="me-link-qr">{qr ? <QrCode text={qr} label={t('link.qrLabel')} /> : <span className="me-link-qr-wait" aria-hidden />}</div>
          <div className="me-link-text">
            <p>{t('link.body')}</p>
            {left !== null && (
              <p className="small muted tnum" data-testid="me-link-countdown">
                {left === 0 ? t('link.expired') : t('link.expires', { time: formatCountdown(left) })}
              </p>
            )}
            {qr && <CopyButton text={qr} label={t('link.copy')} shown named className="btn-small" />}
          </div>
        </div>
        <p className="me-link-wait small muted">
          <Info {...ICON_SM} />
          <span>{left === 0 ? t('link.expiredHint') : t('link.waiting')}</span>
        </p>
        {left === 0 && (
          <button type="button" className="btn btn-small" onClick={() => open.mutate()} data-testid="me-link-again">
            {t('link.again')}
          </button>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Approving a waiting device, in two steps: the code it shows with whether it may manage devices
 * (decisions 1.3 A and 1.4 A), then what it takes from this person's other devices (1.8 A). The code
 * is checked by the daemon on Approve; a wrong one brings the first step back with the tries left.
 */
export function ApproveSteps({ request, thisDevice, profile, onDone, onBack }: { request: MeshEnrolRequest; thisDevice: string; profile: MeshProfileItemView[] | undefined; onDone: () => void; onBack: () => void }) {
  const { t } = useTranslation('me');
  const toast = useToast();
  const queryClient = useQueryClient();
  const now = useNow();
  const [step, setStep] = useState<1 | 2>(1);
  const [code, setCode] = useState('');
  const [withKey, setWithKey] = useState(false);
  // What the new device takes (step 2): on by default, as on any new device
  const [tools, setTools] = useState(true);
  const [settings, setSettings] = useState(true);
  const [wrong, setWrong] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  const approve = useMutation({
    mutationFn: () => meApi.enrolApprove({ device: request.device, code, withPersonKey: withKey, takes: takesOf({ tools, settings }) }),
    onSuccess: () => {
      toast.success(t('approve.done', { name: request.name }));
      void queryClient.invalidateQueries({ queryKey: meKeys.all });
      onDone();
    },
    onError: (err) => {
      if (err instanceof ApiRequestError && err.code === 'mesh-wrong-code') {
        const count = wrong + 1;
        setWrong(count);
        setCode('');
        setStep(1);
        // The third wrong code refuses the request: the dialog goes back to waiting, and says why
        if (count >= MAX_WRONG_CODES) toast.error(t('approve.refused'));
        setProblem(count >= MAX_WRONG_CODES ? t('approve.refused') : t('approve.wrongCode', { count: MAX_WRONG_CODES - count, n: formatNumber(MAX_WRONG_CODES - count) }));
        void queryClient.invalidateQueries({ queryKey: meKeys.pending });
        return;
      }
      setProblem(meErrorWords(t, err) ?? t('approve.failed'));
      void queryClient.invalidateQueries({ queryKey: meKeys.pending });
    },
  });
  const deny = useMutation({
    mutationFn: () => meApi.enrolDeny(request.device),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: meKeys.pending });
      onBack();
    },
  });

  const left = secondsUntil(request.expiresMs, now);
  const busy = approve.isPending || deny.isPending;
  const takes = takesByDefault(profile);
  const from = request.address ? request.address.replace(/:\d+$/, '') : null;

  const head = (
    <div className="me-approve-head">
      <DeviceMark device={request.device} name={request.name} size={40} />
      <span className="me-approve-who">
        <span className="me-approve-name">{t('approve.wants', { name: request.name })}</span>
        <span className="small muted tnum">
          {[from ? t('approve.from', { address: from }) : null, left === 0 ? t('approve.expired') : t('approve.expires', { time: formatCountdown(left) })].filter(Boolean).join(' · ')}
        </span>
      </span>
    </div>
  );

  if (step === 1) {
    return (
      <Dialog
        title={t('approve.title', { name: request.name, step: 1, of: 2 })}
        onClose={onDone}
        width={480}
        footer={
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => deny.mutate()} data-testid="me-approve-deny">
              {t('approve.deny')}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy || code.length !== CODE_DIGITS || left === 0} onClick={() => setStep(2)} data-testid="me-approve-next">
              {t('approve.next')}
            </button>
          </>
        }
      >
        <div className="me-approve" data-testid="me-approve" data-step="1">
          {head}
          <p className="muted">{t('approve.typeCode', { name: request.name })}</p>
          <CodeBoxes value={code} onChange={setCode} invalid={problem !== null && wrong > 0} disabled={busy} label={t('approve.code')} />
          {/* The line is always there, so a wrong code moves nothing under it */}
          <p className={`me-problem tone-warn ${problem ? '' : 'is-empty'}`.trim()} role="alert" data-testid={problem ? 'me-approve-problem' : undefined}>
            {problem && (
              <>
                <TriangleAlert {...ICON_SM} />
                <span>{problem}</span>
              </>
            )}
          </p>
          <div className="me-switch-row">
            <span className="me-switch-text">
              <span>{t('approve.withKey')}</span>
              <span className="small muted">{t('approve.withKeyHint')}</span>
            </span>
            <Switch checked={withKey} onChange={setWithKey} aria-label={t('approve.withKey')} disabled={busy} />
          </div>
        </div>
      </Dialog>
    );
  }

  // Each kind the new device may take, with its switch; secrets have none here, they are its own to switch on
  const takeRow = (label: string, detail: string | null, testid: string, control: ReactNode) => (
    <li className="me-take" data-testid={testid}>
      <span className="me-take-text">
        <span>{label}</span>
        {detail && <span className="small muted">{detail}</span>}
      </span>
      {control}
    </li>
  );

  return (
    <Dialog
      title={t('approve.title', { name: request.name, step: 2, of: 2 })}
      onClose={onDone}
      width={480}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={() => setStep(1)} data-testid="me-approve-back">
            {t('approve.back')}
          </button>
          <button type="button" className="btn btn-primary me-approve-submit" disabled={busy || left === 0} onClick={() => approve.mutate()} data-testid="me-approve-submit" {...waitStates(approve.isPending)}>
            <WaitLabel label={t('approve.approve')} />
          </button>
        </>
      }
    >
      <div className="me-approve" data-testid="me-approve" data-step="2">
        {head}
        <p className="muted">{t('approve.takesIntro', { name: request.name })}</p>
        <ul className="me-takes">
          {takeRow(
            t('approve.tools'),
            takes.tools === null ? null : t('approve.fromHere', { count: takes.tools, n: formatNumber(takes.tools), device: thisDevice }),
            'me-take-tools',
            <Switch checked={tools} onChange={setTools} aria-label={t('approve.tools')} disabled={busy} />,
          )}
          {takeRow(t('approve.settings'), null, 'me-take-settings', <Switch checked={settings} onChange={setSettings} aria-label={t('approve.settings')} disabled={busy} />)}
          {takeRow(
            t('approve.secrets'),
            t('approve.secretsHint', { name: request.name }),
            'me-take-secrets',
            <span className="me-take-word">
              <Minus {...ICON_SM} />
              {t('approve.notTakes')}
            </span>,
          )}
        </ul>
        <p className="small muted">{t('approve.changeLater', { name: request.name })}</p>
        {withKey && <p className="small muted">{t('approve.withKeyChosen', { name: request.name })}</p>}
        <p className={`me-problem tone-warn ${problem ? '' : 'is-empty'}`.trim()} role="alert" data-testid={problem ? 'me-approve-problem' : undefined}>
          {problem && (
            <>
              <TriangleAlert {...ICON_SM} />
              <span>{problem}</span>
            </>
          )}
        </p>
      </div>
    </Dialog>
  );
}
