// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  MeshStatus,
  Project,
  SharedProject,
  SharedProjectAuthor,
  SharedProjectChannelEntry,
  SharedProjectChannelEvent,
  SharedProjectChannelPage,
  SharedProjectChannelPost,
  SharedProjectChannelThread,
  SharedProjectMember,
} from '@claudio/shared';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { Suspense, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { LazyMarkdown } from '@claudio/ui/components/LazyMarkdown';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ToastProvider } from '@claudio/ui/components/Toast';
import type { InlineNode } from '@tanstack/markdown';
import { ApiRequestError } from '../src/api';
import i18n from '../src/i18n';
import { meKeys } from '../src/lib/api/me';
import { sharingKeys } from '../src/lib/api/sharing';
import { projectViews } from '../src/pages/dashboard/views';
import { ProjectChannel } from '../src/pages/home/channel/Channel';
import { channelRefusal } from '../src/pages/home/channel/Composer';
import {
  applyMention,
  channelInline,
  channelRows,
  createDrafts,
  firstUnread,
  matchMentionables,
  mentionables,
  mentionQuery,
  newestUnreadOf,
  ownChatPath,
  plainText,
  readingOrder,
} from '../src/pages/home/channel/model';
import { ChannelContext, type ChannelScope } from '../src/pages/home/channel/context';
import { EventLine, Message } from '../src/pages/home/channel/Message';
import { EmojiGrid } from '../src/pages/home/channel/Picker';
import { threadSeenOp } from '../src/pages/home/channel/Thread';

// The Canal tab of a shared project (docs/plans/project-channel.md, task K2): the rows it draws from
// the channel's pages, mentions, the marks inside a post, and what each person sees of it in both
// languages. The round trip between two people is e2e/specs/mesh-channel.spec.mjs.

const ME = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const MY_DEVICE = 'e'.repeat(64);
const ANA_DEVICE = 'f'.repeat(64);
const op = (n: number) => n.toString(16).padStart(64, '0');

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const jose: SharedProjectAuthor = { person: ME, personName: 'Jose', device: MY_DEVICE, deviceName: 'PC-Yeyo', chat: null };
const ana: SharedProjectAuthor = { person: ANA, personName: 'Ana', device: ANA_DEVICE, deviceName: 'PC-Rati', chat: null };
const anasAgent: SharedProjectAuthor = { ...ana, chat: 'chat-ana' };
const myAgent: SharedProjectAuthor = { ...jose, chat: 'chat-mine' };

const post = (n: number, by: SharedProjectAuthor, minutes: number, text: string, extra: Partial<SharedProjectChannelPost> = {}): SharedProjectChannelPost => ({
  type: 'post',
  op: op(n),
  by,
  at: ago(minutes),
  text,
  replies: { count: 0, lastAt: null, people: [], unread: 0 },
  reactions: [],
  unread: false,
  ...extra,
});

const claim: SharedProjectChannelEvent = { type: 'event', id: 'claim:SCR-1', kind: 'claim', at: ago(70), item: { sharedId: 's1', itemId: 'i1', key: 'SCR-1', title: 'Translate' }, by: ana };
// Under 24 hours, so it falls today or yesterday whatever the hour the test runs (30 hours was two days back before 06:00)
const decision: SharedProjectChannelEvent = { type: 'event', id: 'decision:d1', kind: 'decision', at: ago(60 * 20), entry: 'd1', title: 'Greetings in English', approvers: [{ person: ME, name: 'Jose' }, { person: ANA, name: 'Ana' }] };

const member = (person: string, name: string, role: SharedProjectMember['role'], me = false): SharedProjectMember => ({ person, name, role, addedAt: ago(9000), removedAt: null, devices: [], me });
const shared = (role: SharedProject['role'] = 'owner'): SharedProject => ({
  projectId: 'p1',
  meshProject: 'm1',
  name: 'scratch',
  owner: ME,
  ownerName: 'Jose',
  role,
  remote: null,
  hash: 'h',
  items: 2,
  members: [member(ME, 'Jose', 'owner', true), member(ANA, 'Ana', 'member')],
  since: ago(9000),
});
const status: MeshStatus = {
  availability: 'running',
  unavailable: null,
  identity: { state: 'enrolled', deviceId: MY_DEVICE, deviceName: 'PC-Yeyo', person: ME, personName: 'Jose', holdsPersonKey: true, holdsProfileKey: true, addrs: [], relay: null, qr: null, enrol: { state: 'idle' } },
  keysMissing: false,
  loadError: null,
};
const project = { id: 'p1', name: 'scratch', key: 'SCR' } as Project;

