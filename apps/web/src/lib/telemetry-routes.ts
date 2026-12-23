/*
 * What a screen is called in a report: its route's pattern, never its address, which holds ids. The
 * patterns are App.tsx's own, because the server only accepts a route it finds in the source
 * (test/telemetry.test.ts keeps the two lists in step).
 */
import type { TelemetryArea } from '@claudio/telemetry';
import type { UsageCounter } from '@claudio/shared';
import { matchRoutes } from 'react-router-dom';

export interface ScreenRoute {
  path: string;
  area: TelemetryArea;
  screen: UsageCounter;
}

const route = (path: string, area: TelemetryArea, screen: UsageCounter): ScreenRoute => ({ path, area, screen });

export const SCREEN_ROUTES: ScreenRoute[] = [
  route('/', 'server', 'screen.home'),
  route('/assistant', 'assistant', 'screen.assistant'),
  route('/chats', 'chats', 'screen.chats'),
  route('/chats/new', 'chats', 'screen.new-chat'),
  route('/chats/:id', 'chats', 'screen.chat'),
  route('/chats/:id/changes', 'chats', 'screen.changes'),
  route('/projects', 'projects', 'screen.projects'),
  route('/projects/new', 'projects', 'screen.new-project'),
  route('/projects/join', 'mesh', 'screen.projects'),
  route('/projects/:id/assistant', 'assistant', 'screen.assistant'),
  route('/projects/:id/harnesses/review', 'harnesses', 'screen.harnesses'),
  route('/terminals', 'terminal', 'screen.terminals'),
  route('/terminals/:id', 'terminal', 'screen.terminals'),
  route('/tasks', 'work-items', 'screen.tasks'),
  route('/tasks/milestones', 'work-items', 'screen.milestones'),
  route('/tasks/for-you', 'work-items', 'screen.for-you'),
  route('/tasks/:key', 'work-items', 'screen.work-item'),
  route('/tasks/:key/changes', 'work-items', 'screen.changes'),
  route('/orchestration', 'orchestrations', 'screen.orchestrations'),
  route('/orchestration/:id', 'orchestrations', 'screen.orchestration'),
  route('/orchestration/:id/changes', 'orchestrations', 'screen.changes'),
  route('/orchestration/:id/tasks/:taskId/changes', 'orchestrations', 'screen.changes'),
  route('/accounts', 'accounts', 'screen.accounts'),
  route('/schedules', 'schedules', 'screen.schedules'),
  route('/schedules/new', 'schedules', 'screen.schedules'),
  route('/schedules/:id/edit', 'schedules', 'screen.schedules'),
  route('/harnesses', 'harnesses', 'screen.harnesses'),
  route('/harnesses/:namespace/:name', 'harnesses', 'screen.harnesses'),
  route('/usage', 'usage', 'screen.usage'),
  route('/me', 'mesh', 'screen.me'),
  route('/device-copies/:device/chats/:id', 'mesh', 'screen.device-copy'),
  route('/device-copies/:device/orchestrations/:id', 'mesh', 'screen.device-copy'),
  route('/settings/:group?/:detail?', 'settings', 'screen.settings'),
];

/** The route a path of the app is on, or undefined for one that is no screen */
export function screenRoute(path: string): ScreenRoute | undefined {
  return matchRoutes(SCREEN_ROUTES, path)?.[0]?.route as ScreenRoute | undefined;
}

type Fields = Readonly<Record<string, unknown>>;

/** The calls that start something, by method and path under the API's base. A project from a starter counts on the call that writes it */
const STARTS: readonly [path: RegExp, counter: UsageCounter, when?: (body: Fields) => boolean][] = [
  [/^\/chats$/, 'feature.chat-start'],
  [/^\/assistant\/chats$/, 'feature.chat-start'],
  [/^\/chats\/[^/]+\/resume$/, 'feature.chat-resume'],
  [/^\/chats\/[^/]+\/fork$/, 'feature.chat-fork'],
  [/^\/orchestrations$/, 'feature.orchestration-start'],
  [/^\/orchestrations\/templates\/[^/]+\/launch$/, 'feature.orchestration-start'],
  [/^\/schedules$/, 'feature.schedule-create'],
  [/^\/projects(?:\/import)?$/, 'feature.project-create'],
  [/^\/projects\/new-from-starter$/, 'feature.project-create', (body) => typeof body.planHash === 'string'],
  [/^\/terminals$/, 'feature.terminal-open'],
  [/^\/projects\/[^/]+\/work-items$/, 'feature.work-item-create'],
];

export function startedFeature(method: string, path: string, body?: unknown): UsageCounter | undefined {
  if (method !== 'POST') return undefined;
  const bare = path.split('?', 1)[0] ?? '';
  const fields: Fields = typeof body === 'object' && body !== null ? (body as Fields) : {};
  return STARTS.find(([shape, , when]) => shape.test(bare) && (when?.(fields) ?? true))?.[1];
}
