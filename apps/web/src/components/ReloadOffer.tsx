import { RefreshCw, X } from 'lucide-react';
import { useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { reachability, type Reachability } from '../lib/reachability';
import { dismissReloadOffer, holdReloadBanner, noticeStaleChunk, reloadApp, useReloadOffer } from '../lib/reload';
import { CHUNK_RETRY_MS, lazyChunk, loadChunk, type ChunkPolicy } from '@claudio/ui/lib/chunks';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { Empty } from '@claudio/ui/components/ui';

export function ReloadButton() {
  const { t } = useTranslation('shell');
  const [reloading, setReloading] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-primary btn-small"
      disabled={reloading}
      onClick={() => {
        setReloading(true);
        void reloadApp();
      }}
    >
      {reloading ? <span className="spinner" aria-hidden /> : <RefreshCw {...ICON_SM} />}
      {reloading ? t('reload.reloading') : t('reload.action')}
    </button>
  );
}

/**
 * The offer to reload once the server runs another build. It sits above the page and blocks
 * nothing: whoever is halfway through a message finishes it first.
 */
export function ReloadBanner() {
  const { t } = useTranslation('shell');
  const offer = useReloadOffer();
  if (!offer) return null;
  return (
    <div className="alert alert-info reload-banner" role="status" data-testid="reload-banner">
      <RefreshCw className="alert-icon" {...ICON_SM} />
      <span className="alert-body reload-banner-text">
        {offer.reason === 'updated' ? t('reload.updated', { version: offer.version }) : t('reload.stale')}
      </span>
      <ReloadButton />
      <button type="button" className="icon-btn" aria-label={t('reload.dismiss')} onClick={dismissReloadOffer}>
        <X {...ICON} />
      </button>
    </div>
  );
}

/**
 * The sentence for a piece whose code would not load: that the server was updated only when the
 * reload offer says so (its file answered 404); an aborted or unanswered request is no update.
 */
export function useChunkFailedHint(): string {
  const { t } = useTranslation('shell');
  return useReloadOffer() ? t('reload.stalePageHint') : t('reload.chunkFailedHint');
}

/** What a route whose code is gone shows instead of an error: the same way out as the banner. */
export function StalePage() {
  const { t } = useTranslation('shell');
  const title = t('reload.stalePage');
  // This page is the offer: the banner would put the same gradient Reload on the screen twice
  useEffect(() => holdReloadBanner(), []);
  // The page that failed left its own title behind, as on the render-error page
  useEffect(() => {
    document.title = `${title} · Claudio`;
  }, [title]);
  return (
    // The page whose code is gone drew no heading of its own: this state is the page's h1
    <Empty icon={RefreshCw} heading title={title} action={<ReloadButton />}>
      {t('reload.stalePageHint')}
    </Empty>
  );
}

// The retry every lazy chunk gets lives with `lazyChunk` in @claudio/ui; re-exported for the app's callers
export { CHUNK_RETRY_MS, loadChunk };

/**
 * `loadChunk`, except that a chunk which fails while the server cannot be reached is not gone, it is
 * out of reach: the unreachable screen is up, and the load is asked for again once the server
 * answers, so a route opened offline does not end up stuck on the stale page for good.
 */
export async function loadChunkOnline<T>(
  load: () => Promise<T>,
  reach: Pick<Reachability, 'suspect' | 'untilReachable'> = reachability,
  wait?: (ms: number) => Promise<void>,
): Promise<T | null> {
  for (;;) {
    const page = await loadChunk(load, wait);
    if (page !== null || (await reach.suspect(true))) return page;
    await reach.untilReachable();
  }
}

/**
 * The app's say on chunks, set once in main.tsx before anything lazy is drawn: a chunk that fails
 * while the server cannot be reached waits for it (`loadChunkOnline`), and one that still would not
 * load raises the reload offer only if its file is really gone (`noticeStaleChunk`).
 */
export const appChunkPolicy: ChunkPolicy = {
  load: (load) => loadChunkOnline(load),
  failed: (error) => noticeStaleChunk(error),
};

/**
 * A route's page, for code that may have been deployed away: `lazyChunk` with the page that says so
 * (and offers the reload itself) in place of a chunk that would not load.
 */
export const lazyPage = <P extends object>(load: () => Promise<ComponentType<P>>, fallback: ComponentType<P> = StalePage): ComponentType<P> => lazyChunk(load, fallback);
