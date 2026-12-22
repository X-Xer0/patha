import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { migrate } from './migrations.js';

export type DB = DatabaseSync;

export function openDb(dbPath: string): DB {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA temp_store = MEMORY');
  db.exec('PRAGMA cache_size = -16000');
  migrate(db);
  return db;
}

export function all<T = Record<string, unknown>>(db: DB, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

export function get<T = Record<string, unknown>>(db: DB, sql: string, ...params: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function run(db: DB, sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore rollback errors */
    }
    throw err;
  }
}

export function getMeta(db: DB, key: string): string | null {
  const row = get<{ value: string }>(db, 'SELECT value FROM meta WHERE key = ?', key);
  return row ? row.value : null;
}

export function setMeta(db: DB, key: string, value: string): void {
  run(
    db,
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

// ---------------------------------------------------------------------------
// Discord asset URL helpers (no Discord API calls at read time).
// ---------------------------------------------------------------------------

export function avatarUrl(id: string, hash: string | null | undefined): string | null {
  if (!id) return null;
  if (hash) {
    return `https://cdn.discordapp.com/avatars/${id}/${hash}.${hash.startsWith('a_') ? 'gif' : 'webp'}?size=64`;
  }
  try {
    const index = Number((BigInt(id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  } catch {
    return null;
  }
}

export function guildIconUrl(id: string, hash: string | null | undefined): string | null {
  if (!hash) return null;
  return `https://cdn.discordapp.com/icons/${id}/${hash}.webp?size=128`;
}

export function customEmojiUrl(id: string | null | undefined): string | null {
  if (!id) return null;
  return `https://cdn.discordapp.com/emojis/${id}.png?size=48`;
}

export interface MemberRow {
  id: string;
  username: string | null;
  global_name: string | null;
  display_name: string | null;
  avatar: string | null;
  is_bot: number;
  joined_at: number | null;
  left_at: number | null;
  is_current: number;
  updated_at: number | null;
}

export interface MemberUpsert {
  id: string;
  username: string | null;
  globalName: string | null;
  displayName: string | null;
  avatar: string | null;
  isBot: boolean;
  joinedAt: number | null;
  isCurrent?: boolean;
}

export function upsertMember(db: DB, m: MemberUpsert, now = Date.now()): void {
  run(
    db,
    `INSERT INTO members (id, username, global_name, display_name, avatar, is_bot, joined_at, left_at, is_current, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       username = excluded.username,
       global_name = excluded.global_name,
       display_name = excluded.display_name,
       avatar = excluded.avatar,
       is_bot = excluded.is_bot,
       joined_at = COALESCE(members.joined_at, excluded.joined_at),
       left_at = CASE WHEN excluded.is_current = 1 THEN NULL ELSE members.left_at END,
       is_current = excluded.is_current,
       updated_at = excluded.updated_at`,
    m.id,
    m.username,
    m.globalName,
    m.displayName,
    m.avatar,
    m.isBot ? 1 : 0,
    m.joinedAt,
    m.isCurrent === false ? 0 : 1,
    now,
  );
}

export interface ChannelUpsert {
  id: string;
  type: number;
  name: string;
  parentId: string | null;
  position: number | null;
}

export function upsertChannel(db: DB, c: ChannelUpsert, now = Date.now()): void {
  run(
    db,
    `INSERT INTO channels (id, type, name, parent_id, position, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(id) DO UPDATE SET
       type = excluded.type,
       name = excluded.name,
       parent_id = excluded.parent_id,
       position = excluded.position,
       deleted_at = NULL,
       updated_at = excluded.updated_at`,
    c.id,
    c.type,
    c.name,
    c.parentId,
    c.position,
    now,
  );
}

export function getGuildRow(db: DB): { id: string; name: string; icon: string | null; description: string | null; created_at: number | null } | undefined {
  return get(db, 'SELECT id, name, icon, description, created_at FROM guild LIMIT 1');
}

export function memberDisplayName(m: { display_name?: string | null; global_name?: string | null; username?: string | null; id?: string }): string {
  const name = m.display_name || m.global_name || m.username;
  if (name) return name;
  return 'Former member';
}

export function discordMessageLink(guildId: string, channelId: string | null, messageId: string): string | null {
  if (!guildId || !channelId) return null;
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}
