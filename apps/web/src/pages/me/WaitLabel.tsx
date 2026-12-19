import { useTranslation } from 'react-i18next';

/**
 * A dialog's main button while its request waits for the signature: both words share one cell
 * (`.btn-states`), so the button keeps the longer one's width and its neighbours never move. Which
 * word shows follows the button's `data-state` (`waitStates`), which the layout check (I5) reads too.
 */
export function WaitLabel({ label }: { label: string }) {
  const { t } = useTranslation('me');
  return (
    <span className="btn-states" aria-live="off">
      <span className="btn-state-idle">{label}</span>
      <span className="btn-state-loading">{t('waitingSignature')}</span>
    </span>
  );
}

/** The attributes of a button that shows a `WaitLabel` */
export const waitStates = (waiting: boolean) => ({ 'data-states': 'idle|loading', 'data-state': waiting ? 'loading' : 'idle', 'aria-busy': waiting || undefined });
