/**
 * SQLite schema. Plain numbered migrations tracked with PRAGMA user_version.
 * Conventions: snowflakes are TEXT, timestamps are INTEGER epoch ms UTC, local_day is YYYY-MM-DD
 * in the configured reporting timezone, booleans are INTEGER 0/1.
 */

const MIGRATIONS: string[] = [
  // v1 — initial schema
  `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT,
    description TEXT,
    created_at INTEGER,
    member_count INTEGER,
    boost_tier INTEGER,
    boost_count INTEGER,
    updated_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    type INTEGER NOT NULL,
    name TEXT NOT NULL,
    parent_id TEXT,
    position INTEGER,
    deleted_at INTEGER,
    updated_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    username TEXT,
    global_name TEXT,
    display_name TEXT,
    avatar TEXT,
    is_bot INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER,
    left_at INTEGER,
    is_current INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_members_joined ON members(joined_at);

  CREATE TABLE IF NOT EXISTS member_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('join', 'leave')),
    occurred_at INTEGER NOT NULL,
    local_day TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'gateway',
    UNIQUE (user_id, kind, occurred_at)
  );
  CREATE INDEX IF NOT EXISTS idx_member_events_ts ON member_events(occurred_at);
  CREATE INDEX IF NOT EXISTS idx_member_events_day ON member_events(local_day);

  -- Metadata only: no message content, attachments, embeds or stickers are stored.
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    author_is_bot INTEGER NOT NULL DEFAULT 0,
    is_webhook INTEGER NOT NULL DEFAULT 0,
    type INTEGER NOT NULL DEFAULT 0,
    bucket TEXT NOT NULL DEFAULT 'text',
    created_at INTEGER NOT NULL,
    local_day TEXT NOT NULL,
    hour INTEGER NOT NULL,
    dow INTEGER NOT NULL,
    has_reply INTEGER NOT NULL DEFAULT 0,
    reply_to_id TEXT,
    has_attachment INTEGER NOT NULL DEFAULT 0,
    has_embed INTEGER NOT NULL DEFAULT 0,
    edited_ts INTEGER,
    deleted_at INTEGER,
    source TEXT NOT NULL DEFAULT 'gateway'
  );
  CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_day ON messages(local_day);
  CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_author ON messages(author_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_author_day ON messages(author_id, local_day);

  CREATE TABLE IF NOT EXISTS reaction_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT NOT NULL,
    channel_id TEXT,
    author_id TEXT,
    author_is_bot INTEGER NOT NULL DEFAULT 0,
    reactor_id TEXT,
    reactor_is_bot INTEGER NOT NULL DEFAULT 0,
    emoji_key TEXT NOT NULL,
    emoji_name TEXT NOT NULL,
    emoji_id TEXT,
    delta INTEGER NOT NULL,
    occurred_at INTEGER NOT NULL,
    local_day TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'gateway'
  );
  CREATE INDEX IF NOT EXISTS idx_reaction_events_ts ON reaction_events(occurred_at);
  CREATE INDEX IF NOT EXISTS idx_reaction_events_day ON reaction_events(local_day);
  CREATE INDEX IF NOT EXISTS idx_reaction_events_msg ON reaction_events(message_id);
  CREATE INDEX IF NOT EXISTS idx_reaction_events_reactor ON reaction_events(reactor_id, occurred_at);
  CREATE INDEX IF NOT EXISTS idx_reaction_events_author ON reaction_events(author_id, occurred_at);

  CREATE TABLE IF NOT EXISTS voice_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    duration_ms INTEGER,
    self_stream INTEGER NOT NULL DEFAULT 0,
    self_video INTEGER NOT NULL DEFAULT 0,
    end_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_voice_user ON voice_sessions(user_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_voice_channel ON voice_sessions(channel_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_voice_started ON voice_sessions(started_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_open ON voice_sessions(user_id) WHERE ended_at IS NULL;

  CREATE TABLE IF NOT EXISTS presence_samples (
    ts INTEGER PRIMARY KEY,
    online INTEGER NOT NULL,
    idle INTEGER NOT NULL,
    dnd INTEGER NOT NULL,
    offline INTEGER NOT NULL,
    total INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS backfill_progress (
    channel_id TEXT PRIMARY KEY,
    before_id TEXT,
    pages INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS rollup_dirty (
    local_day TEXT PRIMARY KEY,
    marked_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS daily_stats (
    local_day TEXT PRIMARY KEY,
    messages INTEGER NOT NULL DEFAULT 0,
    active_members INTEGER NOT NULL DEFAULT 0,
    voice_seconds INTEGER NOT NULL DEFAULT 0,
    reactions INTEGER NOT NULL DEFAULT 0,
    joins INTEGER NOT NULL DEFAULT 0,
    leaves INTEGER NOT NULL DEFAULT 0,
    bot_messages INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS hourly_stats (
    local_day TEXT NOT NULL,
    hour INTEGER NOT NULL,
    dow INTEGER NOT NULL,
    messages INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (local_day, hour)
  );
  CREATE INDEX IF NOT EXISTS idx_hourly_dow ON hourly_stats(dow, hour);
  `,
  // v2 — message media/content-kind detection (counts and flags only; never text, URLs or files)
  `
  ALTER TABLE messages ADD COLUMN attachment_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN image_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN video_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN gif_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN audio_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN file_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN sticker_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN embed_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN has_link INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN link_count INTEGER NOT NULL DEFAULT 0;

  UPDATE messages SET attachment_count = 1, file_count = 1 WHERE has_attachment = 1;
  UPDATE messages SET embed_count = 1 WHERE has_embed = 1;
  `,
  // v3 — automatic chat triggers (custom triggers created via /trigger, plus optional env defaults)
  `
  CREATE TABLE IF NOT EXISTS triggers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger_norm TEXT NOT NULL UNIQUE,
    trigger_text TEXT NOT NULL,
    response TEXT NOT NULL,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(db: { exec: (sql: string) => void; prepare: (sql: string) => { get: () => unknown } }): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = Number(row?.user_version ?? 0);
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
