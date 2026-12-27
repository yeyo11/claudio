import { Suspense, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@claudio/ui/components/Dialog';
import { lazyChunk } from '@claudio/ui/lib/chunks';
import { useDetailPanel, type DetailRef } from '../lib/detail';
import { ReloadButton, useChunkFailedHint } from './ReloadOffer';

/** The panel a `?detail=` link opened, when its code would not load: why, and the Reload right under it */
function DetailGone({ onClose }: { target: DetailRef; onClose: () => void }) {
  const { t } = useTranslation('shell');
  const hint = useChunkFailedHint();
  return (
    <Dialog title={t('reload.panelFailed')} onClose={onClose} variant="drawer" width={760}>
      <p data-testid="detail-gone">{hint}</p>
      <div className="state-action">
        <ReloadButton quiet />
      </div>
    </Dialog>
  );
}

// The transcript renderer, the follow-scroll logic and the readers it needs: none of it is worth
// shipping to someone who never opens a panel
const DetailPanel = lazyChunk(() => import('./DetailPanel').then((m) => m.default), DetailGone);

/** Mounted once in the shell: shows the panel named by `?detail=…`, whatever page it is on. */
export function DetailHost() {
  const { current, close } = useDetailPanel();
  // The dialog re-focuses whenever its `onClose` changes, and `close` changes with the address
  const latest = useRef(close);
  latest.current = close;
  const onClose = useCallback(() => latest.current(), []);
  if (!current) return null;
  return (
    <Suspense fallback={null}>
      <DetailPanel target={current} onClose={onClose} />
    </Suspense>
  );
}
