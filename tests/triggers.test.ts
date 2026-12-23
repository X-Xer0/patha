import { afterEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../server/src/db.js';
import {
  RESPONSE_MAX_LENGTH,
  TRIGGER_MAX_LENGTH,
  findTriggerMatch,
  listTriggers,
  normalizeTriggerText,
  parseTriggerSeeds,
  removeTrigger,
  saveTrigger,
  seedDefaultTriggers,
} from '../server/src/triggers.js';

let db: DB | null = null;

function setup(): DB {
  db = openDb(':memory:');
  return db;
}

afterEach(() => {
  db?.close();
  db = null;
});

const SEEDS = [
  { trigger: 'hello world?', response: 'Hi there' },
  { trigger: 'banana', response: 'Yellow' },
  { trigger: 'See you later?', response: 'Bye' },
];

describe('seedDefaultTriggers', () => {
  it('seeds defaults once and matches them case-insensitively with loose spacing and optional question mark', () => {
    const d = setup();
    expect(listTriggers(d)).toHaveLength(0);
    expect(seedDefaultTriggers(d, SEEDS, 1000)).toBe(3);
    const rows = listTriggers(d);
    expect(rows.map((r) => [r.trigger_norm, r.response])).toEqual([
      ['hello world', 'Hi there'],
      ['banana', 'Yellow'],
      ['see you later', 'Bye'],
    ]);
    expect(rows.every((r) => r.created_by === 'default' && r.created_at === 1000)).toBe(true);

    expect(findTriggerMatch(d, 'hello world?')?.response).toBe('Hi there');
    expect(findTriggerMatch(d, 'HELLO WORLD')?.response).toBe('Hi there');
    expect(findTriggerMatch(d, '  Hello   world ?  ')?.response).toBe('Hi there');
    expect(findTriggerMatch(d, 'Banana')?.response).toBe('Yellow');
    expect(findTriggerMatch(d, 'bAnAnA')?.response).toBe('Yellow');
    expect(findTriggerMatch(d, 'See you later?')?.response).toBe('Bye');
    expect(findTriggerMatch(d, 'see you later')?.response).toBe('Bye');

    // Re-seeding is a no-op, and deleted defaults stay deleted.
    expect(seedDefaultTriggers(d, SEEDS, 2000)).toBe(0);
    expect(removeTrigger(d, 'banana')).toBe(true);
    expect(seedDefaultTriggers(d, SEEDS, 3000)).toBe(0);
    expect(listTriggers(d)).toHaveLength(2);
  });

  it('requires an exact, typo-free phrase (not a substring)', () => {
    const d = setup();
    seedDefaultTriggers(d, SEEDS);
    expect(findTriggerMatch(d, 'hello word?')).toBeNull();
    expect(findTriggerMatch(d, 'hello world is here')).toBeNull();
    expect(findTriggerMatch(d, 'hey banana')).toBeNull();
    expect(findTriggerMatch(d, 'see you later now?')).toBeNull();
    expect(findTriggerMatch(d, '')).toBeNull();
    expect(findTriggerMatch(d, '   ')).toBeNull();
  });

  it('skips invalid seeds and does not mark the database seeded when empty', () => {
    const d = setup();
    expect(seedDefaultTriggers(d, [], 1000)).toBe(0);
    const inserted = seedDefaultTriggers(
      d,
      [
        { trigger: '   ', response: 'x' },
        { trigger: 'ok', response: '   ' },
        { trigger: 'a'.repeat(TRIGGER_MAX_LENGTH + 1), response: 'x' },
        { trigger: 'ok', response: 'x'.repeat(RESPONSE_MAX_LENGTH + 1) },
        { trigger: 'valid', response: 'fine' },
      ],
      1000,
    );
    expect(inserted).toBe(1);
    expect(listTriggers(d).map((r) => r.trigger_text)).toEqual(['valid']);
    // Empty seed list did not write the meta flag, but the non-empty one did.
    expect(seedDefaultTriggers(d, [{ trigger: 'late', response: 'no' }], 2000)).toBe(0);
  });
});

describe('parseTriggerSeeds', () => {
  it('parses valid JSON arrays and ignores malformed entries', () => {
    expect(parseTriggerSeeds(undefined)).toEqual([]);
    expect(parseTriggerSeeds('')).toEqual([]);
    expect(parseTriggerSeeds('not json')).toEqual([]);
    expect(parseTriggerSeeds('{"trigger":"x"}')).toEqual([]);
    expect(
      parseTriggerSeeds('[{"trigger":"a","response":"b"},null,{"trigger":1,"response":"x"},{"trigger":"c","response":"d"}]'),
    ).toEqual([
      { trigger: 'a', response: 'b' },
      { trigger: 'c', response: 'd' },
    ]);
  });
});

describe('normalizeTriggerText', () => {
  it('normalizes case, whitespace, unicode and trailing question marks', () => {
    expect(normalizeTriggerText('  Hello\t  WORLD ? ')).toBe('hello world');
    expect(normalizeTriggerText('What???')).toBe('what');
    expect(normalizeTriggerText('ＴＥＳＴ')).toBe('test');
    expect(normalizeTriggerText('a\u200bb')).toBe('ab');
  });
});

describe('custom triggers', () => {
  it('creates, updates, matches and removes triggers', () => {
    const d = setup();
    const created = saveTrigger(d, '  Good   Morning!! ', '  Sup  ', 'user-1', 1000);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.updated).toBe(false);
    expect(created.trigger.trigger_norm).toBe('good morning!!');
    expect(created.trigger.trigger_text).toBe('Good Morning!!');
    expect(created.trigger.response).toBe('Sup');
    expect(created.trigger.created_by).toBe('user-1');

    expect(findTriggerMatch(d, 'good morning!!')?.response).toBe('Sup');
    expect(findTriggerMatch(d, 'Good   Morning!!')?.response).toBe('Sup');

    const updated = saveTrigger(d, 'good morning!!', 'Hello!', 'user-2', 2000);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.updated).toBe(true);
    expect(updated.trigger.response).toBe('Hello!');
    expect(updated.trigger.created_at).toBe(1000);
    expect(updated.trigger.updated_at).toBe(2000);
    expect(listTriggers(d)).toHaveLength(1);

    expect(removeTrigger(d, '  GOOD   MORNING!! ')).toBe(true);
    expect(findTriggerMatch(d, 'good morning!!')).toBeNull();
    expect(removeTrigger(d, 'good morning!!')).toBe(false);
    expect(listTriggers(d)).toHaveLength(0);
  });

  it('validates trigger and response input', () => {
    const d = setup();
    expect(saveTrigger(d, '   ', 'hi')).toEqual({ ok: false, error: 'empty_trigger' });
    expect(saveTrigger(d, '?', 'hi')).toEqual({ ok: false, error: 'empty_trigger' });
    expect(saveTrigger(d, 'a'.repeat(TRIGGER_MAX_LENGTH + 1), 'hi')).toEqual({
      ok: false,
      error: 'trigger_too_long',
    });
    expect(saveTrigger(d, 'hi', '   ')).toEqual({ ok: false, error: 'empty_response' });
    expect(saveTrigger(d, 'hi', 'x'.repeat(RESPONSE_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: 'response_too_long',
    });
    expect(saveTrigger(d, '  hi  ', 'hello')).toMatchObject({ ok: true });
  });
});
