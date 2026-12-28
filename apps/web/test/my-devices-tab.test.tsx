// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClaudioEvent, MeshStatus, MyDevicesAuthor, MyDevicesPage, MyDevicesPost, MyDevicesPresence, MyDevicesThread, OwnDevicesWakePolicy, Project, SharedProject } from '@claudio/shared';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { ApiRequestError } from '../src/api';
import i18n, { setLanguage } from '../src/i18n';
import { meKeys } from '../src/lib/api/me';
import { myDevicesKeys, myDevicesUnavailable } from '../src/lib/api/my-devices';
import { myDevicesSettingsKeys } from '../src/lib/api/my-devices-settings';
import { sharingKeys } from '../src/lib/api/sharing';
import { codeKey, deviceUnreached } from '../src/lib/devices-model';
import { targetsFor } from '../src/lib/events';
import { projectViews } from '../src/pages/dashboard/views';
import { postRefusal } from '../src/pages/home/my-devices/Composer';
import { MyDevicesContext, type MyDevicesScope } from '../src/pages/home/my-devices/context';
import { chatWhere, firstUnread, myDevicesRows, newestUnreadOf, orderDevices, readingOrder, unreadReplies } from '../src/pages/home/my-devices/model';
import { clearBody, confirmPublish, ProjectMyDevices, Unavailable } from '../src/pages/home/my-devices/MyDevices';
import { ownChatPath, Post } from '../src/pages/home/my-devices/Post';
import { Strip } from '../src/pages/home/my-devices/Strip';
import { threadSeenOp } from '../src/pages/home/my-devices/Thread';
import { createDrafts } from '../src/pages/home/channel/model';
import { holdPlacement } from '../src/pages/home/channel/rows';

// The My devices tab (plan docs/plans/my-devices-channel.md §6.3, W4b): the rows it draws from the
// space's pages with the Canal tab's grouping, the lines of a cleared and of a revoked device, the
// presence strip with its ring spinner only on a working chat and its catch-up line, Clear's
// confirmation, and what the person sees in both languages. The whole path is W5's browser spec.

const ME = 'a'.repeat(64);
const YEYO = 'e'.repeat(64);
const RATI = 'f'.repeat(64);
const OLD = 'c'.repeat(64);
const op = (n: number) => n.toString(16).padStart(64, '0');
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const hand: MyDevicesAuthor = { device: YEYO, deviceName: 'PC-Yeyo', self: true, chat: null, agent: null };
const agentHere: MyDevicesAuthor = { ...hand, chat: 'chat-here', agent: 'Claude' };
const agentRati: MyDevicesAuthor = { device: RATI, deviceName: 'PC-Rati', self: false, chat: 'chat-rati', agent: 'Claude' };

const post = (n: number, by: MyDevicesAuthor, minutes: number, text: string, unread = false, root: string | null = null): MyDevicesPost => ({ op: op(n), by, at: ago(minutes), text, root, unread });
const thread = (p: MyDevicesPost, replies: MyDevicesPost[] = []): MyDevicesThread => ({
  post: p,
  replies,
  replyCount: replies.length,
  olderReplies: 0,
  lastActivityAt: replies.at(-1)?.at ?? p.at,
});

// Newest first, as a page holds them
const threads: MyDevicesThread[] = [
  thread(post(4, agentRati, 2, 'Migrating `db.ts` on PC-Rati', true)),
  thread(post(3, agentHere, 10, 'Contract of types.ts settled'), [post(30, agentRati, 4, 'Taken into account', true, op(3))]),
  thread(post(2, hand, 54, 'Agents: do not touch the auth module')),
  thread(post(1, hand, 55, 'Starting the day')),
];

