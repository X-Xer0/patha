import { describe, expect, it } from 'vitest';
import { emojiKey, isRangeKey, messageBucket } from '../server/src/classify.js';

describe('messageBucket', () => {
  it('prioritises slash and context-menu commands', () => {
    expect(messageBucket(20, false, false)).toBe('command');
    expect(messageBucket(23, false, false)).toBe('command');
    expect(messageBucket(20, true, true)).toBe('command');
  });

  it('treats native replies and referenced messages as replies', () => {
    expect(messageBucket(19, false, false)).toBe('reply');
    expect(messageBucket(0, true, false)).toBe('reply');
    expect(messageBucket(0, true, true)).toBe('reply');
  });

  it('buckets other non-default types as system', () => {
    expect(messageBucket(7, false, false)).toBe('system');
    expect(messageBucket(6, true, true)).toBe('system');
    expect(messageBucket(1, false, false)).toBe('system');
  });

  it('separates attachments from plain text', () => {
    expect(messageBucket(0, false, true)).toBe('attachment');
    expect(messageBucket(0, false, false)).toBe('text');
  });
});

describe('emojiKey', () => {
  it('keeps Unicode emoji as their glyph', () => {
    expect(emojiKey({ id: null, name: '🔥' })).toEqual({ key: '🔥', name: '🔥', id: null });
  });

  it('uses id and name for custom emoji', () => {
    expect(emojiKey({ id: '123456789', name: 'catjam' })).toEqual({
      key: '123456789:catjam',
      name: 'catjam',
      id: '123456789',
    });
  });
});

describe('isRangeKey', () => {
  it('accepts only the four supported ranges', () => {
    for (const key of ['7d', '30d', '90d', 'all']) expect(isRangeKey(key)).toBe(true);
    for (const key of ['1d', '30', '', 'ALL', '7D']) expect(isRangeKey(key)).toBe(false);
  });
});
