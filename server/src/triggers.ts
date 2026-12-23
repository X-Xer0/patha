import { all, get, getMeta, run, setMeta, tx, type DB } from './db.js';

export const TRIGGER_MAX_LENGTH = 100;
export const RESPONSE_MAX_LENGTH = 1000;
const DEFAULT_TRIGGERS_SEEDED_META = 'default_triggers_seeded_v1';

export interface TriggerSeed {
  trigger: string;
  response: string;
}

/** Parse the optional DEFAULT_TRIGGERS_JSON env value: [{"trigger":"...","response":"..."}]. */
export function parseTriggerSeeds(raw: string | undefined | null): TriggerSeed[] {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    const out: TriggerSeed[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const t = item as { trigger?: unknown; response?: unknown };
      if (typeof t.trigger !== 'string' || typeof t.response !== 'string') continue;
      out.push({ trigger: t.trigger, response: t.response });
    }
    return out;
  } catch {
    return [];
  }
}

export interface TriggerRow {
  id: number;
  trigger_norm: string;
  trigger_text: string;
  response: string;
  created_by: string | null;
  created_at: number;
  updated_at: number;
}

/**
 * Normalize a phrase for exact trigger matching:
 * Unicode NFKC, lowercase, collapse all whitespace to single spaces, trim, and ignore
 * trailing question marks (so "what?" and "what" are the same trigger).
 */
export function normalizeTriggerText(input: string): string {
  return String(input ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s?]+$/g, '')
    .trim();
}

export function listTriggers(db: DB): TriggerRow[] {
  return all<TriggerRow>(db, 'SELECT * FROM triggers ORDER BY id ASC');
}

/** Returns the trigger whose normalized phrase exactly matches the message content, if any. */
export function findTriggerMatch(db: DB, content: string): TriggerRow | null {
  const norm = normalizeTriggerText(content);
  if (!norm) return null;
  return get<TriggerRow>(db, 'SELECT * FROM triggers WHERE trigger_norm = ?', norm) ?? null;
}

export type SaveTriggerResult =
  | { ok: true; trigger: TriggerRow; updated: boolean }
  | { ok: false; error: 'empty_trigger' | 'trigger_too_long' | 'empty_response' | 'response_too_long' };

/** Create a trigger, or update the response if the same normalized phrase already exists. */
export function saveTrigger(
  db: DB,
  rawTrigger: string,
  rawResponse: string,
  createdBy: string | null = null,
  now = Date.now(),
): SaveTriggerResult {
  const triggerText = String(rawTrigger ?? '').replace(/\s+/g, ' ').trim();
  const triggerNorm = normalizeTriggerText(triggerText);
  if (!triggerNorm) return { ok: false, error: 'empty_trigger' };
  if (triggerText.length > TRIGGER_MAX_LENGTH || triggerNorm.length > TRIGGER_MAX_LENGTH) {
    return { ok: false, error: 'trigger_too_long' };
  }
  const response = String(rawResponse ?? '').trim();
  if (!response) return { ok: false, error: 'empty_response' };
  if (response.length > RESPONSE_MAX_LENGTH) return { ok: false, error: 'response_too_long' };

  const existing = get<TriggerRow>(db, 'SELECT * FROM triggers WHERE trigger_norm = ?', triggerNorm);
  if (existing) {
    run(
      db,
      'UPDATE triggers SET trigger_text = ?, response = ?, updated_at = ? WHERE id = ?',
      triggerText,
      response,
      now,
      existing.id,
    );
    const updated = get<TriggerRow>(db, 'SELECT * FROM triggers WHERE id = ?', existing.id)!;
    return { ok: true, trigger: updated, updated: true };
  }

  const res = run(
    db,
    `INSERT INTO triggers (trigger_norm, trigger_text, response, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    triggerNorm,
    triggerText,
    response,
    createdBy,
    now,
    now,
  );
  const created = get<TriggerRow>(db, 'SELECT * FROM triggers WHERE id = ?', res.lastInsertRowid)!;
  return { ok: true, trigger: created, updated: false };
}

export function removeTrigger(db: DB, rawTrigger: string): boolean {
  const norm = normalizeTriggerText(rawTrigger);
  if (!norm) return false;
  return run(db, 'DELETE FROM triggers WHERE trigger_norm = ?', norm).changes > 0;
}

/**
 * Seed optional default triggers once per database (from DEFAULT_TRIGGERS_JSON).
 * Existing rows with the same normalized phrase are left untouched.
 * Returns the number of newly inserted triggers.
 */
export function seedDefaultTriggers(db: DB, seeds: TriggerSeed[], now = Date.now()): number {
  if (seeds.length === 0) return 0;
  if (getMeta(db, DEFAULT_TRIGGERS_SEEDED_META) === '1') return 0;
  let inserted = 0;
  tx(db, () => {
    for (const seed of seeds) {
      const triggerText = String(seed.trigger ?? '').replace(/\s+/g, ' ').trim();
      const triggerNorm = normalizeTriggerText(triggerText);
      const response = String(seed.response ?? '').trim();
      if (!triggerNorm || triggerText.length > TRIGGER_MAX_LENGTH || triggerNorm.length > TRIGGER_MAX_LENGTH) continue;
      if (!response || response.length > RESPONSE_MAX_LENGTH) continue;
      const res = run(
        db,
        `INSERT OR IGNORE INTO triggers (trigger_norm, trigger_text, response, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'default', ?, ?)`,
        triggerNorm,
        triggerText,
        response,
        now,
        now,
      );
      if (res.changes > 0) inserted++;
    }
    setMeta(db, DEFAULT_TRIGGERS_SEEDED_META, '1');
  });
  return inserted;
}