const stream: SharedProjectChannelEntry[] = [
  post(5, anasAgent, 2, 'Working on SCR-2', { unread: true }),
  post(4, myAgent, 10, 'Review of SCR-1 done'),
  post(3, ana, 26, '@Jose will you take SCR-2?', {
    unread: true,
    replies: { count: 3, lastAt: ago(2), people: [{ person: ME, name: 'Jose' }], unread: 1 },
    reactions: [{ emoji: '✅', count: 2, people: [{ person: ME, name: 'Jose' }, { person: ANA, name: 'Ana' }], mine: true }],
  }),
  post(2, jose, 54, 'Fine, I will review it'),
  post(1, jose, 55, 'Starting now'),
  claim,
  decision,
];

const page = (entries: SharedProjectChannelEntry[], nextCursor: string | null = null): SharedProjectChannelPage => ({ entries, nextCursor, unread: 2, lastSeen: op(2) });

async function render(lang: 'en' | 'es', options: { role?: SharedProject['role']; entries?: SharedProjectChannelEntry[]; more?: boolean; thread?: SharedProjectChannelThread; error?: boolean } = {}): Promise<string> {
  await i18n.changeLanguage(lang);
  const client = new QueryClient();
  client.setQueryData(meKeys.status, status);
  client.setQueryData(sharingKeys.list, [shared(options.role ?? 'owner')]);
  if (!options.error) {
    client.setQueryData<InfiniteData<SharedProjectChannelPage, string>>(sharingKeys.channelPages('p1', 'all'), {
      pages: [page(options.entries ?? stream, options.more ? 'next' : null)],
      pageParams: [''],
    });
  }
  if (options.thread) client.setQueryData(sharingKeys.channelThread('p1', options.thread.root.op), options.thread);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[options.thread ? `/?view=channel&thread=${options.thread.root.op}` : '/?view=channel']}>
        <TooltipProvider>
          <ToastProvider>
            <ProjectChannel project={project} />
          </ToastProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// A post's text is drawn through LazyMarkdown, which shows the text as typed until the renderer's chunk
// has loaded; load it once, so the synchronous renders below draw what a person sees after it
test.before(async () => {
  await prerender(
    <Suspense fallback={null}>
      <LazyMarkdown text="warm" />
    </Suspense>,
  );
});

test('Canal is a tab only of a shared project, beside Personas', () => {
  assert.ok(!projectViews(['board']).includes('channel'));
  assert.deepEqual(projectViews(['board'], true).slice(0, 3), ['board', 'people', 'channel']);
});

test('the pages read oldest first, each entry once, with a separator per day and a group per author', () => {
  const twice = readingOrder([stream.slice(0, 4), stream.slice(3)]);
  assert.equal(twice.length, stream.length, 'an entry two pages share is drawn once');
  assert.equal(twice[0], decision);
  const rows = channelRows(twice, null, NOW);
  const days = rows.filter((r) => r.kind === 'day');
  assert.deepEqual(days.map((d) => (d.kind === 'day' ? d.day.kind : '')), ['yesterday', 'today'].slice(2 - days.length));
  const posts = rows.flatMap((r) => (r.kind === 'post' ? [r] : []));
  assert.deepEqual(posts.map((p) => p.cont), [false, true, false, false, false], "Jose's second post a minute later folds into the first; an agent is not its person");
});

test('the new-messages marker goes above the oldest unread post and breaks the group', () => {
  const order = readingOrder([stream]);
  assert.equal(firstUnread(order), op(3));
  const rows = channelRows(order, op(3), NOW);
  const at = rows.findIndex((r) => r.kind === 'new');
  const next = rows[at + 1];
  assert.ok(next?.kind === 'post' && next.post.op === op(3) && !next.cont);
  assert.equal(firstUnread(readingOrder([[post(9, ana, 1, 'read')]])), null);
});

