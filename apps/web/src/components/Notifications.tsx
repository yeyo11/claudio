import * as Popover from '@radix-ui/react-popover';
import { Bell } from 'lucide-react';
import { Suspense, useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { lazyChunk } from '@claudio/ui/lib/chunks';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { onResync, useClaudioEvents } from '../lib/events';
import {
  getPrefs,
  hasUrgent,
  ingest,
  interrupts,
  isRedundant,
  markRead,
  seedWaiting,
  showBrowserNotification,
  unreadCount,
  useNotifications,
  waitingDrafts,
  type AppNotification,
  type NotificationDraft,
} from '../lib/notifications';
import { takeNotificationParam } from '../lib/notification-open';
import { openPushedPath, pushIsActive, syncPush, usePushPresence } from '../lib/push';
import '../notifications.css';
import { LAYER_ATTR, layerCollisionPadding } from '@claudio/ui/components/controls/layer';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { ICON } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { useOtherDevicesWaiting } from './devices/OtherDevicesWaiting';
import { ChunkGone } from './ReloadOffer';

/**
 * The panel's place when its code would not load: the bell says it is open, so something must be there
 * to read and to focus, with why and the Reload, and Escape still hands focus back to the bell.
 */
function NotificationPanelGone({ id, anchor, onClose }: { id: string; anchor: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const { t } = useTranslation('components');
  const closedBy = useRef<'escape' | null>(null);
  return (
    <Popover.Root open onOpenChange={(next) => !next && onClose()}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          {...LAYER_ATTR}
          id={id}
          role="dialog"
          aria-label={t('notificationPanel.title')}
          className="popover notif-panel"
          align="end"
          sideOffset={8}
          collisionPadding={layerCollisionPadding()}
          onInteractOutside={(e) => anchor.current?.contains(e.target as Node) && e.preventDefault()}
          onEscapeKeyDown={() => {
            closedBy.current = 'escape';
          }}
          // As the working panel: Escape hands focus back to the bell, which has no Radix trigger to do it
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (closedBy.current === 'escape') anchor.current?.focus();
          }}
          data-testid="notif-panel-gone"
        >
          <ChunkGone />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// The panel (list, preferences, motion) loads on the first click; the shell only carries the bell
const NotificationPanel = lazyChunk(() => import('./NotificationPanel').then((m) => m.NotificationPanel), NotificationPanelGone);

/** Bell with the unread count. Opens the notification panel under it. */
export function NotificationBell() {
  const items = useNotifications();
  // What waits on the person's other devices counts too (decision 3.4 A): the bell is theirs, not this machine's
  const others = useOtherDevicesWaiting();
  const unread = unreadCount(items) + others.length;
  const urgent = hasUrgent(items) || others.length > 0;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const { t } = useTranslation(['components', 'common']);
  const label = unread > 0 ? t(urgent ? 'notifications.bellUnreadUrgent' : 'notifications.bellUnread', { count: unread }) : t('notifications.bell');

  return (
    <>
      <Tooltip content={t('notifications.bell')}>
        <button
          ref={button}
          type="button"
          className={`theme-toggle bell ${urgent ? 'bell-urgent' : ''}`}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((v) => !v)}
        >
          <Bell {...ICON} />
          {unread > 0 && (
            <span className="bell-badge" aria-hidden>
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      </Tooltip>
      {open && (
        <Suspense fallback={null}>
          <NotificationPanel id={panelId} anchor={button} others={others} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

/**
 * Turns the event feed into notifications, toasts and system notifications. Renders nothing; it
 * sits in the shell because it needs the router and the toast provider, and must live as long as
 * the app does.
 */
export function NotificationHost() {
  const toast = useToast();
  const { t } = useTranslation(['components', 'common']);
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  // Read at event time: the person may have moved since the last render
  const where = useRef(pathname);
  where.current = pathname;

  const open = useCallback((href: string | null) => href && navigate(href), [navigate]);

  const announce = (added: AppNotification[]) => {
    const prefs = getPrefs();
    for (const n of added) {
      // The bell keeps it either way; the level decides whether it is worth breaking in for
      if (!interrupts(n, prefs.level)) continue;
      toast.show({
        tone: n.tone,
        title: n.title,
        detail: n.body || undefined,
        key: n.key,
        persistent: n.priority === 'high',
        urgent: n.priority === 'high',
        action: n.href
          ? {
              label: n.kind === 'waiting' ? t('notifications.answer') : n.kind === 'message' ? t('notifications.reply') : t('common:actions.open'),
              onClick: () => {
                markRead(n.id);
                open(n.href);
              },
            }
          : undefined,
      });
      // With push on, the same news is already on its way to this device from the server, under the
      // same tag; the page showing its own would be the one notification twice.
      if (!pushIsActive()) {
        showBrowserNotification(n, (href) => {
          markRead(n.id);
          open(href);
        });
      }
    }
  };
  const seen = (draft: NotificationDraft) => isRedundant(draft, where.current, document.visibilityState === 'visible');

  useClaudioEvents((event) => {
    const { added, settled } = ingest(event, seen);
    for (const n of settled) toast.dismissKey(n.key);
    announce(added);
  });

  /*
   * A notification tapped on a lock screen is opened by the service worker, which has no router:
   * it focuses this page and hands it the path, and the page answers so the worker knows it does
   * not have to reload it. A worker with nobody listening falls back to `navigate()`.
   */
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (!data || typeof data !== 'object' || (data as { type?: unknown }).type !== 'claudio:open') return;
      const href = (data as { href?: unknown }).href;
      if (typeof href !== 'string') return;
      openPushedPath(href, navigate);
      event.ports[0]?.postMessage('opened');
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);

  /*
   * The signal `notification.urgency` waits for: the app was opened from a push. It comes by the
   * hand-off above (which navigates here) or on a fresh load, both with `notification=<key>` on the
   * address. Reported once, then the parameter goes, with a replace so Back does not return to it.
   */
  const reported = useRef<string | null>(null);
  useEffect(() => {
    const taken = takeNotificationParam(search);
    if (taken.key === null && taken.search === search) {
      // A later push with the same key is a new open: the guard only covers the effect running twice in a row
      reported.current = null;
      return;
    }
    if (taken.key !== null && reported.current !== taken.key) {
      reported.current = taken.key;
      void api.decisionNotificationOpened(taken.key).catch(() => undefined);
    }
    navigate({ pathname, search: taken.search, hash }, { replace: true });
  }, [pathname, search, hash, navigate]);

  // What this browser is registered for, brought in line with what it holds: the subscription may
  // have been rotated or dropped while no page of ours was open.
  useEffect(() => void syncPush(), []);
  usePushPresence();

  // A chat that was already waiting when the page opened sent its `run.waiting` to nobody, and so did
  // one that started waiting while the feed missed events: the list is seeded on load and again after
  // every resync, which settles too the prompts answered in the gap
  const announceLatest = useRef(announce);
  announceLatest.current = announce;
  useEffect(() => {
    let reading: AbortController | null = null;
    const seed = () => {
      reading?.abort();
      const current = new AbortController();
      reading = current;
      const checkedAt = Date.now();
      void (async () => {
        try {
          const chats = await api.chats({ state: 'waiting' }, { signal: current.signal });
          const drafts = (await Promise.all(chats.map(async (chat) => waitingDrafts(chat, await api.chatPermissions(chat.id))))).flat();
          if (current.signal.aborted) return;
          const { added, settled } = seedWaiting(drafts, checkedAt, seen);
          for (const n of settled) toast.dismissKey(n.key);
          announceLatest.current(added);
        } catch {
          // The feed still tells of what comes next; a failed read only loses what came before
        }
      })();
    };
    seed();
    const stop = onResync(seed);
    return () => {
      stop();
      reading?.abort();
    };
    // Mounted once: `seen` reads the location through a ref
  }, []);

  return null;
}
