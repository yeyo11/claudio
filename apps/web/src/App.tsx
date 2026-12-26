import {
  CalendarClock,
  Blocks,
  ChartColumn,
  UsersRound,
  UserRound,
  FolderGit2,
  House,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Settings2,
  SquareCheck,
  SquareTerminal,
  Workflow,
  CircleSlash,
} from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, chatListQuery, keys, useOpenTaskCount } from './api';
import { useMeshStatus } from './lib/api/me';
import { HARNESSES_PATH } from './pages/harnesses/model';
import { meshOff } from './lib/me-model';
import { SignatureHost } from './components/SignatureHost';
import { CommandPalette, CommandPaletteTrigger, NEW_ORCHESTRATION_PATH, RUN_WORKFLOW_EVENT } from './components/CommandPalette';
import type { MenuItem } from '@claudio/ui/components/controls/Menu';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { DetailHost } from './components/DetailHost';
import { MoreDevice } from './components/devices/CurrentDevice';
import { UpdateAllHost, VersionNotice } from './components/devices/UpdateAll';
import { BrandMark, ICON, ICON_SM, ClaudioGlyph } from '@claudio/ui/components/icons';
import { NotificationHost } from './components/Notifications';
import { PageTransition, SlidingIndicator, StatusDot } from '@claudio/ui/components/motion';
import { lazyPage, ReloadBanner } from './components/ReloadOffer';
import { QuitQuestion } from './components/QuitQuestion';
import { ServerSkewBanner } from './components/ServerSkew';
import { Fab } from './components/shell/Fab';
import { useOwnPhoneHeader, usePhoneHeaderMark } from './components/shell/PhoneHeader';
import { LiveSection, useLive } from './components/shell/live';
import { AccountCard, StatusBar, useConnection } from './components/shell/StatusBar';
import { useRailCollapsed } from './components/shell/rail';
import { TopBar } from './components/shell/TopBar';
import { isActive, NavDot, navTarget, TabBar, type NavItem } from './components/shell/TabBar';
import { HostRefused } from './components/HostRefused';
import { SignIn } from './components/SignIn';
import { Unreachable } from './components/Unreachable';
import { useSetupGate } from './lib/first-run';
import { Empty, Skeleton } from '@claudio/ui/components/ui';
import { useUsageNow } from './lib/usage-now';
import { useAuthChallenge, useAuthSettled, useHostRefusal } from './lib/auth';
import { listRequest } from '@claudio/chat-ui/lib/chat-model';
import { useDesktopNavigation } from './lib/desktop';
import { useKeyboardInset } from './lib/viewport';
import { useEventFeed } from './lib/events';
import { reachability, useUnreachable } from './lib/reachability';
import { ProjectScopeProvider, useProjectScope } from './lib/project-scope';
import { useServerScope } from './lib/server-scope';
import { terminalWindowId } from './components/terminal/terminal-window';
import { TerminalBarProvider, useTerminalBar } from './components/terminal/terminal-bar';
import { useTerminalAccess, useTerminalList } from './components/terminal/use-terminals';
import { runningCount } from './components/terminal/terminal-model';
import { fabFor, hidesTabBar } from './lib/shell-live';
import { NEW_TASK_PATH, TASKS_PATH } from './lib/work-items';
import { Accounts } from './pages/Accounts';
import { Home } from './pages/Home';
import { CLAUDIO_ASSISTANT_PATH } from './pages/claudio-assistant/model';
import { settingsHref } from './pages/config/settingsGroups';