test('what is seen is the newest unread post on screen, never one off screen', () => {
  const order = readingOrder([stream]);
  assert.equal(newestUnreadOf(order, new Set([op(3), op(4)])), op(3));
  assert.equal(newestUnreadOf(order, new Set([op(3), op(5)])), op(5));
  assert.equal(newestUnreadOf(order, new Set([op(4)])), null);
});

test("a thread's newest unread reply is what opening it marks", () => {
  const root = post(3, ana, 26, 'root', { unread: true });
  const reply = (n: number, unread: boolean) => ({ op: op(n), root: op(3), by: ana, at: ago(n), text: 'r', reactions: [], unread });
  assert.equal(threadSeenOp({ root, replies: [reply(10, true), reply(11, true), reply(12, false)] }), op(11));
  assert.equal(threadSeenOp({ root, replies: [] }), op(3));
  assert.equal(threadSeenOp({ root: { ...root, unread: false }, replies: [reply(10, false)] }), null);
});

test('@ completes the members still in the project, this person last, folding accents', () => {
  const people = mentionables([member(ME, 'José', 'owner', true), member(ANA, 'Ana María', 'member'), { ...member('c'.repeat(64), 'Rubén', null), removedAt: ago(1) }]);
  assert.deepEqual(people.map((p) => p.name), ['José', 'Ana María']);
  assert.deepEqual(matchMentionables(people, '').map((p) => p.name), ['Ana María', 'José']);
  assert.deepEqual(matchMentionables(people, 'jos').map((p) => p.name), ['José']);
  assert.deepEqual(matchMentionables(people, 'mar').map((p) => p.name), ['Ana María']);
  assert.deepEqual(mentionQuery('hi @an', 6), { start: 3, query: 'an' });
  assert.equal(mentionQuery('ana@example', 11), null, 'an address is not a mention');
  assert.equal(mentionQuery('@ana and', 8), null);
  assert.deepEqual(applyMention('hi @an there', { start: 3, caret: 6 }, 'Ana María'), { text: 'hi @Ana María there', caret: 14 });
});

test("a post's mentions of members and the project's keys are marked, never inside code", () => {
  const extension = channelInline(['Jose', 'Ana María'], 'SCR');
  const transform = extension.transformInline;
  assert.ok(transform);
  const nodes: InlineNode[] = [{ type: 'text', value: '@Ana María and @Jose, SCR-12 not XSCR-1 nor @Pepe' }, { type: 'inlineCode', value: 'SCR-3 @Jose' }];
  const out = transform(nodes, {} as Parameters<typeof transform>[1]);
  const marked = out.flatMap((n) => (n.type === 'inlineComponent' ? [`${String(n.properties?.className)}:${n.children.map((c) => (c.type === 'text' ? c.value : '')).join('')}`] : []));
  assert.deepEqual(marked, ['ch-mention:@Ana María', 'ch-mention:@Jose', 'workitem-key boxed:SCR-12']);
  assert.equal(out.at(-1)?.type, 'inlineCode');
});

test("a sheet's description is the post as one plain line", () => {
  assert.equal(plainText('**los tests e2e** en `db.ts`\n\n> ver [el PR](https://x.test)'), 'los tests e2e en db.ts ver el PR');
  assert.equal(plainText('the snake_case_id | stays'), 'the snake_case_id | stays');
});

test("a hostile post's line reads in linear time: no delimiter repeated is scanned again from each of its places", () => {
  for (const unit of ['[', '![', '[a](', '[](', '(', '*', '_', '~', '`', '#', '>', '\n', '\r', '\u2028', ' ', '\t']) {
    const text = unit.repeat(32_000 / unit.length);
    const start = performance.now();
    plainText(text);
    const ms = performance.now() - start;
    // Linear takes under a millisecond and quadratic half a second or more: loose, since a gate shares the machine
    assert.ok(ms < 100, `${JSON.stringify(unit)} took ${ms.toFixed(0)} ms`);
  }
});

