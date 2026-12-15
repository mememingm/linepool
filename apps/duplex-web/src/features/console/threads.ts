import type { LeaseMessage as OwnlineMessage } from '@westripa/storefront-sdk';

export type Conversation = { counterparty: string; messages: OwnlineMessage[]; latest: OwnlineMessage; unread: number };

/** Received messages grouped by sender, newest conversation first; messages inside a conversation oldest first. */
export function groupConversations(messages: OwnlineMessage[]): Conversation[] {
  const map = new Map<string, OwnlineMessage[]>();
  for (const message of messages) {
    const list = map.get(message.sender) ?? [];
    list.push(message);
    map.set(message.sender, list);
  }
  return [...map.entries()]
    .map(([counterparty, list]) => {
      const ordered = list.slice().sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
      return { counterparty, messages: ordered, latest: ordered[ordered.length - 1]!, unread: ordered.filter(item => !item.readAt).length };
    })
    .sort((a, b) => b.latest.receivedAt.localeCompare(a.latest.receivedAt));
}

export function latestCode(messages: OwnlineMessage[]): OwnlineMessage | null {
  let best: OwnlineMessage | null = null;
  for (const message of messages) if (message.code && (!best || message.receivedAt > best.receivedAt)) best = message;
  return best;
}