// Only the landing pages ship in the main bundle; everything else loads on first visit
const ChatView = lazyPage(() => import('./pages/ChatView').then((m) => m.ChatView));
const loadChangesReview = () => import('./pages/ChangesReview');
const ChatChangesReview = lazyPage(() => loadChangesReview().then((m) => m.ChatChangesReview));
const TaskChangesReview = lazyPage(() => loadChangesReview().then((m) => m.TaskChangesReview));
const IntegrationChangesReview = lazyPage(() => loadChangesReview().then((m) => m.IntegrationChangesReview));
const WorkItemChangesReview = lazyPage(() => loadChangesReview().then((m) => m.WorkItemChangesReview));
// Loaded ahead of a visit too: the list is where most visits go after the landing page
const loadChats = () => import('./pages/Chats');
const Chats = lazyPage(() => loadChats().then((m) => m.Chats));
// Nobody waits for the code warmed up ahead of a visit, so its failure is not thrown: a service
// worker stopped with the request in flight aborts it (docs/plans/e2e-blank-page.md), and left
// unhandled that reached the console as an uncaught error. A visit loads the code again through
// `lazyPage`, which tells a chunk that is really gone.
const warmChatsCode = () => void loadChats().catch(() => undefined);
const NewChat = lazyPage(() => import('./pages/NewChat').then((m) => m.NewChat));
const Orchestration = lazyPage(() => import('./pages/Orchestration').then((m) => m.Orchestration));
const OrchestrationDetail = lazyPage(() => import('./pages/OrchestrationDetail').then((m) => m.OrchestrationDetail));
const DeviceCopyChat = lazyPage(() => import('./pages/DeviceCopyChat').then((m) => m.DeviceCopyChat));
const DeviceCopyOrchestration = lazyPage(() => import('./pages/DeviceCopyOrchestration').then((m) => m.DeviceCopyOrchestration));
const Terminals = lazyPage(() => import('./pages/Terminals').then((m) => m.Terminals));
const TerminalDock = lazyPage(() => import('./components/terminal/TerminalDock').then((m) => m.TerminalDock));
const TerminalWindow = lazyPage(() => import('./pages/TerminalWindow').then((m) => m.TerminalWindow));
const TerminalScreen = lazyPage(() => import('./pages/Terminals').then((m) => m.TerminalScreen));
const Projects = lazyPage(() => import('./pages/Projects').then((m) => m.Projects));
const NewProject = lazyPage(() => import('./pages/projects/NewProject').then((m) => m.NewProject));
const JoinSharedProject = lazyPage(() => import('./pages/sharing/JoinPage').then((m) => m.JoinPage));
const ClaudioAssistant = lazyPage(() => import('./pages/claudio-assistant/Entry').then((m) => m.ClaudioAssistant));
const AssistantPage = lazyPage(() => import('./pages/assistant/Assistant').then((m) => m.AssistantPage));
const HarnessReviewPage = lazyPage(() => import('./pages/home/harness/HarnessReview').then((m) => m.HarnessReviewPage));
const TasksBoard = lazyPage(() => import('./pages/tasks/Board').then((m) => m.Board));
const Milestones = lazyPage(() => import('./pages/tasks/Milestones').then((m) => m.Milestones));
const ForYou = lazyPage(() => import('./pages/tasks/ForYou').then((m) => m.ForYou));
const WorkItemPage = lazyPage(() => import('./pages/tasks/WorkItem').then((m) => m.WorkItemPage));
const RunWorkflowDialog = lazyPage(
  () => import('./components/RunWorkflowDialog').then((m) => m.RunWorkflowDialog),
  // A dialog has no page to stand in for: the banner alone says what happened
  () => null,
);
const Schedules = lazyPage(() => import('./pages/Schedules').then((m) => m.Schedules));
const ScheduleEditor = lazyPage(() => import('./pages/ScheduleEditor').then((m) => m.ScheduleEditor));
const HarnessLibraryPage = lazyPage(() => import('./pages/harnesses/Library').then((m) => m.HarnessLibraryPage));
const HarnessDetailPage = lazyPage(() => import('./pages/harnesses/HarnessDetail').then((m) => m.HarnessDetailPage));
const Usage = lazyPage(() => import('./pages/Usage').then((m) => m.Usage));
const Me = lazyPage(() => import('./pages/Me').then((m) => m.Me));
const Settings = lazyPage(() => import('./pages/Settings').then((m) => m.Settings));
// Shown once, on a first start: no reason to ship it in the main bundle
const SetupAssistant = lazyPage(() => import('./components/setup/SetupAssistant').then((m) => m.SetupAssistant));

/** A list prefetched on hover is used as it is if the click comes within this long. */
const PREFETCH_FRESH_MS = 10_000;

/** Settings keeps one page across its groups and details: moving between them is not a new page. */
const transitionKey = (pathname: string) => (pathname === '/settings' || pathname.startsWith('/settings/') ? '/settings' : pathname);


