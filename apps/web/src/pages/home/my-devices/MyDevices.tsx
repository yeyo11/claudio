import type { MyDevicesFilter, MyDevicesPage, Project } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, Copy, HardDrive, LockKeyhole, Reply, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { MoreActions, Sheet, type MenuEntry } from '@claudio/ui/components/controls';
import { useConfirm, type ConfirmOptions } from '@claudio/ui/components/Dialog';
import { preloadMarkdown } from '@claudio/ui/components/LazyMarkdown';
import { copyText } from '@claudio/ui/lib/clipboard';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { Empty, Segmented, Skeleton } from '@claudio/ui/components/ui';
import { formatBytes, formatDate, formatNumber, timeAgo, truncate } from '@claudio/ui/lib/format';
import { COARSE, NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { activeDeviceId } from '@claudio/ui/lib/server-scope';
import { ApiRequestError } from '../../../api';
import { isEnrolled, useMeshStatus, useMyDevices } from '../../../lib/api/me';
import { codeKey, deviceUnreached } from '../../../lib/devices-model';
import { myDevicesApi, myDevicesKeys, myDevicesUnavailable, useMyDevicesPages, type MyDevicesUnavailable } from '../../../lib/api/my-devices';
import { myDevicesSettingsApi, myDevicesSettingsKeys, useOwnDevicesWake } from '../../../lib/api/my-devices-settings';
import { sharingApi, sharingKeys, useSharedProject } from '../../../lib/api/sharing';
import { createDrafts, MIDDLE_LINE, plainText } from '../channel/model';
import { StableLabel } from '../channel/Picker';
import { focusRow, holdPlacement, streamRow } from '../channel/rows';
import { Composer } from './Composer';
import { MyDevicesContext, type MyDevicesScope, type MyDevicesTarget } from './context';
import { firstUnread, myDevicesRows, newestUnreadOf, pageHead, readingOrder } from './model';
import { GapLine, HiddenLine, Post } from './Post';
import { Strip } from './Strip';
import { Thread } from './Thread';

// Every post is drawn with LazyMarkdown: the renderer is fetched with the tab's own code, beside its
// first page, rather than when the first post asks for it
preloadMarkdown();

/*
 * The My devices tab (docs/my-devices-channel.md, plan §6.3): the private space between the person's
 * own devices for this repository. It is the Canal tab's stream, drawn with its classes (`.ch-*`):
 * posts grouped by author, day separators, threads in the side panel, "Mensajes nuevos", and the
 * filter Todo · Yo · Agentes; above it a lock and "Solo lo ven tus dispositivos", and the presence
 * strip. Its menu holds the waking between the person's devices, this repository's size here, and
 * Clear. `mesh.my-devices` refreshes it live (lib/events.ts).
 */

const FILTERS: readonly MyDevicesFilter[] = ['all', 'me', 'agents'];

type MyDevicesSize = MyDevicesPage['size'];
type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

export function ProjectMyDevices({ project }: { project: Project }) {
  const status = useMeshStatus();
  const enrolled = isEnrolled(status.data);
  const shared = useSharedProject(project.id, enrolled);
  const identity = status.data?.identity ?? null;
  if (!status.data) return <Skeleton rows={5} height={18} />;
  // Keyed: a draft, the marker and the reading place belong to one project's space
  return (
    <MyDevicesScreen
      key={project.id}
      project={project}
      shared={Boolean(shared)}
      me={{ person: identity?.person ?? null, personName: identity?.personName ?? null, device: identity?.deviceId ?? null }}
    />
  );
}

/**
 * Why the stream could not be read, worded: on another device's page, whose project is read there
 * through the mesh, a refusal that says the device could not be reached names it and why; anything
 * else is the plain "could not be read".
 */
function useLoadFailure(error: unknown): string {
  const { t } = useTranslation(['myDevices', 'devices']);
  const device = activeDeviceId();
  const devices = useMyDevices(device !== null);
  const name = devices.data?.find((d) => d.device === device)?.name ?? null;
  const code = error instanceof ApiRequestError ? deviceUnreached(error.code) : null;
  if (!device || !name || !code) return t('errors.loadFailed');
  return t('errors.deviceUnreachable', { device: name, reason: t(`devices:codes.${codeKey(code)}`) });
}

/** Marks as seen the newest unread post on screen while the tab is in view; the position never goes back */
function useSeen(projectId: string, threads: ReturnType<typeof readingOrder>, active: boolean) {
  const client = useQueryClient();
  const sent = useRef<string | null>(null);
  const half = useRef(new Set<string>());
  const middle = useRef(new Set<string>());
  const latest = useRef(threads);
  latest.current = threads;
  const on = useRef(active);
  on.current = active;
  const seen = useMutation({
    mutationFn: (op: string) => myDevicesApi.seen(projectId, op),
    onSuccess: (result) => {
      client.setQueryData<MyDevicesPage>(myDevicesKeys.unread(projectId), (page) => (page ? { ...page, unread: result.unread } : page));
      void client.invalidateQueries({ queryKey: myDevicesKeys.unread(projectId) });
    },
    onError: () => {
      sent.current = null;
    },
  });
  const mark = useRef(seen.mutate);
  mark.current = seen.mutate;
  const evaluate = useCallback(() => {
    if (!on.current || document.visibilityState !== 'visible') return;
    const op = newestUnreadOf(latest.current, new Set([...half.current, ...middle.current]));
    if (!op) return;
    const at = (wanted: string | null) => latest.current.findIndex((t) => t.post.op === wanted);
    if (at(op) <= at(sent.current)) return;
    sent.current = op;
    mark.current(op);
  }, []);
  const observers = useMemo(() => {
    if (typeof IntersectionObserver === 'undefined') return [];
    const into = (rows: Set<string>, options: IntersectionObserverInit) =>
      new IntersectionObserver((records) => {
        for (const record of records) {
          const op = (record.target as HTMLElement).dataset.op;
          if (!op) continue;
          if (record.isIntersecting) rows.add(op);
          else rows.delete(op);
        }
        evaluate();
      }, options);
    return [into(half.current, { threshold: 0.5 }), into(middle.current, { rootMargin: MIDDLE_LINE })];
  }, [evaluate]);
  useEffect(
    () => () => {
      half.current.clear();
      middle.current.clear();
      for (const observer of observers) observer.disconnect();
    },
    [observers],
  );
  useEffect(() => {
    document.addEventListener('visibilitychange', evaluate);
    return () => document.removeEventListener('visibilitychange', evaluate);
  }, [evaluate]);
  useEffect(evaluate, [threads, active, evaluate]);
  const observe = useCallback(
    (node: HTMLElement | null) => {
      if (node) for (const observer of observers) observer.observe(node);
    },
    [observers],
  );
  const markOne = useCallback((op: string) => mark.current(op), []);
  return { observe, markOne };
}

/** Why the space does not open here, as an empty state with the way forward */
export function Unavailable({ why }: { why: MyDevicesUnavailable }) {
  const { t } = useTranslation('myDevices');
  return (
    <div className="ch-empty" data-testid="my-devices-unavailable" data-why={why}>
      {why === 'no-scope' ? (
        <Empty illustration="projects" title={t('unavailable.noScopeTitle')}>
          {t('unavailable.noScope')}
        </Empty>
      ) : why === 'no-space' ? (
        <Empty illustration="machines" title={t('unavailable.noSpaceTitle')}>
          {t('unavailable.noSpace')}
        </Empty>
      ) : (
        <Empty
          illustration="machines"
          title={t('unavailable.aloneTitle')}
          action={
            <Link to="/me" className="btn">
              {t('unavailable.openMe')}
            </Link>
          }
        >
          {t('unavailable.alone')}
        </Empty>
      )}
    </div>
  );
}

/**
 * The tab's "⋯": whether a message from another of the person's chats starts a turn (the `ownDevices`
 * mode), this repository's size on this device, and Clear, which asks first and says how much it drops.
 */
export function useTabMenu(projectId: string, projectName: string, size: MyDevicesSize | null): MenuEntry[] {
  const { t } = useTranslation('myDevices');
  const client = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const wake = useOwnDevicesWake(true).data;
  const setWake = useMutation({
    mutationFn: (mode: 'wake' | 'off') => myDevicesSettingsApi.setWake({ mode }),
    onSuccess: (next) => {
      client.setQueryData(myDevicesSettingsKeys.wake, next);
      toast.success(next.mode === 'off' ? t('menu.stopped') : t('menu.waking'));
    },
    onError: () => toast.error(t('menu.wakeFailed')),
  });
  const clear = useMutation({
    mutationFn: () => myDevicesApi.clear(projectId),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: myDevicesKeys.project(projectId) });
      toast.success(t('menu.cleared', { count: result.dropped, n: formatNumber(result.dropped) }));
    },
    onError: () => toast.error(t('menu.clearFailed')),
  });
  const entries: MenuEntry[] = [];
  if (wake)
    entries.push(
      wake.mode === 'off'
        ? { id: 'wake', label: t('menu.wake'), icon: BellRing, onSelect: () => setWake.mutate('wake') }
        : { id: 'wake', label: t('menu.stopWaking'), icon: BellOff, onSelect: () => setWake.mutate('off') },
    );
  if (size) {
    // Two lines, the count under the size: one line did not fit the menu's width in either language
    entries.push({ id: 'size', label: t('menu.size', { size: formatBytes(size.bytes) }), meta: t('menu.sizeOps', { n: formatNumber(size.ops) }), icon: HardDrive, disabled: true });
    entries.push({
      id: 'clear',
      // The label short and where it acts under it: one line of both did not fit a menu nor a phone's sheet
      label: t('menu.clear'),
      meta: t('menu.clearWhere'),
      icon: Trash2,
      destructive: true,
      onSelect: () => {
        void confirm({
          title: t('menu.clearTitle'),
          body: clearBody(t, projectName, size),
          confirmLabel: t('menu.clearConfirm'),
          danger: true,
        }).then((ok) => {
          if (ok) clear.mutate();
        });
      },
    });
  }
  return entries;
}