const presence: MyDevicesPresence = {
  devices: [
    { device: OLD, name: 'Laptop-Old', self: false, online: true, takesPart: 'needs-update', chats: [] },
    {
      device: RATI,
      name: 'PC-Rati',
      self: false,
      online: true,
      takesPart: 'yes',
      chats: [
        { chat: 'c2', device: RATI, title: 'Docs pass', live: false, working: false, item: null, branch: 'docs/pass', orchestration: null, task: null },
        { chat: 'c1', device: RATI, title: 'Migrate db', live: true, working: true, item: 'SCR-12', branch: 'feat/db', orchestration: null, task: null },
      ],
    },
    { device: YEYO, name: 'PC-Yeyo', self: true, online: true, takesPart: 'yes', chats: [{ chat: 'chat-here', device: YEYO, title: 'Types contract', live: true, working: false, item: null, branch: null, orchestration: 'o1', task: 'w2-core' }] },
  ],
  claims: [{ topic: 'contract:types.ts', device: RATI, deviceName: 'PC-Rati', chat: 'c1', since: ago(3), expiresInMs: 120_000, mine: false }],
  catchingUp: [{ device: RATI, deviceName: 'PC-Rati', have: 3200, of: 18000 }],
};

const page = (extra: Partial<MyDevicesPage> = {}): MyDevicesPage => ({
  projectId: 'p1',
  scope: 's'.repeat(64),
  threads,
  nextCursor: null,
  unread: 2,
  lastSeen: op(2),
  gaps: [],
  hidden: [],
  presence,
  size: { bytes: 2_400_000, ops: 18_000 },
  held: false,
  waitingWrites: 0,
  forks: [],
  ...extra,
});

const status: MeshStatus = {
  availability: 'running',
  unavailable: null,
  identity: { state: 'enrolled', deviceId: YEYO, deviceName: 'PC-Yeyo', person: ME, personName: 'Jose', holdsPersonKey: true, holdsProfileKey: true, addrs: [], relay: null, qr: null, enrol: { state: 'idle' } },
  keysMissing: false,
  loadError: null,
};
const wake: OwnDevicesWakePolicy = { mode: 'wake', dailyCap: null, minIntervalMs: null, allowBypass: false };
const project = { id: 'p1', name: 'scratch', key: 'SCR' } as Project;
const sharedProject = { projectId: 'p1', name: 'scratch', role: 'owner', members: [] } as unknown as SharedProject;

