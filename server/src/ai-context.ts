/**
 * Short-lived, in-memory conversation memory for the optional AI mention responder.
 * Only messages that mentioned the bot (and the bot's own successful replies) are
 * stored, keyed per user + channel. Nothing here is persisted to SQLite.
 */

export type AiContextRole = 'user' | 'assistant';

export interface AiContextMessage {
  role: AiContextRole;
  text: string;
  at: number;
}

export interface AiContextOptions {
  /** Maximum total messages kept per conversation (user + assistant combined); 0 disables memory. */
  maxMessages: number;
  /** Messages older than this are dropped. */
  ttlMs: number;
  /** Per-message character cap before storing. */
  maxCharsPerMessage?: number;
}

export const DEFAULT_CONTEXT_MAX_CHARS_PER_MESSAGE = 2000;

export const AI_CONTEXT_CLEARED_TEXT = 'Context cleared. Fresh start.';

/** Phrases that clear the caller's AI context for the current channel. */
const FORGET_PHRASES = new Set([
  'forget',
  'forget it',
  'forget everything',
  'forget this',
  'reset',
  'reset context',
  'reset conversation',
  'clear context',
  'clear conversation',
  'new conversation',
  'new chat',
  'start over',
]);

/** True when a mention's normalized text is an explicit "forget context" command. */
export function isForgetCommand(text: string): boolean {
  const normalized = String(text ?? '')
    .toLowerCase()
    .replace(/[\s.!?,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return FORGET_PHRASES.has(normalized);
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 1)}…`;
}

export class AiContextStore {
  private readonly conversations = new Map<string, AiContextMessage[]>();
  private readonly maxMessages: number;
  private readonly ttlMs: number;
  private readonly maxCharsPerMessage: number;

  constructor(options: AiContextOptions) {
    this.maxMessages = Math.max(0, Math.floor(options.maxMessages));
    this.ttlMs = Math.max(0, options.ttlMs);
    this.maxCharsPerMessage = Math.max(1, Math.floor(options.maxCharsPerMessage ?? DEFAULT_CONTEXT_MAX_CHARS_PER_MESSAGE));
  }

  /** Live (non-expired) messages for this user + channel, oldest first. */
  get(channelId: string, userId: string, now: number): AiContextMessage[] {
    if (this.maxMessages <= 0) return [];
    const key = this.key(channelId, userId);
    const list = this.conversations.get(key);
    if (!list || list.length === 0) return [];
    const cutoff = now - this.ttlMs;
    const alive = list.filter((m) => m.at >= cutoff);
    if (alive.length === 0) {
      this.conversations.delete(key);
      return [];
    }
    if (alive.length !== list.length) this.conversations.set(key, alive);
    return alive.slice(-this.maxMessages).map((m) => ({ ...m }));
  }

  /** Record a completed exchange (the user's mention and the bot's successful reply). */
  appendExchange(
    channelId: string,
    userId: string,
    userText: string,
    assistantText: string,
    now: number,
  ): void {
    if (this.maxMessages <= 0) return;
    const user = String(userText ?? '').trim();
    const assistant = String(assistantText ?? '').trim();
    if (!user && !assistant) return;

    const key = this.key(channelId, userId);
    const next: AiContextMessage[] = [];
    if (user) {
      next.push({ role: 'user', text: truncate(user, this.maxCharsPerMessage), at: now });
    }
    if (assistant) {
      next.push({ role: 'assistant', text: truncate(assistant, this.maxCharsPerMessage), at: now });
    }
    const merged = [...this.get(channelId, userId, now), ...next].slice(-this.maxMessages);
    if (merged.length > 0) this.conversations.set(key, merged);
    this.pruneIfNeeded(now);
  }

  /** Forget a single user's conversation in one channel. Returns true if anything was removed. */
  clear(channelId: string, userId: string): boolean {
    return this.conversations.delete(this.key(channelId, userId));
  }

  /** Drop expired conversations and cap map growth. */
  prune(now: number): void {
    const cutoff = now - this.ttlMs;
    for (const [key, list] of this.conversations) {
      const alive = list.filter((m) => m.at >= cutoff);
      if (alive.length === 0) this.conversations.delete(key);
      else if (alive.length !== list.length) this.conversations.set(key, alive);
    }
  }

  private pruneIfNeeded(now: number): void {
    if (this.conversations.size >= 1000) this.prune(now);
  }

  private key(channelId: string, userId: string): string {
    return `${channelId}:${userId}`;
  }
}
