import './lib/boot'; // first of all: the boot guard in index.html waits for this module to run
import './lib/legacy-storage-init'; // before the modules below, which read their stored keys as they load
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { App } from './App';
import { keys } from './api';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { RouteError } from './components/RouteError';
import { SpendCapProvider } from './components/SpendCapDialog';
import { TelemetryHost } from './components/TelemetryHost';
import { telemetry, watchEarlyErrors } from './lib/telemetry';
import { ToastProvider } from '@claudio/ui/components/Toast';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './i18n'; // picks the language and sets <html lang> before the first render
import { probeAuth } from './lib/auth';
import { AppChatUi } from './lib/chat-ui';
import { serverKeyHash } from './lib/server-keys';
import { ServerScopeGate, ServerScopeProvider } from './lib/server-scope';
import { activeServerId, routerBasename } from '@claudio/ui/lib/server-scope';
import { registerServiceWorker } from './lib/pwa';
import { watchChunkErrors } from './lib/reload';
import { appChunkPolicy } from './components/ReloadOffer';
import { setChunkPolicy } from '@claudio/ui/lib/chunks';
import './lib/theme'; // applies the stored theme before the first paint
import '@claudio/ui/lib/motion'; // stamps the motion level before anything has a chance to animate
import { afterFirstPaint, notifyPageReady } from './lib/desktop'; // marks the desktop app's window before the first paint, so the title bar never jumps
import './styles.css';
import '@claudio/ui/controls.css';
import './observe.css';
import './usage-history.css';
import { meKeys } from './lib/api/me';
import { deviceGone } from './lib/devices-model';
import { SERVER_META_KEY } from './lib/server-meta';

// Held in memory until the server says whether it may be sent
watchEarlyErrors();
// Before anything lazy is asked for: the first chunk a stale page misses may be the first it loads
watchChunkErrors();
setChunkPolicy(appChunkPolicy);
// Before the first render, so a guarded wrapper opens on its sign-in screen and not on the shell
void probeAuth();

// Inside another device's pages, a device that goes off refuses every read: the gate asks the device
// list and the device again, and puts its one screen in place of an error per panel
const askAgainIfGone = (error: unknown, key?: readonly unknown[]): void => {
  if (!deviceGone(error)) return;
  void queryClient.invalidateQueries({ queryKey: meKeys.myDevices });
  if (key?.[0] !== SERVER_META_KEY[0]) void queryClient.invalidateQueries({ queryKey: SERVER_META_KEY });
};

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError: (error, query) => askAgainIfGone(error, query.queryKey) }),
  // Any save may change a row's "Changed" state or a project's override; only a Settings screen that
  // shows them has an active observer, so elsewhere this marks the reads stale and costs no request
  mutationCache: new MutationCache({
    onError: (error) => askAgainIfGone(error),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.settingsState });
      void queryClient.invalidateQueries({ queryKey: keys.settingOverrides });
    },
  }),
  defaultOptions: {
    // The page is scoped to one server: its reads are cached under that server's id
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 1000, queryKeyHashFn: serverKeyHash(activeServerId()) },
  },
});

// A data router (rather than <BrowserRouter>) is what makes useBlocker available, which the
// unsaved-changes guard needs to intercept sidebar navigation. App keeps its own <Routes>.
// A remote server's pages live under `/s/<id>`: the basename keeps every route, Link and NavLink of the
// app as it is written and puts the prefix on the address (plan §4.3); the local scope has none.
const router = createBrowserRouter(
  [
    {
      path: '*',
      // A render that throws anywhere in the app lands here, in the person's language, not on the router's developer page
      errorElement: <RouteError />,
      element: (
        <TooltipProvider>
          <ToastProvider>
            <ConfirmProvider>
              <SpendCapProvider>
                <ServerScopeProvider>
                  <ServerScopeGate>
                    <AppChatUi>
                      <App />
                    </AppChatUi>
                  </ServerScopeGate>
                </ServerScopeProvider>
              </SpendCapProvider>
            </ConfirmProvider>
          </ToastProvider>
        </TooltipProvider>
      ),
    },
  ],
  { basename: routerBasename(activeServerId()) },
);

telemetry.watch(router);

/**
 * After the first commit has painted: a payload's trial in the desktop shell counts the page as
 * rendered. A hidden window gets no frames, so there the commit counts (`afterFirstPaint`).
 */
function PageReady(): null {
  useEffect(
    () =>
      afterFirstPaint(() => {
        notifyPageReady();
        telemetry.ready();
      }),
    [],
  );
  return null;
}

const root = document.getElementById('root');
if (!root) throw new Error('#root element not found');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <TelemetryHost />
    </QueryClientProvider>
    <PageReady />
  </StrictMode>,
);

// After the render call, and the worker itself waits for 'load': the app shell is cached for the
// next cold start, never at the cost of this one
registerServiceWorker();