async function render(lang: 'en' | 'es', options: { page?: MyDevicesPage; shared?: boolean } = {}): Promise<string> {
  setLanguage(lang);
  await i18n.changeLanguage(lang);
  const client = new QueryClient();
  client.setQueryData(meKeys.status, status);
  client.setQueryData(sharingKeys.list, options.shared ? [sharedProject] : []);
  client.setQueryData(myDevicesSettingsKeys.wake, wake);
  client.setQueryData<InfiniteData<MyDevicesPage, string>>(myDevicesKeys.pages('p1', 'all'), { pages: [options.page ?? page()], pageParams: [''] });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/?view=my-devices']}>
        <TooltipProvider>
          <ToastProvider>
            <ConfirmProvider>
              <ProjectMyDevices project={project} />
            </ConfirmProvider>
          </ToastProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test('My devices is a tab of a git project whose person has another device, shared or not, beside Canal', () => {
  assert.ok(!projectViews(['board'], false, true).includes('my-devices'), 'alone, there is no one to write to');
  assert.ok(!projectViews(['board'], false, false, true).includes('my-devices'), 'without git there is no repository to meet in');
  assert.deepEqual(projectViews(['board'], false, true, true).slice(0, 3), ['board', 'people', 'my-devices'], 'on its own when not shared');
  assert.deepEqual(projectViews(['board'], true, true, true).slice(0, 4), ['board', 'people', 'channel', 'my-devices'], 'beside Canal when shared');
});

test('the stream reads oldest first, each thread once, grouped by author and broken by day and by a thread', () => {
  const twice = readingOrder([threads.slice(0, 3), threads.slice(2)]);
  assert.deepEqual(twice.map((t) => t.post.op), [op(1), op(2), op(3), op(4)], 'a thread two pages share is drawn once');
  const rows = myDevicesRows(twice, null, { gaps: [], hidden: [] }, NOW);
  const posts = rows.flatMap((r) => (r.kind === 'post' ? [r.cont] : []));
  assert.deepEqual(posts, [false, true, false, false], "the person's second post a minute later folds into the first; an agent on this device is not the person's hand");
});

test('"Mensajes nuevos" goes above the oldest unread thread, and seen moves only to an unread one on screen', () => {
  const order = readingOrder([threads]);
  assert.equal(firstUnread(order), op(4));
  const rows = myDevicesRows(order, op(4), { gaps: [], hidden: [] }, NOW);
  const at = rows.findIndex((r) => r.kind === 'new');
  const next = rows[at + 1];
  assert.ok(next?.kind === 'post' && next.thread.post.op === op(4) && !next.cont);
  assert.equal(newestUnreadOf(order, new Set([op(3), op(4)])), op(4));
  assert.equal(newestUnreadOf(order, new Set([op(3)])), null);
  assert.equal(unreadReplies(order[2] as MyDevicesThread), 1);
  assert.equal(threadSeenOp(order[2] as MyDevicesThread), op(30), "opening a thread marks its newest unread reply");
});

test("a cleared device's history is one line before its first post held, and a revoked device's posts one line at the top", () => {
  const order = readingOrder([threads]);
  const gap = { device: RATI, deviceName: 'PC-Rati', floor: 40, before: ago(2) };
  const hidden = { device: OLD, deviceName: 'Laptop-Old', count: 7 };
  const rows = myDevicesRows(order, null, { gaps: [gap], hidden: [hidden] }, NOW);
  assert.equal(rows[0]?.kind, 'hidden');
  const at = rows.findIndex((r) => r.kind === 'gap');
  const after = rows.slice(at + 1).find((r) => r.kind === 'post');
  assert.ok(after?.kind === 'post' && after.thread.post.op === op(4), 'the line stands just before the first post held after it');
  const top = myDevicesRows(order, null, { gaps: [{ ...gap, before: null }], hidden: [] }, NOW);
  assert.equal(top[0]?.kind, 'gap', 'with no post held after it, it opens the stream');
  const waits = myDevicesRows(order, null, { gaps: [{ ...gap, before: ago(9000) }], hidden: [], complete: false }, NOW);
  assert.ok(!waits.some((r) => r.kind === 'gap'), 'older than every post shown, it waits for the older pages');
  const ends = myDevicesRows(order.slice(0, 2), null, { gaps: [{ ...gap, before: ago(1) }], hidden: [] }, NOW);
  assert.equal(ends.at(-1)?.kind, 'gap', 'newer than every post shown, it closes the stream');
});

test('the strip lists the devices that take part first, this one leading, live chats first; one that cannot is last with why', () => {
  const ordered = orderDevices(presence.devices);
  assert.deepEqual(ordered.map((d) => d.name), ['PC-Yeyo', 'PC-Rati', 'Laptop-Old']);
  assert.deepEqual(ordered[1]?.chats.map((c) => c.title), ['Migrate db', 'Docs pass'], 'the working chat first');
  assert.deepEqual(chatWhere(presence.devices[2]?.chats[0] as never), { kind: 'task', value: 'w2-core' });
  assert.deepEqual(chatWhere(presence.devices[1]?.chats[1] as never), { kind: 'item', value: 'SCR-12' });
  assert.deepEqual(chatWhere(presence.devices[1]?.chats[0] as never), { kind: 'branch', value: 'docs/pass' });
});

for (const lang of ['en', 'es'] as const) {
  test(`the strip in ${lang}: the ring spinner only on the working chat, the claim, the catch-up and why a device is out`, async () => {
    setLanguage(lang);
  await i18n.changeLanguage(lang);
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <TooltipProvider>
          <Strip presence={presence} projectName="scratch" />
        </TooltipProvider>
      </MemoryRouter>,
    );
    assert.equal(html.match(/spinner-ring/g)?.length, 1, 'one chat works now: one ring, never on the others');
    assert.ok(html.includes('contract:types.ts'));
    const words =
      lang === 'en'
        ? ['Catching up with PC-Rati: 3,200 of 18,000', 'Cannot take part: its Claudio needs an update', 'PC-Rati holds it', 'Task w2-core', 'this device']
        : ['Poniéndose al día con PC-Rati: 3200 de 18.000', 'No puede participar: su Claudio necesita una actualización', 'La tiene PC-Rati', 'Tarea w2-core', 'este dispositivo'];
    for (const word of words) assert.ok(html.includes(word), `${lang}: ${word}`);
    assert.ok(html.includes('href="/chats/chat-here"'), "a chat of this device links to it");
    assert.ok(!html.includes('href="/chats/c1"'), "a chat on another device does not");
  });

  test(`the tab in ${lang}: the lock line, the filter, the posts, and nothing of reactions`, async () => {
    const html = await render(lang);
    const words =
      lang === 'en'
        ? ['Only your devices see this', 'All', 'Me', 'Agents', 'Agent on PC-Rati', 'Jose', 'on PC-Yeyo', '1 reply', '1 new', 'Only your devices see what you write here']
        : ['Solo lo ven tus dispositivos', 'Todo', 'Yo', 'Agentes', 'Agente en PC-Rati', 'Jose', 'en PC-Yeyo', '1 respuesta', '1 nueva', 'Lo que escribas aquí solo lo ven tus dispositivos'];
    for (const word of words) assert.ok(html.includes(word), `${lang}: ${word}`);
    assert.ok(!html.includes('ch-react'), 'no reactions in the first version');
    assert.ok(html.includes('data-testid="my-devices-strip"'));
    assert.ok(!html.includes('energy'), 'nothing here is the screen\'s one live surface');
  });

  test(`a cleared and a revoked device each read as one line in ${lang}`, async () => {
    const html = await render(lang, { page: page({ gaps: [{ device: RATI, deviceName: 'PC-Rati', floor: 40, before: ago(2) }], hidden: [{ device: OLD, deviceName: 'Laptop-Old', count: 3 }] }) });
    const words =
      lang === 'en'
        ? ['Older posts were cleared on PC-Rati', '3 posts of Laptop-Old are hidden: that device was revoked']
        : ['Las publicaciones anteriores se borraron en PC-Rati', '3 publicaciones de Laptop-Old están ocultas: ese dispositivo se revocó'];
    for (const word of words) assert.ok(html.includes(word), `${lang}: ${word}`);
  });

  test(`Clear asks first in ${lang}, saying how much it drops here and that the other devices keep theirs`, async () => {
    setLanguage(lang);
  await i18n.changeLanguage(lang);
    const body = clearBody(i18n.getFixedT(lang, 'myDevices'), 'scratch', { bytes: 2_400_000, ops: 18_000 });
    if (lang === 'en') {
      assert.match(body, /drops 18,000 posts, replies and messages \(2\.[34] MB/);
      assert.ok(body.includes('Your other devices keep their copy'));
    } else {
      assert.match(body, /Se borrarán 18\.000 publicaciones, respuestas y mensajes/);
      assert.ok(body.includes('Tus otros dispositivos conservan su copia'));
    }
  });

  test(`a project with no remote, and a person alone, say why the space does not open in ${lang}`, async () => {
    setLanguage(lang);
    await i18n.changeLanguage(lang);
    const draw = (why: 'no-scope' | 'alone' | 'no-space') =>
      renderToStaticMarkup(
        <MemoryRouter>
          <Unavailable why={why} />
        </MemoryRouter>,
      );
    assert.ok(draw('no-scope').includes(lang === 'en' ? 'Add a remote so your other devices find this repository.' : 'Añade un remoto para que tus otros dispositivos encuentren este repositorio.'));
    const alone = draw('alone');
    assert.ok(alone.includes(lang === 'en' ? 'This space opens once you link another of your devices.' : 'Este espacio se abre cuando vinculas otro de tus dispositivos.'));
    assert.ok(alone.includes('href="/me"'));
    // L2 of the security review: a daemon without the space is not "add a remote"
    const old = draw('no-space');
    assert.ok(old.includes(lang === 'en' ? 'Update Claudio on this device' : 'Actualiza Claudio en este dispositivo'));
    assert.ok(!old.includes(lang === 'en' ? 'Add a remote' : 'Añade un remoto'));
  });
}

// The owner's ruling 4: a device restored from a backup holds its writes until it caught up, and a fork
// that happens anyway is told on the tab, never silent
for (const lang of ['en', 'es'] as const) {
  test(`the tab in ${lang} says when this device holds its writes, and names a device whose history forked`, async () => {
    const quiet = await render(lang);
    assert.ok(!quiet.includes('data-testid="my-devices-held"') && !quiet.includes('data-testid="my-devices-fork"'), 'nothing said when all is well');
    const html = await render(lang, { page: page({ held: true, waitingWrites: 2, forks: [{ device: RATI, deviceName: 'PC-Rati', seq: 7, at: ago(1) }] }) });
    assert.ok(html.includes('data-testid="my-devices-held"'));
    assert.ok(html.includes('data-testid="my-devices-fork"'));
    const words = lang === 'en' ? ['catches up with another of your devices', '2 posts or messages wait', 'PC-Rati', 'forked'] : ['se ponga al día con otro de tus dispositivos', '2 publicaciones o mensajes esperan', 'PC-Rati', 'se bifurcó'];
    for (const w of words) assert.ok(html.includes(w), w);
  });
}

test('Publish to the project channel is offered only in a shared project', async () => {
  const { postEntries } = await import('../src/pages/home/my-devices/Post');
  setLanguage('en');
  await i18n.changeLanguage('en');
  const t = i18n.getFixedT('en', 'myDevices');
  const target = { op: op(1), root: op(1), text: 'x', author: 'Jose', at: ago(1) };
  assert.deepEqual(postEntries(t, target, () => undefined, null).map((e) => e.id), ['copy']);
  assert.deepEqual(postEntries(t, target, () => undefined, async () => undefined).map((e) => e.id), ['copy', 'publish']);
  const shared = await render('en', { shared: true });
  const alone = await render('en');
  assert.ok(shared.includes('data-testid="my-devices-stream"') && alone.includes('data-testid="my-devices-stream"'));
});

test("an agent's chat links only when it runs on this device, and a refusal reads in words", async () => {
  assert.equal(ownChatPath(agentHere), '/chats/chat-here');
  assert.equal(ownChatPath(agentRati), null);
  assert.equal(ownChatPath(hand), null);
  assert.equal(postRefusal(new ApiRequestError('x', 400, undefined, 'my-devices.too-large')), 'tooLong');
  assert.equal(postRefusal(new ApiRequestError('x', 409, undefined, 'my-devices.forked')), 'forked');
  assert.equal(postRefusal(new Error('boom')), 'fallback');
  assert.equal(myDevicesUnavailable(new ApiRequestError('x', 404, undefined, 'my-devices.no-scope')), 'no-scope');
  assert.equal(myDevicesUnavailable(new ApiRequestError('x', 409, undefined, 'my-devices.alone')), 'alone');
  assert.equal(myDevicesUnavailable(new ApiRequestError('x', 503, undefined, 'my-devices.no-space')), 'no-space');
  assert.equal(myDevicesUnavailable(new Error('x')), null);
  // A post drawn alone, as the thread panel draws it
  setLanguage('en');
  await i18n.changeLanguage('en');
  const scope: MyDevicesScope = { projectId: 'p1', projectName: 'scratch', me: { person: ME, personName: 'Jose', device: YEYO }, narrow: false, touch: true, drafts: createDrafts(), openThread: () => undefined, openSheet: () => undefined, copy: () => undefined, publish: null };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <TooltipProvider>
        <MyDevicesContext.Provider value={scope}>
          <Post post={post(9, agentHere, 1, 'hello')} />
        </MyDevicesContext.Provider>
      </TooltipProvider>
    </MemoryRouter>,
  );
  assert.ok(html.includes('Agent on PC-Yeyo') && html.includes('href="/chats/chat-here"') && html.includes('ch-more'), 'a touch screen gets the "⋯" in place of the hover bar');
});