/** What Clear's confirmation says: how much it drops here, and that the other devices keep theirs */
export function clearBody(t: TFunction<'myDevices'>, projectName: string, size: MyDevicesSize): string {
  return t('menu.clearBody', { count: size.ops, n: formatNumber(size.ops), size: formatBytes(size.bytes), project: projectName });
}

/** A code fence's line, whose language ("bash") is no words of the post */
const FENCE = /^\s*(?:```|~~~)/;
/** A line with something to read once its marks go: not a rule, a bare heading or quote mark, a table's dashes */
const WORDS = /[\p{L}\p{N}]/u;

/**
 * The line Publish's confirmation quotes: the first with words of its own once its Markdown goes, so the
 * quote tells which post leaves even when it opens with a code fence, a rule or a bare mark
 */
function publishQuote(text: string): string {
  const lines = text.split('\n').filter((line) => !FENCE.test(line)).map(plainText);
  return lines.find((line) => WORDS.test(line)) ?? lines.find((line) => line !== '') ?? '';
}

/**
 * Publishing a post of the space to the shared project's channel: the one action of the tab that
 * leaves the person's own devices, and a channel post that reached other people's devices cannot be
 * taken back. So it asks first, naming who will read it and quoting the post's first line, and sends
 * nothing on Cancel. Explicit, not destructive: nothing here is deleted.
 */
export async function confirmPublish(confirm: ConfirmFn, t: TFunction<'myDevices'>, projectName: string, text: string, send: (text: string) => void): Promise<void> {
  const quote = truncate(publishQuote(text), 120);
  const ok = await confirm({
    title: t('actions.publishTitle', { project: projectName }),
    body: t('actions.publishBody', { project: projectName, quote }),
    confirmLabel: t('actions.publishConfirm'),
  });
  if (ok) send(text);
}

function MyDevicesScreen({ project, shared, me }: { project: Project; shared: boolean; me: MyDevicesScope['me'] }) {
  const { t } = useTranslation('myDevices');
  const narrow = useMediaQuery(NARROW);
  const touch = useMediaQuery(COARSE);
  const client = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const thread = params.get('thread');
  const [filter, setFilter] = useState<MyDevicesFilter>('all');
  const [sheet, setSheet] = useState<MyDevicesTarget | null>(null);
  const pages = useMyDevicesPages(project.id, filter, true);
  const threads = useMemo(() => readingOrder(pages.data?.pages.map((p) => p.threads) ?? []), [pages.data]);
  const head = pageHead(pages.data?.pages);
  const fresh = pages.isFetchedAfterMount;
  const [marker, setMarker] = useState<string | null | undefined>(undefined);
  if (marker === undefined && fresh && pages.data && filter === 'all') setMarker(firstUnread(threads));
  const rows = useMemo(
    () => myDevicesRows(threads, marker ?? null, { gaps: head?.gaps ?? [], hidden: head?.hidden ?? [], complete: !pages.hasNextPage }),
    [threads, marker, head?.gaps, head?.hidden, pages.hasNextPage],
  );
  const { observe, markOne } = useSeen(project.id, threads, fresh && filter === 'all');
  const [drafts] = useState(createDrafts);
  const menu = useTabMenu(project.id, project.name, head?.size ?? null);
  const loadFailure = useLoadFailure(pages.error);

  const setThread = useCallback(
    (op: string | null) => {
      const next = new URLSearchParams(params);
      if (op) next.set('thread', op);
      else next.delete('thread');
      setParams(next, { replace: op === null || params.has('thread') });
    },
    [params, setParams],
  );

  // Closing the panel gives focus back to the post whose thread it was, not to the page (as the Canal tab)
  const closeThread = () => {
    const root = thread;
    setThread(null);
    if (!root || narrow) return;
    requestAnimationFrame(() => focusRow(streamRow(root)));
  };

  const publish = useMutation({
    mutationFn: (text: string) => sharingApi.channelPost(project.id, { text }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: sharingKeys.channel(project.id) });
      toast.success(t('actions.published', { project: project.name }));
    },
    onError: () => toast.error(t('actions.publishFailed')),
  });
  const publishNow = useRef(publish.mutate);
  publishNow.current = publish.mutate;

  const scope: MyDevicesScope = useMemo(
    () => ({
      projectId: project.id,
      projectName: project.name,
      me,
      narrow,
      touch,
      drafts,
      openThread: (root) => setThread(root),
      openSheet: setSheet,
      copy: (text) => {
        void copyText(text).then((ok) => (ok ? toast.success(t('actions.copied')) : toast.error(t('actions.copyFailed'))));
      },
      // The menu entry and the phone's sheet both come through here, so neither publishes in one tap
      publish: shared ? (text) => confirmPublish(confirm, t, project.name, text, (sent) => publishNow.current(sent)) : null,
    }),
    [project.id, project.name, me, narrow, touch, drafts, setThread, toast, t, shared, confirm],
  );

  // Publish chosen in the phone's sheet: the sheet closes first, since a Radix sheet left open keeps
  // focus trapped in itself, above the dialog. Radix gives focus back to the "⋯" a turn after the
  // sheet unmounts, from the cleanup that runs before this effect; the dialog opens on the turn after
  // that, takes focus, and hands it back to the "⋯" once answered
  const [publishing, setPublishing] = useState<string | null>(null);
  useEffect(() => {
    if (publishing === null || sheet) return;
    const timer = setTimeout(() => {
      setPublishing(null);
      void scope.publish?.(publishing);
    }, 0);
    return () => clearTimeout(timer);
  }, [publishing, sheet, scope]);

  // The stream opens at its "new messages" marker, or at its end; a live post follows while the person is at the end
  const end = useRef<HTMLDivElement | null>(null);
  const newRow = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  /** Stops keeping the first placement while the posts settle (`holdPlacement`) */
  const hold = useRef<(() => void) | null>(null);
  useEffect(() => () => hold.current?.(), []);
  /** The thread a phone shows in the stream's place: closing it comes back to its post */
  const phoneThread = useRef<string | null>(null);
  const newest = threads[threads.length - 1]?.post.op ?? null;
  useLayoutEffect(() => {
    if (narrow && thread) {
      phoneThread.current = thread;
      return;
    }
    if (!fresh || !end.current) return;
    const back = phoneThread.current;
    phoneThread.current = null;
    const row = back && !thread ? streamRow(back) : null;
    if (row) {
      placed.current = true;
      hold.current?.();
      row.scrollIntoView({ block: 'center' });
      focusRow(row);
      return;
    }
    if (!placed.current && end.current.parentElement) {
      placed.current = true;
      const place = () => (newRow.current ?? end.current)?.scrollIntoView({ block: newRow.current ? 'center' : 'end' });
      place();
      hold.current = holdPlacement(end.current.parentElement, place);
    }
  }, [newest, fresh, narrow, thread]);

  const unavailable = myDevicesUnavailable(pages.error);
  const empty = pages.isSuccess && threads.length === 0 && rows.length === 0;

  const toolbar = (
    <div className="ch-toolbar md-toolbar">
      <p className="md-private" data-testid="my-devices-private">
        <LockKeyhole {...ICON_SM} aria-hidden />
        <span>{t('private')}</span>
      </p>
      <span className="md-toolbar-gap" />
      {!unavailable && (
        <>
          <Segmented
            label={t('filter.label')}
            value={filter}
            options={FILTERS.map((value) => ({ value, label: t(`filter.${value}`) }))}
            onChange={setFilter}
            className={narrow ? 'ch-filter-phone' : undefined}
          />
          {menu.length > 0 && <MoreActions label={t('menu.label')} entries={menu} />}
        </>
      )}
    </div>
  );

  let stream;
  if (unavailable) stream = <Unavailable why={unavailable} />;
  else if (pages.isPending) stream = <Skeleton rows={6} height={18} />;
  else if (pages.isError)
    stream = (
      <div className="ch-problem-row">
        <p className="ch-problem tone-bad" role="alert" data-testid="my-devices-load-failed">
          {loadFailure}
        </p>
        <button type="button" className="btn btn-small" onClick={() => void pages.refetch()}>
          {t('errors.retry')}
        </button>
      </div>
    );
  else if (empty && filter === 'all')
    stream = (
      <div className="ch-empty" data-testid="my-devices-empty">
        <Empty illustration="chats" title={t('empty.title')}>
          {t('empty.body', { project: project.name })}
        </Empty>
      </div>
    );
  else if (empty)
    stream = (
      <p className="ch-filtered muted" data-testid="my-devices-filtered">
        {t('empty.filtered')}
      </p>
    );
  else
    stream = (
      <div className="ch-stream" role="log" aria-label={t('label', { project: project.name })} data-testid="my-devices-stream">
        {pages.hasNextPage && (
          <button type="button" className="btn btn-quiet btn-small ch-older" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()} data-testid="my-devices-older">
            <StableLabel shown={pages.isFetchingNextPage ? t('olderLoading') : t('older')} held={pages.isFetchingNextPage ? t('older') : t('olderLoading')} />
          </button>
        )}
        {rows.map((row) => {
          switch (row.kind) {
            case 'day':
              return (
                <div key={row.key} className="ch-day">
                  {row.day.kind === 'date' ? formatDate(row.day.at) : t(`day.${row.day.kind}`)}
                </div>
              );
            case 'new':
              return (
                <div key={row.key} ref={newRow} className="ch-new" data-testid="my-devices-new">
                  {t('new')}
                </div>
              );
            case 'gap':
              return <GapLine key={row.key} gap={row.gap} />;
            case 'hidden':
              return <HiddenLine key={row.key} hidden={row.hidden} />;
            case 'post':
              return <Post key={row.key} post={row.thread.post} thread={row.thread} cont={row.cont} rowRef={observe} />;
          }
        })}
        <div ref={end} className="ch-end" aria-hidden />
      </div>
    );

  const threadSeen = marker !== undefined || pages.isError ? markOne : null;
  const posted = () => {
    if (filter === 'agents') setFilter('all');
    requestAnimationFrame(() => end.current?.scrollIntoView({ block: 'end' }));
  };

  return (
    <MyDevicesContext.Provider value={scope}>
      {narrow && thread ? (
        <Thread key={thread} op={thread} onClose={closeThread} onSeen={threadSeen} />
      ) : (
        <div className={['ch-layout', 'md-layout', thread && !narrow ? 'has-thread' : '', narrow ? 'ch-phone' : ''].filter(Boolean).join(' ')} data-testid="my-devices">
          <div className="ch-main">
            {toolbar}
            {head && <Strip presence={head.presence} projectName={project.name} held={head.held} waitingWrites={head.waitingWrites} forks={head.forks} />}
            {stream}
            {!unavailable && (
              <div className="ch-foot">
                <Composer onPosted={posted} />
              </div>
            )}
          </div>
          {thread && !narrow && <Thread key={thread} op={thread} onClose={closeThread} onSeen={threadSeen} />}
        </div>
      )}
      {sheet && (
        <Sheet open onOpenChange={(open) => !open && setSheet(null)} title={t('sheet.title', { name: sheet.author })} description={`${timeAgo(sheet.at)} · ${truncate(plainText(sheet.text), 120)}`} side="bottom">
          <div className="ch-sheet">
            {sheet.op === sheet.root && (
              <button
                type="button"
                className="ch-sheet-item"
                onClick={() => {
                  setSheet(null);
                  setThread(sheet.root);
                }}
              >
                <Reply {...ICON_SM} />
                {t('actions.reply')}
              </button>
            )}
            <button
              type="button"
              className="ch-sheet-item"
              onClick={() => {
                setSheet(null);
                scope.copy(sheet.text);
              }}
            >
              <Copy {...ICON_SM} />
              {t('actions.copy')}
            </button>
            {scope.publish && (
              <button
                type="button"
                className="ch-sheet-item"
                onClick={() => {
                  setSheet(null);
                  setPublishing(sheet.text);
                }}
              >
                <Send {...ICON_SM} />
                {t('actions.publish')}
              </button>
            )}
          </div>
        </Sheet>
      )}
    </MyDevicesContext.Provider>
  );
}
