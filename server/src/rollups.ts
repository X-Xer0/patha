import { all, get, run, tx, type DB } from './db.js';
import type { TimeHelpers } from './time.js';

/** Mark day partitions dirty; the rollup worker recomputes them from raw facts. */
export function markDirty(db: DB, days: Iterable<string>, now = Date.now()): void {
  const stmt = db.prepare('INSERT OR IGNORE INTO rollup_dirty (local_day, marked_at) VALUES (?, ?)');
  for (const day of days) {
    if (day) stmt.run(day, now);
  }
}

export function voiceOverlapMs(
  startedAt: number,
  endedAt: number | null,
  rangeStart: number,
  rangeEnd: number,
  now = Date.now(),
): number {
  const end = Math.min(endedAt ?? now, rangeEnd, now);
  const start = Math.max(startedAt, rangeStart);
  return Math.max(0, end - start);
}

/** Recompute one day partition from raw facts (caller must wrap in a transaction). */
export function recomputeDay(db: DB, day: string, time: TimeHelpers, now = Date.now()): void {
  const dayStart = time.dayStartMs(day);
  const dayEnd = time.dayStartMs(time.addDays(day, 1));

  const humanMessages = Number(
    get<{ c: number }>(
      db,
      'SELECT COUNT(*) AS c FROM messages WHERE local_day = ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL',
      day,
    )?.c ?? 0,
  );
  const nonHumanMessages = Number(
    get<{ c: number }>(
      db,
      'SELECT COUNT(*) AS c FROM messages WHERE local_day = ? AND (author_is_bot = 1 OR is_webhook = 1) AND deleted_at IS NULL',
      day,
    )?.c ?? 0,
  );
  const authors = all<{ author_id: string }>(
    db,
    'SELECT DISTINCT author_id FROM messages WHERE local_day = ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL',
    day,
  ).map((r) => r.author_id);

  const sessions = all<{ user_id: string; started_at: number; ended_at: number | null }>(
    db,
    'SELECT user_id, started_at, ended_at FROM voice_sessions WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)',
    dayEnd,
    dayStart,
  );
  const active = new Set<string>(authors);
  let voiceMs = 0;
  for (const s of sessions) {
    const overlap = voiceOverlapMs(s.started_at, s.ended_at, dayStart, dayEnd, now);
    if (overlap > 0) {
      voiceMs += overlap;
      active.add(s.user_id);
    }
  }

  const reactions = Number(
    get<{ v: number }>(
      db,
      'SELECT COALESCE(SUM(delta), 0) AS v FROM reaction_events WHERE local_day = ? AND reactor_is_bot = 0',
      day,
    )?.v ?? 0,
  );
  const joins = Number(
    get<{ c: number }>(db, "SELECT COUNT(*) AS c FROM member_events WHERE local_day = ? AND kind = 'join'", day)?.c ?? 0,
  );
  const leaves = Number(
    get<{ c: number }>(db, "SELECT COUNT(*) AS c FROM member_events WHERE local_day = ? AND kind = 'leave'", day)?.c ?? 0,
  );

  run(
    db,
    `INSERT INTO daily_stats (local_day, messages, active_members, voice_seconds, reactions, joins, leaves, bot_messages, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(local_day) DO UPDATE SET
       messages = excluded.messages,
       active_members = excluded.active_members,
       voice_seconds = excluded.voice_seconds,
       reactions = excluded.reactions,
       joins = excluded.joins,
       leaves = excluded.leaves,
       bot_messages = excluded.bot_messages,
       updated_at = excluded.updated_at`,
    day,
    humanMessages,
    active.size,
    Math.round(voiceMs / 1000),
    reactions,
    joins,
    leaves,
    nonHumanMessages,
    now,
  );

  run(db, 'DELETE FROM hourly_stats WHERE local_day = ?', day);
  const hours = all<{ hour: number; dow: number; c: number }>(
    db,
    `SELECT hour, dow, COUNT(*) AS c FROM messages
     WHERE local_day = ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL
     GROUP BY hour, dow`,
    day,
  );
  const ins = db.prepare('INSERT INTO hourly_stats (local_day, hour, dow, messages) VALUES (?, ?, ?, ?)');
  for (const h of hours) ins.run(day, h.hour, h.dow, h.c);
}