test("an agent's chat is a link only for this person's own chat on this device", () => {
  const me = { person: ME, device: MY_DEVICE };
  assert.equal(ownChatPath(myAgent, me), '/chats/chat-mine');
  assert.equal(ownChatPath(anasAgent, me), null);
  assert.equal(ownChatPath({ ...myAgent, device: ANA_DEVICE }, me), null, 'a chat on another device of mine is not here');
  assert.equal(ownChatPath(jose, me), null);
});

test('a refusal of the channel reads in words, any other as nothing changed', () => {
  assert.equal(channelRefusal(new ApiRequestError('x', 400, undefined, 'channel.reserved-text')), 'reservedText');
  assert.equal(channelRefusal(new Error('boom')), 'fallback');
});

test('a draft belongs to its box, and sending empties it only while it holds what was sent', () => {
  const drafts = createDrafts();
  let told = 0;
  const stop = drafts.subscribe(() => (told += 1));
  drafts.set(op(1), 'for thread one');
  assert.deepEqual([drafts.get(op(1)), drafts.get(op(2)), drafts.get('')], ['for thread one', '', '']);
  drafts.set('', ' hello ');
  assert.equal(drafts.clearSent('', 'hello'), true, 'what goes out is trimmed');
  assert.equal(drafts.get(''), '');
  drafts.set('', 'hello and more, typed while it was on its way');
  assert.equal(drafts.clearSent('', 'hello'), false);
  assert.equal(drafts.get(''), 'hello and more, typed while it was on its way');
  assert.equal(drafts.get(op(1)), 'for thread one');
  stop();
  drafts.set('', 'x');
  assert.equal(told, 4);
});

