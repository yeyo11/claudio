import type { ChatManager } from '../chats.ts';
import type { WakeHost } from './wake.ts';

/**
 * The wake service's view of the chat manager: what the policy reads, and the person's own path for
 * the message itself (`sendMessage`, as a message from another agent, under the message's id).
 */
export function chatWakeHost(chats: Pick<ChatManager, 'wakeView' | 'sendMessage' | 'drivenByPerson'>): WakeHost {
  return {
    view: (chatId) => chats.wakeView(chatId),
    drivenByPerson: (chatId) => chats.drivenByPerson(chatId),
    deliver: (chatId, text, messageId, words) => {
      chats.sendMessage(chatId, text, [], messageId, undefined, { source: 'agent', words });
    },
  };
}