/** Process dirty day partitions. Returns the number of days recomputed. */
export function flushDirty(db: DB, time: TimeHelpers, limit = 200, now = Date.now()): number {
  const rows = all<{ local_day: string }>(
    db,
    'SELECT local_day FROM rollup_dirty ORDER BY local_day DESC LIMIT ?',
    limit,
  );
  let processed = 0;
  for (const row of rows) {
    tx(db, () => {
      recomputeDay(db, row.local_day, time, now);
      run(db, 'DELETE FROM rollup_dirty WHERE local_day = ?', row.local_day);
    });
    processed++;
  }
  return processed;
}

/** Queue rollup days that are missing (fresh DB, restored facts, crash recovery). */
export function enqueueMissingRollups(db: DB, now = Date.now()): number {
  const before = Number(get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM rollup_dirty')?.c ?? 0);
  run(
    db,
    `INSERT OR IGNORE INTO rollup_dirty (local_day, marked_at)
     SELECT DISTINCT local_day, ? FROM messages WHERE local_day NOT IN (SELECT local_day FROM daily_stats)`,
    now,
  );
  run(
    db,
    `INSERT OR IGNORE INTO rollup_dirty (local_day, marked_at)
     SELECT DISTINCT local_day, ? FROM reaction_events WHERE local_day NOT IN (SELECT local_day FROM daily_stats)`,
    now,
  );
  const after = Number(get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM rollup_dirty')?.c ?? 0);
  return Math.max(0, after - before);
}

/**
 * Close voice sessions left open by an unclean shutdown at the last persisted heartbeat,
 * so downtime is not counted as voice time. Call once at boot before the bot starts.
 */
export function closeOrphanVoiceSessions(db: DB, time: TimeHelpers, lastHeartbeatAt: number | null, now = Date.now()): number {
  const cutoff = Math.min(now, Math.max(0, lastHeartbeatAt ?? now));
  const open = all<{ id: number; user_id: string; started_at: number }>(
    db,
    'SELECT id, user_id, started_at FROM voice_sessions WHERE ended_at IS NULL',
  );
  if (open.length === 0) return 0;
  const days = new Set<string>();
  tx(db, () => {
    for (const s of open) {
      const endedAt = Math.max(s.started_at, cutoff);
      run(
        db,
        "UPDATE voice_sessions SET ended_at = ?, duration_ms = ?, end_reason = 'boot_reconcile' WHERE id = ?",
        endedAt,
        endedAt - s.started_at,
        s.id,
      );
      days.add(time.localDay(s.started_at));
      days.add(time.localDay(endedAt));
    }
    markDirty(db, days, now);
  });
  return open.length;
}

/** Close all open voice sessions (graceful shutdown) and mark their days dirty. */
export function closeOpenVoiceSessions(db: DB, time: TimeHelpers, reason: string, now = Date.now()): number {
  const open = all<{ id: number; started_at: number }>(db, 'SELECT id, started_at FROM voice_sessions WHERE ended_at IS NULL');
  if (open.length === 0) return 0;
  const days = new Set<string>();
  tx(db, () => {
    for (const s of open) {
      const endedAt = Math.max(s.started_at, now);
      run(
        db,
        'UPDATE voice_sessions SET ended_at = ?, duration_ms = ?, end_reason = ? WHERE id = ?',
        endedAt,
        endedAt - s.started_at,
        reason,
        s.id,
      );
      days.add(time.localDay(s.started_at));
      days.add(time.localDay(endedAt));
    }
    markDirty(db, days, now);
  });
  return open.length;
}
