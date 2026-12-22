import assert from 'node:assert/strict';
import test from 'node:test';

// How a chat shows the agent's work, kept per browser (docs/plans/chat-3d-steps.md §5.1)

/** A browser's storage for this process; `blocked` throws as a browser with storage turned off does. */
class MemoryStorage {
  readonly items = new Map<string, string>();
  blocked = false;
  getItem(key: string): string | null {
    if (this.blocked) throw new Error('blocked');
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.blocked) throw new Error('blocked');
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    if (this.blocked) throw new Error('blocked');
    this.items.delete(key);
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });

let loads = 0;
/** The module as a page loading it now finds it: each import reads the storage again. */
const load = async () => (await import(`../src/lib/chat-view.ts?load=${++loads}`)) as typeof import('../src/lib/chat-view');

test('a new browser shows steps, and nothing is stored for the default', async () => {
  storage.items.clear();
  const view = await load();
  assert.equal(view.chatView(), 'steps');
  assert.equal(view.DEFAULT_CHAT_VIEW, 'steps');
  assert.equal(storage.items.size, 0);
});

test('choosing List is stored and survives a reload; Steps again forgets the key', async () => {
  storage.items.clear();
  const view = await load();
  view.setChatView('list');
  assert.equal(storage.items.get(view.CHAT_VIEW_STORAGE_KEY), 'list');
  assert.equal(view.CHAT_VIEW_STORAGE_KEY, 'claudio-chat-view');
  const reloaded = await load();
  assert.equal(reloaded.chatView(), 'list');
  reloaded.setChatView('steps');
  assert.equal(storage.items.has(reloaded.CHAT_VIEW_STORAGE_KEY), false);
});

test('the reset goes back to Steps', async () => {
  storage.items.clear();
  const view = await load();
  view.setChatView('list');
  view.resetChatView();
  assert.equal(view.chatView(), 'steps');
  assert.equal(storage.items.size, 0);
});

test('whatever else is stored reads as the default', async () => {
  storage.items.clear();
  storage.items.set('claudio-chat-view', 'cards');
  assert.equal((await load()).chatView(), 'steps');
});

test('every transcript listening hears the switch at once', async () => {
  storage.items.clear();
  const view = await load();
  const heard: string[] = [];
  const stop = view.subscribeChatView(() => heard.push(view.chatView()));
  view.setChatView('list');
  view.setChatView('steps');
  stop();
  view.setChatView('list');
  assert.deepEqual(heard, ['list', 'steps']);
});

test('with storage blocked the choice holds for the visit', async () => {
  storage.items.clear();
  storage.blocked = true;
  try {
    const view = await load();
    assert.equal(view.chatView(), 'steps');
    view.setChatView('list');
    assert.equal(view.chatView(), 'list');
  } finally {
    storage.blocked = false;
  }
});
