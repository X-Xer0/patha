import { describe, expect, it } from 'vitest';
import {
  AI_CONTEXT_CLEARED_TEXT,
  AiContextStore,
  isForgetCommand,
} from '../server/src/ai-context.js';

describe('AI context store', () => {
  it('keeps only the newest messages per user and channel and can clear them', () => {
    const store = new AiContextStore({ maxMessages: 4, ttlMs: 60_000 });
    store.appendExchange('c1', 'u1', 'q1', 'a1', 1000);
    store.appendExchange('c1', 'u1', 'q2', 'a2', 2000);
    store.appendExchange('c1', 'u1', 'q3', 'a3', 3000);

    // Six messages were stored in total; only the newest four survive.
    expect(store.get('c1', 'u1', 3500).map((m) => `${m.role}:${m.text}`)).toEqual([
      'user:q2',
      'assistant:a2',
      'user:q3',
      'assistant:a3',
    ]);
    // Other users and channels are isolated.
    expect(store.get('c2', 'u1', 3500)).toEqual([]);
    expect(store.get('c1', 'u2', 3500)).toEqual([]);

    expect(store.clear('c1', 'u1')).toBe(true);
    expect(store.clear('c1', 'u1')).toBe(false);
    expect(store.get('c1', 'u1', 3500)).toEqual([]);
  });

  it('drops messages older than the ttl and keeps newer ones', () => {
    const store = new AiContextStore({ maxMessages: 10, ttlMs: 60_000 });
    store.appendExchange('c1', 'u1', 'old question', 'old answer', 1_000);
    store.appendExchange('c1', 'u1', 'new question', 'new answer', 50_000);

    expect(store.get('c1', 'u1', 61_001).map((m) => m.text)).toEqual(['new question', 'new answer']);
    expect(store.get('c1', 'u1', 111_001)).toEqual([]);
  });

  it('truncates long messages and disables memory when maxMessages is zero', () => {
    const store = new AiContextStore({ maxMessages: 2, ttlMs: 60_000, maxCharsPerMessage: 5 });
    store.appendExchange('c1', 'u1', 'hello world', 'general kenobi', 1000);
    expect(store.get('c1', 'u1', 1500).map((m) => m.text)).toEqual(['hell…', 'gene…']);

    const disabled = new AiContextStore({ maxMessages: 0, ttlMs: 60_000 });
    disabled.appendExchange('c1', 'u1', 'hello', 'hi', 1000);
    expect(disabled.get('c1', 'u1', 1500)).toEqual([]);
  });

  it('recognizes explicit forget commands only', () => {
    for (const phrase of ['forget', 'Forget it!', 'reset', 'reset context', 'new chat', 'start over?', 'clear context']) {
      expect(isForgetCommand(phrase)).toBe(true);
    }
    for (const phrase of ['forget about the weather', 'reset my password?', 'clear', 'please forget']) {
      expect(isForgetCommand(phrase)).toBe(false);
    }
    expect(AI_CONTEXT_CLEARED_TEXT).toMatch(/cleared/i);
  });
});
