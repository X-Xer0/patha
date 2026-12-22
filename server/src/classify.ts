import type { MessageBucket } from './types.js';

/**
 * Mutually exclusive message bucket from metadata only (no content).
 * Priority: command > reply > other system types > attachment > text.
 */
export function messageBucket(type: number, hasReply: boolean, hasAttachment: boolean): MessageBucket {
  if (type === 20 || type === 23) return 'command'; // CHAT_INPUT_COMMAND, CONTEXT_MENU_COMMAND
  if (type === 19) return 'reply'; // REPLY
  if (type !== 0) return 'system'; // pinned notices, boosts, joins, etc.
  if (hasReply) return 'reply';
  if (hasAttachment) return 'attachment';
  return 'text';
}

export interface EmojiLike {
  id: string | null;
  name: string | null;
}

export function emojiKey(e: EmojiLike): { key: string; name: string; id: string | null } {
  const id = e.id || null;
  const name = e.name ?? '';
  return { key: id ? `${id}:${name}` : name, name, id };
}

/** Range key validation for API queries. */
export function isRangeKey(v: string): v is '7d' | '30d' | '90d' | 'all' {
  return v === '7d' || v === '30d' || v === '90d' || v === 'all';
}
