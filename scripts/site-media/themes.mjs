// The site's feature themes: one clip each, in every locale. Pure data, so the test can hold it
// against docs/features.md without booting anything.
//
// `features` names the bullets of docs/features.md (their bold title, as written there) that the
// theme's clip and section stand for; `docs` the documents a theme rests on when the feature arrived
// after features.md was last rewritten (people, devices, harnesses, the terminal, the Claudio
// assistant). Every bullet of features.md belongs to a theme, or is named in NOT_FILMED with why.

export const LOCALES = /** @type {const} */ (['en', 'es']);

export const DESKTOP = { width: 1280, height: 800 };
export const PHONE = { width: 390, height: 844 };

/**
 * @typedef {{ id: string, world: 'main' | 'devices', viewport: { width: number, height: number }, features: string[], docs: string[] }} Theme
 * @type {Theme[]}
 */
export const THEMES = [
  {
    id: 'chats',
    world: 'main',
    viewport: DESKTOP,
    features: ['Every conversation, from anywhere', 'Answer what Claude asks, as it asks', 'See what an agent really did, and step in', 'Tool calls that read as what happened, and what is running at a glance'],
    docs: [],
  },
  {
    id: 'orchestrations',
    world: 'main',
    viewport: DESKTOP,
    features: ['Orchestration', 'Verify once, after integrating', 'Orchestration you can revise', 'A review that fails closed'],
    docs: ['docs/orchestrations.md'],
  },
  { id: 'changes', world: 'main', viewport: DESKTOP, features: ['Review the changes without leaving Claudio'], docs: [] },
  {
    id: 'accounts',
    world: 'main',
    viewport: DESKTOP,
    features: ['Several Claude accounts, rotated', "Switch a chat's account from the composer", 'A limit does not stop the work'],
    docs: ['docs/accounts.md'],
  },
  {
    id: 'projects-board',
    world: 'main',
    viewport: DESKTOP,
    features: ['A board of what each project needs done', 'A team of agents that works the board', 'Lessons from corrections'],
    docs: ['docs/work-items.md', 'docs/team-and-flow.md'],
  },
  { id: 'people', world: 'main', viewport: DESKTOP, features: [], docs: ['docs/people.md', 'docs/me-page.md', 'docs/mesh-channel.md'] },
  { id: 'devices', world: 'devices', viewport: DESKTOP, features: [], docs: ['docs/mesh-devices.md', 'docs/mesh-placement.md', 'docs/devices-ui.md'] },
  { id: 'harnesses', world: 'main', viewport: DESKTOP, features: ['Instruction evals'], docs: ['docs/harnesses.md'] },
  { id: 'assistant', world: 'main', viewport: DESKTOP, features: ['An assistant that reads the project and proposes what to create'], docs: ['docs/claudio-assistant.md', 'docs/assistant.md'] },
  { id: 'schedules', world: 'main', viewport: DESKTOP, features: ['Recurring work'], docs: [] },
  {
    id: 'usage-spend',
    world: 'main',
    viewport: DESKTOP,
    features: ['Cost and usage over time', 'Spending limits', 'No chat starts on a machine short of memory', "A person's chat goes first", 'What the machine is doing, and since when'],
    docs: ['docs/resource-control.md'],
  },
  { id: 'safety', world: 'main', viewport: DESKTOP, features: ['Guards on tool calls', 'Safe to expose'], docs: ['docs/guards.md', 'docs/securing.md'] },
  { id: 'terminal', world: 'main', viewport: DESKTOP, features: [], docs: ['docs/terminal.md'] },
  // The REST API called from a shell. Not named after the in-app API page, which the product removed
  { id: 'from-code', world: 'main', viewport: DESKTOP, features: [], docs: ['docs/rest-api.md', 'docs/openai-compatible-api.md'] },
  { id: 'phone', world: 'main', viewport: PHONE, features: ['On your phone', 'Reach it from your phone, through your own tailnet'], docs: ['docs/pwa.md'] },
  { id: 'settings', world: 'main', viewport: DESKTOP, features: ['The whole configuration surface', 'Tools and servers per chat', 'claude.ai connectors'], docs: [] },
];

/** Bullets of docs/features.md no clip stands for, and why: the install page tells them instead. */
export const NOT_FILMED = { 'One container, one volume': 'a deployment, shown on the install page' };

export const themeIds = () => THEMES.map((t) => t.id);

export function themeById(id) {
  const theme = THEMES.find((t) => t.id === id);
  if (!theme) throw new Error(`no theme "${id}": the themes are ${themeIds().join(', ')}`);
  return theme;
}

/** The bold titles of the bullets under "## Features" in docs/features.md. */
export function featureTitles(markdown) {
  const section = markdown.split(/^## Features$/m)[1]?.split(/^## /m)[0] ?? '';
  return [...section.matchAll(/^- \*\*(.+?)\*\*/gm)].map((m) => m[1]);
}

/**
 * Which themes the arguments ask for, in the list's order: every one without arguments. An unknown
 * id fails, so a typo never records nothing in silence.
 */
export function selectThemes(args) {
  if (args.length === 0) return [...THEMES];
  for (const id of args) themeById(id);
  return THEMES.filter((t) => args.includes(t.id));
}
