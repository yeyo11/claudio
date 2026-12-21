import type { Project, SharedProject, SharedProjectChannelFilter, SharedProjectChannelPage } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, MessageSquare, Reply } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Sheet } from '@claudio/ui/components/controls';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { Empty, Segmented, Skeleton } from '@claudio/ui/components/ui';
import { formatDate, timeAgo, truncate } from '@claudio/ui/lib/format';
import { COARSE, NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { isEnrolled, useMeshStatus } from '../../../lib/api/me';
import { sharingApi, sharingKeys, useChannelPages, useSharedProject } from '../../../lib/api/sharing';
import { channelRefusal, Composer } from './Composer';
import { ChannelContext, type ChannelScope, type ChannelTarget } from './context';
import { EventLine, Message } from './Message';
import { channelInline, channelRows, firstUnread, mentionables, newestUnreadOf, plainText, readingOrder } from './model';
import { EmojiGrid, StableLabel } from './Picker';
import { Thread } from './Thread';

/*
 * The Canal tab of a shared project (docs/plans/project-channel.md, previews in
 * docs/design-system/mesh-previews/channel.html, decisions C1–C5): one stream of what the members
 * and their agents write, with the board's events between, threads in a side panel, reactions, and
 * the box to write. What is on screen is marked as seen once it is, never before. `mesh.channel`
 * refreshes it live (lib/events.ts).
 */

const FILTERS: readonly SharedProjectChannelFilter[] = ['all', 'people', 'agents'];

export function ProjectChannel({ project }: { project: Project }) {
  const status = useMeshStatus();
  const enrolled = isEnrolled(status.data);
  const shared = useSharedProject(project.id, enrolled);
  if (shared === undefined) return <Skeleton rows={5} height={18} />;
  // The tab is only offered for a shared project; an address that names it for another lands here
  if (shared === null) return null;
  const identity = status.data?.identity ?? null;
  return <ChannelScreen project={project} shared={shared} person={identity?.person ?? null} device={identity?.deviceId ?? null} />;
}

/** Marks as seen the newest unread post on screen while the tab is in view; the position never goes back */
function useSeen(projectId: string, entries: ReturnType<typeof readingOrder>) {
  const client = useQueryClient();
  const sent = useRef<string | null>(null);
  const visible = useRef(new Set<string>());
  const latest = useRef(entries);
  latest.current = entries;
  const seen = useMutation({
    mutationFn: (op: string) => sharingApi.channelSeen(projectId, op),
    onSuccess: (result) => {
      client.setQueryData<SharedProjectChannelPage>(sharingKeys.channelUnread(projectId), (page) => (page ? { ...page, unread: result.unread } : page));
      // A count asked for before this mark may still be on its way, and would bring the old figure back
      const queryKey = sharingKeys.channelUnread(projectId);
      void client.cancelQueries({ queryKey }).then(() => client.invalidateQueries({ queryKey }));
    },
    // The next look tries again
    onError: () => {
      sent.current = null;
    },
  });
  const mark = useRef(seen.mutate);
  mark.current = seen.mutate;

  const evaluate = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    const op = newestUnreadOf(latest.current, visible.current);
    if (!op) return;
    // By op and not by index: older pages and the filter move where an entry stands
    const at = (wanted: string | null) => latest.current.findIndex((e) => e.type === 'post' && e.op === wanted);
    if (at(op) <= at(sent.current)) return;
    sent.current = op;
    mark.current(op);
  }, []);

  // One observer for every message: a row counts as on screen once half of it is
  const observer = useMemo(
    () =>
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (records) => {
              for (const record of records) {
                const op = (record.target as HTMLElement).dataset.op;
                if (!op) continue;
                if (record.isIntersecting) visible.current.add(op);
                else visible.current.delete(op);
              }
              evaluate();
            },
            { threshold: 0.5 },
          ),
    [evaluate],
  );
  useEffect(() => () => observer?.disconnect(), [observer]);
  useEffect(() => {
    document.addEventListener('visibilitychange', evaluate);
    return () => document.removeEventListener('visibilitychange', evaluate);
  }, [evaluate]);
  // A refreshed page can bring an unread post into rows already on screen
  useEffect(evaluate, [entries, evaluate]);

  const observe = useCallback(
    (node: HTMLElement | null) => {
      if (node && observer) observer.observe(node);
    },
    [observer],
  );
  const markOne = useCallback((op: string) => mark.current(op), []);
  return { observe, markOne };
}

