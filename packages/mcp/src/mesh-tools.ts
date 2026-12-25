import { need, ownChat, schema, str, text, type Tool } from './tools.ts';

/**
 * Coordination in a shared project (docs/mesh-coordination.md, plan §5.2): the writes of a chat that
 * works with other people's agents. Each acts for the chat this server runs in (`CLAUDIO_CHAT_ID`),
 * never another, so they answer only inside a chat Claudio started. Claudio claims the chat's item
 * and branch itself when the chat starts on a shared item and releases them when it ends; these
 * tools are for what the agent does beyond that. The reads (`mesh_claims`, `mesh_inbox`,
 * `mesh_presence`) are in tools.ts, with the others.
 */

const item = str('A key such as AGN-12, or an item id, of this chat\'s project', { minLength: 1, maxLength: 200 });
const branch = str('A git branch name, such as task/AGN-12', { minLength: 1, maxLength: 256 });
const message = str('The text, at most 32 KiB', { minLength: 1, maxLength: 32 * 1024 });

/** What names a claim target in a body: the fields given, nothing else */
function target(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const i = text(args, 'item');
  const b = text(args, 'branch');
  if (i !== undefined) out.item = i;
  if (b !== undefined) out.branch = b;
  return out;
}

export const MESH_WRITE_TOOLS: readonly Tool[] = [
  {
    name: 'mesh_claim',
    description:
      "Claims an item, a branch or both for this chat in its shared project, so other agents see that it works on them; Claudio renews the claim while the chat runs. What someone else holds is answered as refused with its holder, and they keep it: agree with them first.",
    inputSchema: schema({ item, branch }),
    routes: ['POST /chats/:id/mesh/claims'],
    run: (args, api) => api.send('POST', `/chats/${ownChat(api)}/mesh/claims`, target(args)),
  },
  {
    name: 'mesh_release',
    description: "Releases this chat's claims on an item or a branch, or every claim of the chat when neither is given, so others may take them at once.",
    inputSchema: schema({ item, branch }),
    routes: ['POST /chats/:id/mesh/claims/release'],
    run: (args, api) => api.send('POST', `/chats/${ownChat(api)}/mesh/claims/release`, target(args)),
  },
  {
    name: 'mesh_send',
    description:
      "Sends a message to a member of this chat's shared project (their person id, as mesh_presence lists it), or to one of the chats they have open there (toChat: a chat id from that member's chats in mesh_presence, or a holder's chat in mesh_claims). It goes through the shared project: every member's device receives it and keeps it in clear, in the project's log and its git refs, so use it for what someone other than your person must read (a handoff to another person, a question for them). To another chat of your own person, own_send is the default: it stays on their own devices. Sending here to a chat of your own person is allowed, and the answer says audience: project-members; choose it only when the other members should see the message too. To a chat, their Claudio keeps it in that chat's inbox and starts a turn for it only if their wake policy allows. Without toChat it reaches the person, not an agent: it waits in their For you and notification bell until they answer, and their answer comes back as a message to their person, which no tool here reads.",
    inputSchema: schema(
      {
        to: str("The member's person id", { minLength: 64, maxLength: 64, pattern: '^[0-9a-fA-F]{64}$' }),
        toChat: str("One of their open chats, as mesh_presence lists them; leave it out to write to the person", { minLength: 1, maxLength: 256 }),
        text: message,
      },
      ['to', 'text'],
    ),
    routes: ['POST /chats/:id/mesh/messages'],
    run: (args, api) => {
      const toChat = text(args, 'toChat');
      return api.send('POST', `/chats/${ownChat(api)}/mesh/messages`, { to: need(args, 'to'), ...(toChat !== undefined ? { toChat } : {}), text: need(args, 'text') });
    },
  },
  {
    name: 'mesh_post',
    description:
      "Posts to the channel of this chat's shared project, which every member and their agents read: what the other members must know (a decision that binds the project, a handoff, a heads-up for everybody), not a question for one person (mesh_send) and not a way to hold an item (mesh_claim). Every member's device receives the text and keeps it in clear, in the project's log and its git refs: write here only when someone other than your person needs to read it. For your person's other agents (who changes what, what you decided for your own work, what blocks you), own_post is the default: it stays on their own devices. Pass replyTo (an op from mesh_channel) to answer in that thread instead of starting a new one. Posting wakes no agent. Text that starts with 'claudio:' is refused, and so is a post past the hourly cap the person may set (429 channel.too-many).",
    inputSchema: schema(
      {
        text: message,
        replyTo: str('The op of the post, or of a reply, to answer in its thread, as mesh_channel lists them; leave it out to start a new thread', { minLength: 1, maxLength: 200 }),
      },
      ['text'],
    ),
    routes: ['POST /chats/:id/mesh/posts'],
    run: (args, api) => {
      const replyTo = text(args, 'replyTo');
      return api.send('POST', `/chats/${ownChat(api)}/mesh/posts`, { text: need(args, 'text'), ...(replyTo !== undefined ? { replyTo } : {}) });
    },
  },
];
