import { RefreshCw, X } from 'lucide-react';
import { useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { reachability, type Reachability } from '../lib/reachability';
import { dismissReloadOffer, holdReloadBanner, noticeStaleChunk, reloadApp, useReloadOffer, useStandingReloadOffer } from '../lib/reload';
import { CHUNK_RETRY_MS, lazyChunk, loadChunk, type ChunkPolicy } from '@claudio/ui/lib/chunks';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { Empty } from '@claudio/ui/components/ui';

/**
 * Reloads the app. The gradient primary where it is the zone's one action (the banner, the stale page);
 * `quiet` inside a piece that failed (a widget's cell, a panel), where several may fail at once and the
 * banner would already hold the primary.
 */
export function ReloadButton({ quiet = false }: { quiet?: boolean }) {
  const { t } = useTranslation('shell');
  const [reloading, setReloading] = useState(false);
  return (
    <button
      type="button"
      className={quiet ? 'btn btn-small' : 'btn btn-primary btn-small'}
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
  return useStandingReloadOffer() ? t('reload.stalePageHint') : t('reload.chunkFailedHint');
}

/**
 * What a route whose code would not load shows instead of an error: the same way out as the banner.
 * It speaks of an older version only while the reload offer is up (its file answered 404); an aborted
 * import, a stopped service worker or WebKit's message, which names no file, are no update.
 */
export function StalePage() {
  const { t } = useTranslation('shell');
  const offer = useStandingReloadOffer();
  const hint = useChunkFailedHint();
  const title = offer ? t('reload.stalePage') : t('reload.pageFailed');
  // This page is the offer: the banner would put the same gradient Reload on the screen twice
  useEffect(() => holdReloadBanner(), []);
  // The page that failed left its own title behind, as on the render-error page
  useEffect(() => {
    document.title = `${title} · Claudio`;
  }, [title]);
  return (
    // The page whose code is gone drew no heading of its own: this state is the page's h1
    <Empty icon={RefreshCw} heading title={title} action={<ReloadButton />}>
      {hint}
    </Empty>
  );
}

/** In a panel's place when its code would not load (the bell's, the detail panel's): why, and Reload */
export function ChunkGone() {
  const { t } = useTranslation('shell');
  const hint = useChunkFailedHint();
  return (
    <Empty icon={RefreshCw} title={t('reload.panelFailed')} action={<ReloadButton quiet />}>
      {hint}
    </Empty>
  );
}

/** In the composer options' place when their code would not load: the chat still runs, on the defaults */
export function OptionsGone() {
  const { t } = useTranslation('shell');
  return (
    <p className="small muted" role="status" data-testid="options-gone">
      {t('reload.optionsFailed')}
    </p>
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