function ChannelScreen({ project, shared, person, device }: { project: Project; shared: SharedProject; person: string | null; device: string | null }) {
  const { t } = useTranslation('channel');
  const me = useMemo(() => ({ person, device }), [person, device]);
  const narrow = useMediaQuery(NARROW);
  const touch = useMediaQuery(COARSE);
  const client = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const thread = params.get('thread');
  const [filter, setFilter] = useState<SharedProjectChannelFilter>('all');
  const [sheet, setSheet] = useState<ChannelTarget | null>(null);
  const writes = shared.role === 'owner' || shared.role === 'member';
  const pages = useChannelPages(project.id, filter, true);
  const entries = useMemo(() => readingOrder(pages.data?.pages.map((p) => p.entries) ?? []), [pages.data]);

  // Where "Mensajes nuevos" goes is read once, from the first answer: marking posts as seen must not move it
  const [marker, setMarker] = useState<string | null | undefined>(undefined);
  if (marker === undefined && pages.data && filter === 'all') setMarker(firstUnread(entries));
  const rows = useMemo(() => channelRows(entries, marker ?? null), [entries, marker]);
  const { observe, markOne } = useSeen(project.id, entries);

  const people = useMemo(() => mentionables(shared.members), [shared.members]);
  const inline = useMemo(() => channelInline(people.map((p) => p.name), project.key || null), [people, project.key]);

  const setThread = useCallback(
    (op: string | null) => {
      const next = new URLSearchParams(params);
      if (op) next.set('thread', op);
      else next.delete('thread');
      setParams(next, { replace: op === null || params.has('thread') });
    },
    [params, setParams],
  );

  // Closing the panel gives focus back to the message whose thread it was, not to the page
  const closeThread = () => {
    const root = thread;
    setThread(null);
    if (!root) return;
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`.ch-stream [data-op="${CSS.escape(root)}"]`);
      row?.querySelector<HTMLElement>('.ch-thread, .ch-actions button')?.focus();
    });
  };

  const react = useMutation({
    mutationFn: ({ op, emoji, on }: { op: string; emoji: string; on: boolean }) => sharingApi.channelReact(project.id, op, { emoji, on }),
    onSuccess: () => void client.invalidateQueries({ queryKey: sharingKeys.channel(project.id) }),
    onError: (error) => toast.error(t(`errors.${channelRefusal(error)}`)),
  });
  const reactNow = useRef(react.mutate);
  reactNow.current = react.mutate;

  const scope: ChannelScope = useMemo(
    () => ({
      projectId: project.id,
      projectName: project.name,
      inline,
      me,
      writes,
      narrow,
      touch,
      people,
      openThread: (root) => setThread(root),
      react: (op, emoji, on) => reactNow.current({ op, emoji, on }),
      openSheet: setSheet,
      copy: (text) => {
        void navigator.clipboard.writeText(text).then(
          () => toast.success(t('actions.copied')),
          () => toast.error(t('actions.copyFailed')),
        );
      },
    }),
    [project.id, project.name, inline, me, writes, narrow, touch, people, setThread, toast, t],
  );

  // The stream opens at its "new messages" marker, or at its end; a live post follows while the person is at the end
  const end = useRef<HTMLDivElement>(null);
  const newRow = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  const atEnd = useRef(true);
  const newest = entries[entries.length - 1];
  const newestKey = newest ? (newest.type === 'post' ? newest.op : newest.id) : null;
  useEffect(() => {
    const node = end.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver((records) => {
      for (const record of records) atEnd.current = record.isIntersecting;
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [pages.isSuccess]);
  useLayoutEffect(() => {
    if (!pages.data || entries.length === 0) return;
    if (!placed.current) {
      placed.current = true;
      (newRow.current ?? end.current)?.scrollIntoView({ block: newRow.current ? 'center' : 'end' });
      return;
    }
    if (atEnd.current) end.current?.scrollIntoView({ block: 'end' });
  }, [newestKey, pages.data, entries.length]);

  const toEnd = () => requestAnimationFrame(() => end.current?.scrollIntoView({ block: 'end' }));

  const readOnly = shared.role === 'viewer' ? t('readOnly.viewer') : shared.role === null ? t('readOnly.removed') : null;
  const empty = pages.isSuccess && entries.length === 0;

  const toolbar = (
    <div className="ch-toolbar">
      <Segmented
        label={t('filter.label')}
        value={filter}
        options={FILTERS.map((value) => ({ value, label: t(`filter.${value}`) }))}
        onChange={setFilter}
        className={narrow ? 'ch-filter-phone' : undefined}
      />
    </div>
  );

  let stream;
  if (pages.isPending) stream = <Skeleton rows={6} height={18} />;
  else if (pages.isError)
    stream = (
      <div className="ch-problem-row">
        <p className="ch-problem tone-bad" role="alert">
          {t('errors.loadFailed')}
        </p>
        <button type="button" className="btn btn-small" onClick={() => void pages.refetch()}>
          {t('errors.retry')}
        </button>
      </div>
    );
  else if (empty && filter === 'all')
    stream = (
      <div className="ch-empty" data-testid="channel-empty">
        <Empty illustration="chats" title={t('empty.title')}>
          {writes ? t('empty.body', { project: project.name }) : t('empty.bodyReadOnly', { project: project.name })}
        </Empty>
      </div>
    );
  else if (empty)
    stream = (
      <p className="ch-filtered muted" data-testid="channel-filtered">
        {t('empty.filtered')}
      </p>
    );
  else
    stream = (
      <div className="ch-stream" role="log" aria-label={t('label', { project: project.name })} data-testid="channel-stream">
        {pages.hasNextPage && (
          <button type="button" className="btn btn-quiet btn-small ch-older" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()} data-testid="channel-older">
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
                <div key={row.key} ref={newRow} className="ch-new" data-testid="channel-new">
                  {t('new')}
                </div>
              );
            case 'event':
              return <EventLine key={row.key} event={row.event} />;
            case 'post':
              return <Message key={row.key} data={{ ...row.post, root: row.post.op }} cont={row.cont} unread={row.post.unread} rowRef={observe} />;
          }
        })}
        <div ref={end} className="ch-end" aria-hidden />
      </div>
    );

  const foot = readOnly ? (
    <p className="ch-readonly muted" data-testid="channel-readonly">
      {readOnly}
    </p>
  ) : (
    <Composer onPosted={toEnd} />
  );

  const target = sheet;
  return (
    <ChannelContext.Provider value={scope}>
      {narrow && thread ? (
        <Thread op={thread} onClose={() => setThread(null)} onSeen={markOne} />
      ) : (
        <div className={['ch-layout', thread && !narrow ? 'has-thread' : '', narrow ? 'ch-phone' : ''].filter(Boolean).join(' ')} data-testid="channel">
          <div className="ch-main">
            {toolbar}
            {stream}
            <div className="ch-foot">{foot}</div>
          </div>
          {thread && !narrow && <Thread op={thread} onClose={closeThread} onSeen={markOne} />}
        </div>
      )}
      {target && (
        <Sheet open onOpenChange={(open) => !open && setSheet(null)} title={t('sheet.title', { name: target.author })} description={`${timeAgo(target.at)} · ${truncate(plainText(target.text), 120)}`} side="bottom">
          <div className="ch-sheet">
            {writes && (
              <EmojiGrid
                purpose="react"
                className="ch-sheet-picker"
                onPick={(emoji) => {
                  setSheet(null);
                  react.mutate({ op: target.op, emoji, on: true });
                }}
              />
            )}
            {target.op === target.root && (
              <button
                type="button"
                className="ch-sheet-item"
                onClick={() => {
                  setSheet(null);
                  setThread(target.root);
                }}
              >
                {writes ? <Reply {...ICON_SM} /> : <MessageSquare {...ICON_SM} />}
                {writes ? t('actions.reply') : t('actions.openThread')}
              </button>
            )}
            <button
              type="button"
              className="ch-sheet-item"
              onClick={() => {
                setSheet(null);
                scope.copy(target.text);
              }}
            >
              <Copy {...ICON_SM} />
              {t('actions.copy')}
            </button>
          </div>
        </Sheet>
      )}
    </ChannelContext.Provider>
  );
}