/**
 * Keeps the app's end of the unreachable-server screen: the events that say the network may be back
 * (online, focus, a tab shown again) retry the server at once, and when it answers the queries are
 * read again where they stand, with no reload. The events feed reopens itself (lib/events.ts), and a
 * version that changed meanwhile arrives with its hello and raises the reload banner as it always did.
 */
function useReachabilityWatch(): void {
  const client = useQueryClient();
  useEffect(() => reachability.watch(window), []);
  useEffect(() => reachability.onRecovered(() => void client.invalidateQueries()), [client]);
}

export function App() {
  const { pathname } = useLocation();
  useReachabilityWatch();
  // A guarded wrapper reached without a credential answers 401 to everything, so the shell is not
  // mounted at all: one screen that asks, instead of every page failing on its own
  const challenge = useAuthChallenge();
  const refusal = useHostRefusal();
  const settled = useAuthSettled();
  // A terminal in a window of its own is the terminal and nothing else: no shell, no first-run gate,
  // and no quit question, which the desktop asks in the main window only
  const detached = terminalWindowId(pathname);
  if (detached && !refusal && !challenge) {
    if (!settled) return null;
    return (
      <Suspense fallback={null}>
        <TerminalWindow id={detached} />
      </Suspense>
    );
  }
  // The desktop may ask whether to keep working on quit from any screen of the main window: the sign-in
  // and the first run included, so it never falls back to the shell's English dialog there
  return (
    <>
      <AppScreen refusal={refusal} challenge={challenge} settled={settled} />
      {!detached && <QuitQuestion />}
    </>
  );
}

function AppScreen({ refusal, challenge, settled }: { refusal: ReturnType<typeof useHostRefusal>; challenge: ReturnType<typeof useAuthChallenge>; settled: boolean }) {
  // A host the wrapper does not answer to is told first: signing in could not get past it
  if (refusal) return <HostRefused refusal={refusal} />;
  if (challenge) return <SignIn mode={challenge} />;
  if (!settled) return null;
  return <FirstRunGate />;
}

/** The setup assistant in place of the app, until it is finished or skipped */
function FirstRunGate() {
  // Setting up this machine is the hub's business; a remote has its own first run, on its own screen
  const { remote } = useServerScope();
  return remote ? <ScopedShell /> : <LocalFirstRunGate />;
}

function LocalFirstRunGate() {
  const gate = useSetupGate();
  const unreachable = useUnreachable();
  // Held back for the read, as the sign-in is, so the shell does not flash and then vanish. When the
  // read cannot be made because the server cannot be reached, that is the screen: not a blank page
  if (gate.state === 'pending') return unreachable ? <Unreachable standalone /> : null;
  if (gate.state === 'shown') {
    return (
      <Suspense fallback={null}>
        <SetupAssistant onFinish={gate.finish} />
      </Suspense>
    );
  }
  return <ScopedShell />;
}

function ScopedShell() {
  // The project selector scopes pages far from the top bar, so it lives above all of them
  return (
    <ProjectScopeProvider>
      <TerminalBarProvider>
        <Shell />
      </TerminalBarProvider>
    </ProjectScopeProvider>
  );
}

/** A page of this device asked for inside another device's scope: a full load to this device's own address */
function ToThisDevice({ path }: { path: string }) {
  useEffect(() => window.location.replace(path), [path]);
  return null;
}

/** The same address on this device: the router's location is already without the scope's prefix */
function ToThisDeviceHere() {
  const { pathname, search } = useLocation();
  return <ToThisDevice path={`${pathname}${search}`} />;
}

/** The terminal panel, docked above the status bar on every page; its code loads when it is first shown */
function TerminalSlot() {
  const bar = useTerminalBar();
  if (!bar.open) return null;
  return (
    <Suspense fallback={null}>
      <TerminalDock />
    </Suspense>
  );
}