test('mesh.my-devices refreshes the tab of that project, or every project when none is open here', () => {
  const event = (projectId: string | null) => ({ type: 'mesh.my-devices', projectId, scope: 's', change: 'posts', at: ago(0) }) as unknown as ClaudioEvent;
  assert.deepEqual(targetsFor(event('p1')).map(([key]) => key), [myDevicesKeys.project('p1')]);
  assert.deepEqual(targetsFor(event(null)).map(([key]) => key), [myDevicesKeys.all]);
});

test('the stylesheet of the tab uses tokens only, in both themes', () => {
  const css = readFileSync(new URL('../src/styles/my-devices.css', import.meta.url), 'utf8');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(|\d+ms\b/i.test(css), 'no colour or duration by hand');
  assert.ok(!/border-radius:\s*\d/.test(css), 'no radius by hand');
});

// H1 of the web-and-tests review: publishing is the one action of the tab that leaves the person's own
// devices, and a channel post cannot be taken back from other people's: it asks first, naming who will
// read it and quoting what goes out, and sends nothing on Cancel
for (const lang of ['en', 'es'] as const) {
  test(`publishing a private post to the channel asks first in ${lang}, naming the audience and quoting the text`, async () => {
    setLanguage(lang);
    await i18n.changeLanguage(lang);
    const t = i18n.getFixedT(lang, 'myDevices');
    const asked: { title: string; body?: unknown; confirmLabel?: string; danger?: boolean }[] = [];
    const sent: string[] = [];
    const text = 'Token for staging: abc123\nSecond line that is not quoted';
    let answer = false;
    const confirm = async (options: (typeof asked)[number]) => {
      asked.push(options);
      return answer;
    };
    await confirmPublish(confirm, t, 'scratch', text, (x) => sent.push(x));
    assert.equal(sent.length, 0, 'Cancel sends nothing');
    const [first] = asked;
    assert.ok(first);
    const body = String(first.body);
    assert.ok(body.includes('Token for staging: abc123'), 'the first line of the text is quoted');
    assert.ok(!body.includes('Second line'), 'one line, not the whole post');
    const audience = lang === 'en' ? 'every member of scratch' : 'todos los miembros de scratch';
    assert.ok(first.title.includes('scratch') && body.includes(audience), `${lang}: the audience is named`);
    assert.equal(first.confirmLabel, lang === 'en' ? 'Publish' : 'Publicar');
    assert.ok(!first.danger, 'explicit, not destructive');
    answer = true;
    await confirmPublish(confirm, t, 'scratch', text, (x) => sent.push(x));
    assert.deepEqual(sent, [text], 'Publish sends the whole text, once');
  });

  // web-3 of the final review: the quote is what tells the person which post leaves; a first line with
  // no words of its own (a code fence, a rule, a bare heading or quote mark) quoted nothing at all
  test(`publishing quotes the first words of the post, past a fence or a bare mark, in ${lang}`, async () => {
    setLanguage(lang);
    await i18n.changeLanguage(lang);
    const t = i18n.getFixedT(lang, 'myDevices');
    const quoted = async (text: string): Promise<string> => {
      let body = '';
      await confirmPublish(
        async (options) => {
          body = String(options.body);
          return false;
        },
        t,
        'scratch',
        text,
        () => {},
      );
      return body;
    };
    assert.ok((await quoted('```\nAWS_SECRET=abc123\n```')).includes('AWS_SECRET=abc123'), 'past an opening fence');
    assert.ok((await quoted('```bash\nexport TOKEN=abc123\n```')).includes('export TOKEN=abc123'), 'past a fence with its language, not "bash"');
    assert.ok((await quoted('~~~\nkey: abc123\n~~~')).includes('key: abc123'), 'past a tilde fence');
    assert.ok((await quoted('#\n>\n\nDeploy key abc123')).includes('Deploy key abc123'), 'past bare heading and quote marks');
    assert.ok((await quoted('---\nRelease notes')).includes('Release notes'), 'past a horizontal rule');
    assert.ok((await quoted('## Staging token\nabc123')).includes('Staging token'), 'a heading with words is quoted, marks stripped');
  });

  // L4: one post is not "1 posts"
  test(`Clear's confirmation counts one post in the singular in ${lang}`, async () => {
    setLanguage(lang);
    await i18n.changeLanguage(lang);
    const body = clearBody(i18n.getFixedT(lang, 'myDevices'), 'scratch', { bytes: 900, ops: 1 });
    if (lang === 'en') assert.match(body, /drops 1 post, reply or message \(/);
    else assert.match(body, /Se borrará 1 publicación, respuesta o mensaje \(/);
  });
}

// web-1 of the final review: the stream's posts are drawn with LazyMarkdown, so on a cold load of the
// tab each post shows as typed and then grows when the renderer's chunk lands, after the tab had placed
// its end or its "new messages" line against the raw heights. Both stream tabs fetch the renderer with
// their own code, and keep their first placement while the rows settle, until the person moves the page
test('the My devices and Canal tabs fetch the Markdown renderer as their code loads', () => {
  for (const file of ['../src/pages/home/my-devices/MyDevices.tsx', '../src/pages/home/channel/Channel.tsx']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(source, /^preloadMarkdown\(\);$/m, `${file} preloads the renderer at module scope`);
  }
});

/** A stream whose growth the test drives, and the page the person moves */
function fakeStream() {
  const page = new EventTarget();
  let resized: (() => void) | null = null;
  let watching = 0;
  const env = {
    events: page,
    observeResize: (_target: unknown, onResize: () => void) => {
      resized = onResize;
      watching += 1;
      return () => {
        resized = null;
        watching -= 1;
      };
    },
  };
  return { page, env, grow: () => resized?.(), watching: () => watching };
}

test('a stream keeps its first placement while its posts grow, until the person moves the page', () => {
  for (const move of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
    const stream = fakeStream();
    let placed = 0;
    const stop = holdPlacement({} as Element, () => (placed += 1), stream.env);
    stream.grow();
    stream.grow();
    assert.equal(placed, 2, 'the renderer landed and the posts grew: placed again each time');
    stream.page.dispatchEvent(new Event(move));
    stream.grow();
    assert.equal(placed, 2, `after a ${move} the person has the page: nothing moves it`);
    assert.equal(stream.watching(), 0, 'and nothing watches any more');
    stop();
  }
  const stream = fakeStream();
  let placed = 0;
  const stop = holdPlacement({} as Element, () => (placed += 1), stream.env);
  stop();
  stream.grow();
  assert.equal(placed, 0, 'stopped (the tab left, a thread placed its own row), it places nothing');
  assert.equal(stream.watching(), 0);
});

test("another device's tab that could not read its project there names the device and why, in both languages", async () => {
  assert.equal(deviceUnreached('forward.connection-lost'), 'forward.connection-lost');
  assert.equal(deviceUnreached('forward.device-offline'), 'forward.device-offline');
  assert.equal(deviceUnreached('forward.device-forbidden'), null, 'a refusal is no failure to reach it');
  assert.equal(deviceUnreached('my-devices.no-scope'), null);
  assert.equal(deviceUnreached(undefined), null);
  const words = {
    en: 'PC-Work could not be reached: the connection to it was lost.',
    es: 'No se ha podido contactar con PC-Work: se ha perdido la conexión con él.',
  } as const;
  for (const lang of ['en', 'es'] as const) {
    setLanguage(lang);
    await i18n.changeLanguage(lang);
    const reason = i18n.t(`devices:codes.${codeKey('forward.connection-lost')}`);
    assert.equal(i18n.t('myDevices:errors.deviceUnreachable', { device: 'PC-Work', reason }), words[lang]);
  }
});
