import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from './ipc.ts';
import { sessionTypeOf } from './session-type.ts';

// The main process hands the app version over as a renderer argument (see webPreferences.additionalArguments)
const VERSION_ARG = '--claudio-version=';
const version = process.argv.find((arg) => arg.startsWith(VERSION_ARG))?.slice(VERSION_ARG.length) ?? '';

const flags = (options?: { whenIdle?: boolean; force?: boolean }) => ({ whenIdle: options?.whenIdle === true, force: options?.force === true });
/** Sent at most once per page: the first render is what a trial waits for */
let rendered = false;
const pageReady = () => {
  if (rendered) return;
  rendered = true;
  ipcRenderer.send(IPC.pageReady);
};

/*
 * What the UI can reach of the desktop shell, and nothing more: which platform it runs on and which
 * display server (`sessionType`), the title bar colours to follow its theme, the paths the tray asks it to open, that the page rendered, the quit question, and
 * the app's own updates (`UpdateState` and `InstallAnswer` in src/updater.ts, `PayloadAction` in
 * src/payload.ts, `SwitchState` in src/switch.ts). No ipcRenderer, no Node. Everything the page
 * passes is reduced again in the main process. Mirrored by `DesktopBridge` in
 * apps/web/src/lib/desktop.ts. Part of `shellInputs`: a change here needs a new shell.
 */
contextBridge.exposeInMainWorld('claudioDesktop', {
  platform: process.platform,
  sessionType: sessionTypeOf(process.env, process.argv),
  version,
  setTitleBarTheme: (theme: { color: string; symbolColor: string }) => {
    ipcRenderer.send(IPC.titleBarTheme, { color: String(theme?.color), symbolColor: String(theme?.symbolColor) });
  },
  onNavigate: (listener: (path: string) => void) => {
    const handler = (_event: unknown, path: unknown) => {
      if (typeof path === 'string') listener(path);
    };
    ipcRenderer.on(IPC.navigate, handler);
    return () => void ipcRenderer.off(IPC.navigate, handler);
  },
  pageReady,
  /**
   * The quit question: the listener gets what is live and resolves to `{ answer, notice }`. One at a
   * time; registering tells the shell this page can ask, and the returned function that it no longer can.
   */
  onQuitAsk: (listener: (live: unknown) => Promise<unknown>) => {
    const handler = (_event: unknown, request: unknown) => {
      const id = request && typeof request === 'object' ? (request as { id?: unknown }).id : undefined;
      if (typeof id !== 'string') return;
      void Promise.resolve(listener((request as { live?: unknown }).live))
        .catch(() => ({ answer: 'cancel' }))
        .then((answer) => ipcRenderer.send(IPC.quitAnswer, { id, ...(answer && typeof answer === 'object' ? answer : {}) }));
    };
    ipcRenderer.on(IPC.quitAsk, handler);
    ipcRenderer.send(IPC.quitReady, true);
    return () => {
      ipcRenderer.off(IPC.quitAsk, handler);
      ipcRenderer.send(IPC.quitReady, false);
    };
  },
  updates: {
    state: (): Promise<unknown> => ipcRenderer.invoke(IPC.updateState),
    onState: (listener: (state: unknown) => void) => {
      const handler = (_event: unknown, state: unknown) => listener(state);
      ipcRenderer.on(IPC.updateChanged, handler);
      return () => void ipcRenderer.off(IPC.updateChanged, handler);
    },
    download: (): Promise<unknown> => ipcRenderer.invoke(IPC.updateDownload),
    install: (options?: { whenIdle?: boolean; force?: boolean }): Promise<unknown> => ipcRenderer.invoke(IPC.updateInstall, flags(options)),
    payload: (action: unknown): Promise<unknown> => ipcRenderer.invoke(IPC.payload, action),
    switchState: (): Promise<unknown> => ipcRenderer.invoke(IPC.switchState),
    switchToAppImage: (options?: { force?: boolean }): Promise<unknown> => ipcRenderer.invoke(IPC.switchAppImage, { force: options?.force === true }),
    // Also here, beside the update calls that wait on it
    pageReady,
  },
});