function Shell() {
  const navigate = useNavigate();
  const { project, settled } = useProjectScope();
  const { pathname, search } = useLocation();
  // A phone's detail screens are headed by the page itself, by route (components/shell/phone-header.ts).
  // `bare` is `useOwnPhoneHeader`, the condition PhoneHeader.tsx defines for a page heading itself, so
  // the shell hiding its top bar and a page drawing its own cannot drift apart.
  const phoneHeader = usePhoneHeaderMark();
  const bare = useOwnPhoneHeader();
  const { t } = useTranslation(['components', 'connectors', 'shell', 'home', 'terminal', 'me']);
  // The same queries the Home usage widgets read, so the status bar never fetches its own
  const now = useUsageNow();
  const overview = now.overview;
  // The one connection that keeps every page current; the status bar shows when it is down
  const feed = useEventFeed();
  useDesktopNavigation();
  useKeyboardInset();
  const counts = overview.data?.counts;
  const connection = useConnection(overview, feed === 'open');
  const live = useLive(counts);
  const openTasks = useOpenTaskCount(project, settled);
  const [collapsed, setCollapsed] = useRailCollapsed();
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const queryClient = useQueryClient();
  const unreachable = useUnreachable();

  // Pointing at Chats is a good sign of a click: its code and the list it opens on (no filters, the
  // top bar's project) start loading then, so the page opens with its rows instead of a skeleton.
  // The code alone is also fetched once the browser is idle; the list is not, being the heaviest read.
  const warmChats = useCallback(() => {
    warmChatsCode();
    // Before the scope is known the page would not read this entry, but the one of its project
    if (!settled) return;
    const filter = { ...listRequest({ internal: false, workers: false }), ...(project ? { project: project.id } : {}) };
    void queryClient.prefetchQuery({ ...chatListQuery(filter), staleTime: PREFETCH_FRESH_MS });
  }, [queryClient, project, settled]);
  useEffect(() => {
    if (typeof requestIdleCallback === 'function') {
      const idle = requestIdleCallback(warmChatsCode, { timeout: 5000 });
      return () => cancelIdleCallback(idle);
    }
    const timer = setTimeout(warmChatsCode, 2000);
    return () => clearTimeout(timer);
  }, []);

  // A route change is silent to a screen reader and leaves keyboard focus on a link that may no
  // longer be there, so focus moves to the page, unless the page already took it (an autofocus).
  // While a dialog holds the focus it waits: a redirect can commit after the person opened the
  // palette (portalled outside main), which keeps it; the dialog that navigated closes, and the
  // focus it leaves on the body comes to the page then.
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    let frame = 0;
    const park = () => {
      const main = mainRef.current;
      const active = document.activeElement;
      if (active?.isConnected && active.closest('[role=dialog], [role=alertdialog]')) {
        frame = requestAnimationFrame(park);
        return;
      }
      if (main && !main.contains(active) && (frame === 0 || !active || active === document.body || !active.isConnected)) {
        main.focus({ preventScroll: true });
      }
    };
    park();
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  // The palette asks for the workflow dialog it cannot host itself
  useEffect(() => {
    const open = () => setWorkflowOpen(true);
    window.addEventListener(RUN_WORKFLOW_EVENT, open);
    return () => window.removeEventListener(RUN_WORKFLOW_EVENT, open);
  }, []);

  // Read from release.json, never from GitHub; `system.release` refetches it (lib/events.ts)
  const release = useQuery({ queryKey: keys.release, queryFn: () => api.release() });
  const updateAvailable = release.data?.updateAvailable === true;

  const home: NavItem = { to: '/', label: t('nav.home'), icon: House, count: { value: counts?.chatsWaiting, what: t('nav.badge.waiting') } };
  // The global assistant: Claudio's glyph is its mark, never the gradient, so the entry costs no gradient slot
  const assistant: NavItem = { to: CLAUDIO_ASSISTANT_PATH, label: t('nav.assistant'), icon: ClaudioGlyph };
  const chats: NavItem = { to: '/chats', label: t('nav.chats'), icon: MessagesSquare, count: { value: counts?.chatsWorking, what: t('nav.badge.working'), live: true } };
  // The open items of the scope: neutral, since an item waiting in a column is not something running
  const tasks: NavItem = { to: TASKS_PATH, label: t('shell:nav.tasks'), icon: SquareCheck, count: { value: openTasks, what: t('shell:nav.open', { count: openTasks ?? 0 }) } };
  const orchestrations: NavItem = {
    to: '/orchestration',
    label: t('nav.orchestrations'),
    icon: Workflow,
    count: { value: counts?.orchestrationsRunning, what: t('nav.badge.running'), live: true },
  };
  // The phone has no status bar: the More sheet is where its terminals are reached from
  const terminalAccess = useTerminalAccess();
  const runningTerminals = runningCount(useTerminalList({ all: true }, terminalAccess).terminals);
  const terminals: NavItem = { to: '/terminals', label: t('terminal:page.title'), icon: SquareTerminal, count: { value: runningTerminals, what: t('terminal:bar.running') } };
  const schedules: NavItem = { to: '/schedules', label: t('nav.schedules'), icon: CalendarClock };
  const projects: NavItem = { to: '/projects', label: t('nav.projects'), icon: FolderGit2 };
  const harnesses: NavItem = { to: HARNESSES_PATH, label: t('nav.harnesses'), icon: Blocks };
  const accounts: NavItem = { to: '/accounts', label: t('nav.accounts'), icon: UsersRound };
  const usage: NavItem = { to: '/usage', label: t('nav.usage'), icon: ChartColumn };
  // The person and their devices (docs/me-page.md). Asked of this Claudio, the hub, whatever the scope.
  // While the mesh cannot run here the entry stays, shown off with the reason (decision X5 B): the
  // page it leads to says why and what to do
  const meshStatus = useMeshStatus();
  const off = meshOff(meshStatus.data);
  const me: NavItem = { to: '/me', label: t('me:nav'), icon: UserRound, ...(off ? { off: t(`me:off.short.${off}`) } : {}) };
  // Inside another device's scope the person's own page is this device's alone (decision 2.5 A)
  const { deviceId } = useServerScope();
  const meEntry = deviceId ? [] : [me];
  const settings: NavItem = {
    to: '/settings',
    label: t('nav.settings'),
    icon: Settings2,
    // The dot leads straight to the Updates section of General
    ...(updateAvailable ? { dot: t('nav.badge.update'), target: settingsHref('general', { section: 'updates' }) } : {}),
  };
  // What a person does, then where it happens: the sidebar's two groups
  const groups = [
    { id: 'work', label: t('shell:nav.work'), items: [home, assistant, chats, tasks, orchestrations, schedules] },
    { id: 'space', label: t('shell:nav.space'), items: [projects, harnesses, accounts, usage, ...meEntry, settings] },
  ];
  const items = groups.flatMap((group) => group.items);

  // A project's page lives at `/`: the sidebar and the tab bar mark Projects there, not Home
  const projectPage = pathname === '/' && Boolean(project);
  const current = items.find((item) => isActive(item, pathname, projectPage));

  const newChat = () => navigate(project?.exists ? `/chats/new?cwd=${encodeURIComponent(project.path)}` : '/chats/new');
  const newOrchestration = () => navigate(NEW_ORCHESTRATION_PATH);
  const newTask = () => navigate(NEW_TASK_PATH);
  // What else a person can start: behind "New chat ▾" in the top bar, and in the phone's More sheet
  const startEntries: MenuItem[] = [
    { id: 'run-workflow', label: t('shell.runWorkflow'), icon: Play, onSelect: () => setWorkflowOpen(true) },
    { id: 'new-orchestration', label: t('shell:topbar.newOrchestration'), icon: Workflow, onSelect: newOrchestration },
  ];

  // The phone has no status bar: its More sheet says the same, in two lines
  const connectionLink = (
    <NavLink to={settingsHref('claude-code', { section: 'sign-in' })} className="more-connection">
      <StatusDot tone={connection.tone} live={connection.live} />
      <span className="more-connection-text">
        <span className="more-connection-title ellipsis">{connection.title}</span>
        {connection.detail && <span className="more-connection-detail ellipsis">{connection.detail}</span>}
      </span>
    </NavLink>
  );

  const tabBar = !hidesTabBar(pathname, search);
  const fab = fabFor(pathname, search) !== null;

  // In the icon rail the labels are hidden, so they move into tooltips
  const railTip = (label: string) => (collapsed ? label : undefined);

  return (
    <>
    {/* While the server cannot be reached the screen stands in for the whole shell (D9): its
        controls would act on nothing, and its live rows and counts are what the server said last.
        The shell stays mounted, out of sight, so a half-written message survives the outage */}
    {unreachable && <Unreachable standalone />}
    <div className={`shell ${collapsed ? 'shell-rail' : ''} ${tabBar ? 'shell-has-tabbar' : ''} ${fab ? 'shell-has-fab' : ''} ${bare ? 'shell-bare' : ''} ${unreachable ? 'shell-held' : ''}`} data-phone-header={phoneHeader}>
      <a
        href="#main"
        className="skip-link"
        onClick={(event) => {
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        {t('shell.skipToContent')}
      </a>

      <aside id="sidebar" className="sidebar" aria-label={t('shell.sidebar')}>
        <div className="sidebar-head">
          <Tooltip content={railTip('Claudio')} side="right">
            <NavLink to="/" className="brand" aria-label="Claudio">
              <BrandMark />
              <span className="brand-name">Claudio</span>
            </NavLink>
          </Tooltip>
          <Tooltip content={collapsed ? t('shell.expandSidebar') : t('shell.collapseSidebar')} side="right">
            <button
              type="button"
              className="icon-btn sidebar-collapse"
              aria-label={collapsed ? t('shell.expandSidebar') : t('shell.collapseSidebar')}
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? <PanelLeftOpen {...ICON} /> : <PanelLeftClose {...ICON} />}
            </button>
          </Tooltip>
        </div>

        <CommandPaletteTrigger className="sidebar-search" />

        <nav className="nav" aria-label={t('shell.mainNavigation')}>
          {groups.map((group) => (
            <div key={group.id} className="nav-group" role="group" aria-labelledby={`nav-group-${group.id}`}>
              {/* Work is where the sidebar starts, so only Space shows its name; both have one */}
              <span id={`nav-group-${group.id}`} className={`nav-group-label ${group.id === 'work' ? 'sr-only' : ''}`.trim()}>
                {group.label}
              </span>
              {group.items.map((item) => {
                const active = isActive(item, pathname, projectPage);
                const Icon = item.icon;
                const badge = item.count?.value;
                return (
                  <Tooltip key={item.to} content={item.off ? `${item.label} · ${item.off}` : railTip(item.label)} side="right">
                    <Link
                      to={navTarget(item)}
                      aria-current={active ? 'page' : undefined}
                      className={`nav-link ${active ? 'is-active' : ''} ${item.off ? 'is-unavailable' : ''}`.trim()}
                      {...(item.to === '/chats' && !active ? { onPointerEnter: warmChats, onFocus: warmChats } : {})}
                    >
                      {active && <SlidingIndicator layoutId="nav-pill" className="nav-pill" />}
                      <span className="nav-icon">
                        <Icon {...ICON} />
                      </span>
                      <span className="nav-label">{item.label}</span>
                      {item.off ? (
                        <span className="nav-off">
                          <CircleSlash {...ICON_SM} />
                          {t('me:unavailable')}
                          <span className="sr-only">: {item.off}</span>
                        </span>
                      ) : null}
                      {badge ? (
                        <span className={`nav-count ${item.count?.live ? 'is-live' : ''}`.trim()}>
                          {badge}
                          <span className="sr-only"> {item.count?.what}</span>
                        </span>
                      ) : null}
                      <NavDot label={item.dot} />
                    </Link>
                  </Tooltip>
                );
              })}
            </div>
          ))}
        </nav>

        <LiveSection live={live} rail={collapsed} />
      </aside>

      <div className="content">
        <TopBar pathname={pathname} search={search} projectsLabel={projects.label} currentLabel={current?.label} live={live} startEntries={startEntries} onNewChat={newChat} />

        <ReloadBanner />
        <ServerSkewBanner />
        <VersionNotice />

        <main id="main" ref={mainRef} tabIndex={-1} className="main">
          {/* Keyed by pathname only (Settings by its root): tab and scope switches must not replay the transition */}
          <PageTransition key={transitionKey(pathname)} className="page">
            <Suspense fallback={<Skeleton rows={5} height={18} />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/assistant" element={<ClaudioAssistant />} />
              <Route path="/chats" element={<Chats />} />
              <Route path="/chats/new" element={<NewChat />} />
              <Route path="/chats/:id" element={<ChatView />} />
              <Route path="/chats/:id/changes" element={<ChatChangesReview />} />
              <Route path="/projects" element={<Projects />} />
              <Route path="/terminals" element={<Terminals />} />
              <Route path="/terminals/:id" element={<TerminalScreen />} />
              <Route path="/projects/new" element={<NewProject />} />
              <Route path="/projects/join" element={<JoinSharedProject />} />
              <Route path="/projects/:id/assistant" element={<AssistantPage />} />
              <Route path="/projects/:id/harnesses/review" element={<HarnessReviewPage />} />
              <Route path="/tasks" element={<TasksBoard />} />
              <Route path="/tasks/milestones" element={<Milestones />} />
              <Route path="/tasks/for-you" element={<ForYou />} />
              <Route path="/tasks/:key" element={<WorkItemPage />} />
              <Route path="/tasks/:key/changes" element={<WorkItemChangesReview />} />
              <Route path="/orchestration" element={<Orchestration />} />
              <Route path="/orchestration/:id" element={<OrchestrationDetail />} />
              <Route path="/orchestration/:id/changes" element={<IntegrationChangesReview />} />
              <Route path="/orchestration/:id/tasks/:taskId/changes" element={<TaskChangesReview />} />
              <Route path="/accounts" element={<Accounts />} />
              <Route path="/schedules" element={<Schedules />} />
              <Route path="/schedules/new" element={<ScheduleEditor />} />
              <Route path="/schedules/:id/edit" element={<ScheduleEditor />} />
              <Route path="/harnesses" element={<HarnessLibraryPage />} />
              <Route path="/harnesses/:namespace/:name" element={<HarnessDetailPage />} />
              <Route path="/usage" element={<Usage />} />
              {/* Tú is this device's page: an address of it inside another device's scope leaves for this one */}
              <Route path="/me" element={deviceId ? <ToThisDevice path="/me" /> : <Me />} />
              {/* The copies this device keeps of my other devices' chats: read here, never through another device's scope */}
              <Route path="/device-copies/:device/chats/:id" element={deviceId ? <ToThisDeviceHere /> : <DeviceCopyChat />} />
              <Route path="/device-copies/:device/orchestrations/:id" element={deviceId ? <ToThisDeviceHere /> : <DeviceCopyOrchestration />} />
              {/* Connectors is a section of Settings → Connections now; its old address still lands there */}
              <Route path="/connectors" element={<Navigate to={settingsHref('connections', { section: 'connectors' })} replace />} />
              <Route path="/settings/:group?/:detail?" element={<Settings />} />
              <Route
                path="*"
                element={
                  <Empty
                    illustration="not-found"
                    size="md"
                    title={t('shell.pageNotFound')}
                    action={
                      <Link to="/" className="btn btn-primary">
                        {t('shell:notFound.home')}
                      </Link>
                    }
                  >
                    {t('shell:notFound.body')}
                  </Empty>
                }
              />
            </Routes>
            </Suspense>
          </PageTransition>
        </main>

        <TerminalSlot />

        <StatusBar now={now} connection={connection} agents={live.working || live.running} />
      </div>

      {tabBar && (
        <>
          <Fab pathname={pathname} search={search} scroller={mainRef} onNewChat={newChat} onNewOrchestration={newOrchestration} onNewTask={newTask} />
          <TabBar
            pathname={pathname}
            projectPage={projectPage}
            tabs={[home, chats, orchestrations]}
            more={[assistant, tasks, projects, harnesses, accounts, ...meEntry, ...(terminalAccess ? [terminals] : []), schedules, usage, settings]}
            start={startEntries}
            account={<AccountCard now={now} connection={connection} />}
            connection={
              <>
                {/* Inside a remote's scope, whose it is and the way back; nothing on the hub */}
                <MoreDevice />
                {connectionLink}
              </>
            }
          />
        </>
      )}

      {workflowOpen && (
        <Suspense fallback={null}>
          <RunWorkflowDialog cwd={project?.exists ? project.path : undefined} onClose={() => setWorkflowOpen(false)} />
        </Suspense>
      )}
      <CommandPalette />
      <SignatureHost status={meshStatus.data} />
      <UpdateAllHost />
      <NotificationHost />
      <DetailHost />
    </div>
    </>
  );
}