/** One message or part of the tab as a person on this kind of screen gets it */
async function part(node: ReactNode, extra: Partial<ChannelScope> = {}): Promise<string> {
  await i18n.changeLanguage('en');
  const nothing = () => undefined;
  const scope: ChannelScope = {
    projectId: 'p1',
    projectName: 'scratch',
    inline: channelInline([], null),
    me: { person: ME, device: MY_DEVICE },
    writes: true,
    narrow: false,
    touch: false,
    people: [],
    drafts: createDrafts(),
    openThread: nothing,
    react: nothing,
    openSheet: nothing,
    copy: nothing,
    ...extra,
  };
  return renderToStaticMarkup(
    <MemoryRouter>
      <TooltipProvider>
        <ChannelContext.Provider value={scope}>{node}</ChannelContext.Provider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

test('on a touch screen every message has a button to its actions, not only a long press', async () => {
  const message = <Message data={{ ...post(1, ana, 1, 'hi'), root: op(1) }} cont />;
  const touch = await part(message, { touch: true });
  assert.match(touch, /<button[^>]*class="icon-btn ch-more"[^>]*aria-label="More actions"[^>]*aria-haspopup="dialog"/);
  assert.ok(!touch.includes('ch-actions'));
  const mouse = await part(message);
  assert.ok(mouse.includes('ch-actions') && !mouse.includes('ch-more'));
});

test('a folded post still says whose it is to a screen reader', async () => {
  assert.match(await part(<Message data={{ ...post(1, anasAgent, 1, 'hi'), root: op(1) }} cont />), /<article[^>]*aria-label="Ana&#x27;s agent"/);
});

test('the emoji picker is named by what it does: react to a message, or write in the box', async () => {
  const react = await part(<EmojiGrid purpose="react" onPick={() => undefined} />);
  assert.ok(react.includes('aria-label="Reactions"') && react.includes('aria-label="More reactions"'));
  const insert = await part(<EmojiGrid purpose="insert" onPick={() => undefined} />);
  assert.ok(insert.includes('aria-label="Emoji"') && insert.includes('aria-label="More emoji"') && !insert.includes('eactions'));
});

test('the line of a tracker sync names the member before the device, which its owner may call anything', async () => {
  const text = async (by: SharedProjectAuthor) => (await part(<EventLine event={{ type: 'event', id: 't', kind: 'tracker', at: ago(1), tracker: 'github-issues', by }} />)).replace(/<[^>]+>/g, '');
  assert.match(await text({ ...jose, deviceName: 'Ana' }), /^Jose syncs GitHub.* from Ana/);
  assert.match(await text({ ...jose, personName: '' }), /^PC-Yeyo syncs GitHub/);
});

for (const lang of ['en', 'es'] as const) {
  const words = {
    en: { agent: 'Ana&#x27;s agent', replies: '3 replies', newReply: '· 1 new', fresh: 'New messages', claim: 'took the claim on', decision: 'Decision approved by Jose', today: 'Today', open: 'Open the chat', hint: 'Everyone in the project sees', older: 'Show older messages', empty: 'Nothing in the channel yet', viewer: 'your role in this project is Viewer', thread: 'in the scratch channel', none: 'No replies yet.', fail: 'The channel could not be read.' },
    es: { agent: 'Agente de Ana', replies: '3 respuestas', newReply: '· 1 nueva', fresh: 'Mensajes nuevos', claim: 'tomó la reserva de', decision: 'Decisión aprobada por Jose', today: 'Hoy', open: 'Abrir el chat', hint: 'Lo que escribas aquí lo ve todo el proyecto', older: 'Ver mensajes anteriores', empty: 'Aún no hay nada en el canal', viewer: 'tu rol en este proyecto es Lector', thread: 'en el canal de scratch', none: 'Aún no hay respuestas.', fail: 'No se ha podido leer el canal.' },
  }[lang];

  test(`${lang}: the stream draws posts, events, the marker, reactions, threads and the box`, async () => {
    const html = await render(lang);
    assert.match(html, /data-testid="channel-stream"/);
    assert.equal(html.match(/data-testid="channel-message"/g)?.length, 5);
    assert.equal(html.match(/data-testid="channel-event"/g)?.length, 2);
    assert.ok(html.includes(words.agent), 'an agent signs as its person\'s agent');
    assert.ok(html.includes('>Jose<'), 'the person signs with their own name (C3)');
    assert.ok(!html.includes(words.fresh), 'the marker waits for an answer of this visit: these pages are the cache of an earlier one');
    assert.ok(html.includes(words.claim) && html.includes(words.decision));
    assert.ok(html.includes(words.today));
    assert.ok(html.includes(words.replies) && html.includes(words.newReply), 'the link says where the unread reply is');
    assert.match(html, /class="ch-react mine"[^>]*aria-pressed="true"/);
    assert.match(html, /class="ch-mention">@Jose</);
    assert.match(html, /class="workitem-key boxed">SCR-2</);
    assert.equal(html.match(new RegExp(words.open, 'g'))?.length, 1, 'only my own agent links to its chat');
    assert.match(html, /href="\/chats\/chat-mine"/);
    assert.match(html, /data-testid="channel-input"/);
    assert.ok(html.includes(words.hint));
    assert.ok(!html.includes('channel-older'));
    assert.ok(!/<img/.test(html), 'nothing a member writes loads an image');
  });

  test(`${lang}: older pages are a button away`, async () => {
    assert.ok((await render(lang, { more: true })).includes(words.older));
  });

  test(`${lang}: an empty channel says what will show there, with an illustration`, async () => {
    const html = await render(lang, { entries: [] });
    assert.match(html, /data-testid="channel-empty"/);
    assert.ok(html.includes(words.empty));
    assert.match(html, /state-illustrated/);
  });

  test(`${lang}: a viewer reads without a box, reactions or a "+"`, async () => {
    const html = await render(lang, { role: 'viewer' });
    assert.ok(html.includes(words.viewer));
    assert.ok(!html.includes('channel-input'));
    assert.ok(!/<button[^>]*class="ch-react/.test(html));
    assert.match(html, /<span class="ch-react mine" role="img"/);
  });

  test(`${lang}: a thread opens beside the stream, its root on top and the box to reply`, async () => {
    const root = stream[2] as SharedProjectChannelPost;
    const html = await render(lang, { thread: { root, replies: [] } });
    assert.match(html, /data-testid="channel-thread"/);
    assert.ok(html.includes(words.thread));
    assert.ok(html.includes(words.none));
    assert.match(html, /data-testid="channel-reply-input"/);
  });

  test(`${lang}: while the first read is on its way the stream shows its loading rows, no box state yet`, async () => {
    const html = await render(lang, { error: true });
    assert.match(html, /skeleton/);
    assert.ok(!html.includes(words.fail) && !html.includes(words.empty));
  });
}
