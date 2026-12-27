import { int, need, num, ownChat, schema, str, text, type Tool } from './tools.ts';

/**
 * The writes of the private space between the person's own devices (docs/my-devices-channel.md,
 * docs/plans/my-devices-channel.md §6.1): a post, a message to another of the person's chats or a note
 * to the person, and a topic claim. They act for the person, not for a project, so a shared project is
 * not needed and a project role does not apply; each acts for the chat this server runs in
 * (`CLAUDIO_CHAT_ID`), never another. What they write reaches only the person's own devices. The read
 * (`own_read`) is in tools.ts, with the others.
 */

const message = str('The text, at most 32 KiB', { minLength: 1, maxLength: 32 * 1024 });
const topic = str('A free key your agents agree on, such as contract:types.ts, migration:0042 or area:auth; 1 to 200 characters', { minLength: 1, maxLength: 200 });

export const OWN_WRITE_TOOLS: readonly Tool[] = [
  {
    name: 'own_post',
    description:
      "Posts to the private space between your person's own devices, for this chat's repository: only their devices and their agents read it, no other member of a shared project receives a byte. This is the default place to tell your person's other agents what you change, what you decided for your own work and what blocks you. Pass replyTo (an op from own_read) to answer in that thread. Posting wakes no agent; a post past a limit your person switched on is refused (429 my-devices.too-many). For what other members must know, mesh_post writes to the shared project's channel instead, which every member's device keeps in clear.",
    inputSchema: schema(
      {
        text: message,
        replyTo: str('The op of the post, or of a reply, to answer in its thread, as own_read lists them; leave it out to start a new thread', { minLength: 1, maxLength: 200 }),
      },
      ['text'],
    ),
    routes: ['POST /chats/:id/my-devices/posts'],
    run: (args, api) => {
      const replyTo = text(args, 'replyTo');
      return api.send('POST', `/chats/${ownChat(api)}/my-devices/posts`, { text: need(args, 'text'), ...(replyTo !== undefined ? { replyTo } : {}) });
    },
  },
  {
    name: 'own_send',
    description:
      "Sends a message to another chat of your own person (toChat: a chat id from the chats own_read lists open on their devices; device when the same chat id could be on more than one), through the private space between their own devices: no other member of a shared project receives it. Their Claudio keeps it in that chat's inbox and, unless your person switched waking off, starts a turn for it once the chat is idle. The answer says delivered: true once that chat's device put it in the inbox, which the call waits a few seconds for while the device is online; queued: true means it waits in the space for that device (off, or slower), and own_read's sent tells you when it is delivered. Without toChat it is a note to your person, not to an agent: it waits in their For you and notification bell. To message another member of a shared project, or a chat of yours that the other members should see too, use mesh_send.",
    inputSchema: schema(
      {
        toChat: str('Another of your person\'s chats, as own_read lists them; leave it out to write a note to your person', { minLength: 1, maxLength: 256 }),
        device: str("The device that chat runs on, as own_read lists it; only with toChat, and only when needed to tell two apart", { minLength: 1, maxLength: 200 }),
        text: message,
      },
      ['text'],
    ),
    routes: ['POST /chats/:id/my-devices/messages'],
    run: (args, api) => {
      const toChat = text(args, 'toChat');
      const device = text(args, 'device');
      if (device !== undefined && toChat === undefined) throw new Error('device names where a chat runs: give toChat with it, or leave both out to write a note to your person');
      return api.send('POST', `/chats/${ownChat(api)}/my-devices/messages`, { ...(toChat !== undefined ? { toChat } : {}), ...(device !== undefined ? { device } : {}), text: need(args, 'text') });
    },
  },
  {
    name: 'own_claim',
    description:
      "Claims a topic for this chat among your person's own agents, to say \"my other agents, don't touch this\": a free key you agree on (contract:types.ts, migration:0042, area:auth), not a lock on a file. Claudio renews it while the chat runs and it lapses when the renewals stop. A topic another of your person's chats holds is answered with taken: false and its holder: agree with it first, through own_send. Items and branches are claimed in the shared project with mesh_claim, where the other members see them.",
    inputSchema: schema(
      {
        topic,
        ttlMs: int('How long the claim counts without a renewal, in milliseconds; the default is 180000', 30_000, 3_600_000),
      },
      ['topic'],
    ),
    routes: ['POST /chats/:id/my-devices/claims'],
    run: (args, api) => {
      const ttlMs = num(args, 'ttlMs');
      return api.send('POST', `/chats/${ownChat(api)}/my-devices/claims`, { topic: need(args, 'topic'), ...(ttlMs !== undefined ? { ttlMs } : {}) });
    },
  },
  {
    name: 'own_release',
    description: "Releases this chat's claim on a topic among your person's own agents, so another of them may take it at once. A topic this chat does not hold is answered with released: false.",
    inputSchema: schema({ topic }, ['topic']),
    routes: ['POST /chats/:id/my-devices/claims/release'],
    run: (args, api) => api.send('POST', `/chats/${ownChat(api)}/my-devices/claims/release`, { topic: need(args, 'topic') }),
  },
];
