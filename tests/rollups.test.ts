import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, run, setMeta, upsertChannel, upsertMember, type DB } from '../server/src/db.js';
import { buildDashboard } from '../server/src/queries.js';
import {
  closeOrphanVoiceSessions,
  flushDirty,
  markDirty,
  recomputeDay,
  voiceOverlapMs,
} from '../server/src/rollups.js';
import { createTime, type TimeHelpers } from '../server/src/time.js';
import type { LiveInfo } from '../server/src/types.js';

const TZ = 'Asia/Kolkata';
const DAY0 = '2026-12-20'; // Sunday
const DAY1 = '2026-12-21'; // Monday
const NOW = Date.UTC(2026, 11, 21, 10, 0, 0); // 15:30 IST

const time: TimeHelpers = createTime(TZ);
const ALICE = '100000000000000001';
const BOB = '100000000000000002';
const CAROL = '100000000000000003';
const DAVE = '100000000000000004';
const BOT = '100000000000000005';

const live: LiveInfo = {
  ts: NOW,
  bot: {
    configured: false,
    connected: false,
    ready: false,
    status: 'unconfigured',
    tag: null,
    pingMs: null,
    lastEventAt: null,
    inGuild: false,
    error: null,
    messageContent: false,
    backfill: {
      running: false,
      done: false,
      channelsTotal: 0,
      channelsDone: 0,
      pages: 0,
      messages: 0,
      currentChannel: null,
      startedAt: null,
      finishedAt: null,
      blocked: 0,
    },
  },
  online: { online: 0, idle: 0, dnd: 0, offline: 0, total: 0 },
  membersOnline: [],
  voiceChannels: [],
  inVoice: 0,
  messagesLast5m: 0,
  messagesPerMinute5: 0,
  messagesLastHour: 0,
  lastMessageAt: null,
  hasLive: false,
};

let db: DB;
let seq = 0;

function insertMessage(opts: {
  authorId: string;
  channelId: string;
  at: number;
  type?: number;
  bucket?: string;
  bot?: boolean;
  webhook?: boolean;
  hasReply?: boolean;
  hasAttachment?: boolean;
  hasEmbed?: boolean;
  hasLink?: boolean;
  attachmentCount?: number;
  imageCount?: number;
  videoCount?: number;
  gifCount?: number;
  audioCount?: number;
  fileCount?: number;
  stickerCount?: number;
  embedCount?: number;
  linkCount?: number;
  deletedAt?: number;
}): string {
  const id = `m${++seq}`;
  const ts = opts.at;
  run(
    db,
    `INSERT INTO messages (id, channel_id, author_id, author_is_bot, is_webhook, type, bucket, created_at, local_day, hour, dow, has_reply, reply_to_id, has_attachment, has_embed, has_link, attachment_count, image_count, video_count, gif_count, audio_count, file_count, sticker_count, embed_count, link_count, edited_ts, deleted_at, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'test')`,
    id,
    opts.channelId,
    opts.authorId,
    opts.bot ? 1 : 0,
    opts.webhook ? 1 : 0,
    opts.type ?? 0,
    opts.bucket ?? 'text',
    ts,
    time.localDay(ts),
    time.localHour(ts),
    time.localDow(ts),
    opts.hasReply ? 1 : 0,
    opts.hasAttachment ? 1 : 0,
    opts.hasEmbed ? 1 : 0,
    opts.hasLink ? 1 : 0,
    opts.attachmentCount ?? 0,
    opts.imageCount ?? 0,
    opts.videoCount ?? 0,
    opts.gifCount ?? 0,
    opts.audioCount ?? 0,
    opts.fileCount ?? 0,
    opts.stickerCount ?? 0,
    opts.embedCount ?? 0,
    opts.linkCount ?? 0,
    opts.deletedAt ?? null,
  );
  return id;
}

function insertReaction(opts: {
  messageId: string;
  channelId: string;
  authorId: string;
  authorIsBot?: boolean;
  reactorId: string | null;
  reactorIsBot?: boolean;
  emoji: string;
  delta: number;
  at: number;
}): void {
  run(
    db,
    `INSERT INTO reaction_events (message_id, channel_id, author_id, author_is_bot, reactor_id, reactor_is_bot, emoji_key, emoji_name, emoji_id, delta, occurred_at, local_day, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'test')`,
    opts.messageId,
    opts.channelId,
    opts.authorId,
    opts.authorIsBot ? 1 : 0,
    opts.reactorId,
    opts.reactorIsBot ? 1 : 0,
    opts.emoji,
    opts.emoji,
    opts.delta,
    opts.at,
    time.localDay(opts.at),
  );
}

function insertVoice(userId: string, channelId: string, startedAt: number, endedAt: number | null): void {
  run(
    db,
    `INSERT INTO voice_sessions (user_id, channel_id, started_at, ended_at, duration_ms, self_stream, self_video, end_reason)
     VALUES (?, ?, ?, ?, ?, 0, 0, 'test')`,
    userId,
    channelId,
    startedAt,
    endedAt,
    endedAt === null ? null : endedAt - startedAt,
  );
}

beforeAll(() => {
  db = openDb(':memory:');
  upsertChannel(db, { id: 'c1', type: 0, name: 'chill-chat', parentId: null, position: 0 }, NOW);
  upsertChannel(db, { id: 'c2', type: 0, name: 'memes', parentId: null, position: 1 }, NOW);
  upsertChannel(db, { id: 'v1', type: 2, name: 'Lounge', parentId: null, position: 0 }, NOW);

  upsertMember(db, { id: ALICE, username: 'alice', globalName: 'Alice', displayName: 'Alice', avatar: null, isBot: false, joinedAt: Date.UTC(2026, 11, 1) }, NOW);
  upsertMember(db, { id: BOB, username: 'bob', globalName: 'Bob', displayName: 'Bob', avatar: null, isBot: false, joinedAt: Date.UTC(2026, 11, 2) }, NOW);
  upsertMember(db, { id: CAROL, username: 'carol', globalName: 'Carol', displayName: 'Carol', avatar: null, isBot: false, joinedAt: Date.UTC(2026, 11, 3) }, NOW);
  upsertMember(db, { id: DAVE, username: 'dave', globalName: 'Dave', displayName: 'Dave', avatar: null, isBot: false, joinedAt: Date.UTC(2026, 11, 20) }, NOW);
  upsertMember(db, { id: BOT, username: 'patha', globalName: 'Patha', displayName: 'Patha', avatar: null, isBot: true, joinedAt: Date.UTC(2021, 2, 1) }, NOW);

  const alice1 = insertMessage({ authorId: ALICE, channelId: 'c1', at: Date.UTC(2026, 11, 21, 4, 0) });
  insertMessage({ authorId: ALICE, channelId: 'c1', at: Date.UTC(2026, 11, 21, 5, 0), type: 19, bucket: 'reply', hasReply: true, hasEmbed: true, embedCount: 1, gifCount: 1 });
  insertMessage({ authorId: BOB, channelId: 'c1', at: Date.UTC(2026, 11, 21, 6, 0), bucket: 'attachment', hasAttachment: true, attachmentCount: 3, imageCount: 1, videoCount: 1, fileCount: 1 });
  insertMessage({ authorId: BOB, channelId: 'c2', at: Date.UTC(2026, 11, 21, 7, 0), type: 20, bucket: 'command' });
  insertMessage({ authorId: BOB, channelId: 'c1', at: Date.UTC(2026, 11, 21, 8, 0), type: 7, bucket: 'system' });
  insertMessage({ authorId: BOT, channelId: 'c1', at: Date.UTC(2026, 11, 21, 8, 30), bot: true });
  insertMessage({ authorId: 'webhook-1', channelId: 'c1', at: Date.UTC(2026, 11, 21, 8, 45), webhook: true });
  insertMessage({ authorId: ALICE, channelId: 'c1', at: Date.UTC(2026, 11, 21, 9, 0), deletedAt: Date.UTC(2026, 11, 21, 9, 30) });
  insertMessage({ authorId: ALICE, channelId: 'c1', at: Date.UTC(2026, 11, 20, 18, 29), bucket: 'link', hasLink: true, linkCount: 1, audioCount: 1, stickerCount: 1 }); // 23:59 IST Sunday

  // Carol's session stays inside Sunday; Dave's crosses IST midnight.
  insertVoice(CAROL, 'v1', Date.UTC(2026, 11, 20, 16, 0), Date.UTC(2026, 11, 20, 17, 0));
  insertVoice(DAVE, 'v1', Date.UTC(2026, 11, 20, 18, 0), Date.UTC(2026, 11, 20, 19, 0));

  insertReaction({ messageId: alice1, channelId: 'c1', authorId: ALICE, reactorId: BOB, emoji: '🔥', delta: 1, at: Date.UTC(2026, 11, 21, 5, 30) });
  insertReaction({ messageId: alice1, channelId: 'c1', authorId: ALICE, reactorId: CAROL, emoji: '🔥', delta: 1, at: Date.UTC(2026, 11, 21, 5, 40) });
  insertReaction({ messageId: alice1, channelId: 'c1', authorId: ALICE, reactorId: BOB, emoji: '🔥', delta: -1, at: Date.UTC(2026, 11, 21, 5, 50) });
  insertReaction({ messageId: alice1, channelId: 'c1', authorId: ALICE, reactorId: BOT, reactorIsBot: true, emoji: '😂', delta: 1, at: Date.UTC(2026, 11, 21, 5, 55) });
  insertReaction({ messageId: alice1, channelId: 'c1', authorId: ALICE, reactorId: BOB, emoji: '👍', delta: 1, at: Date.UTC(2026, 11, 20, 18, 45) });
  insertReaction({ messageId: 'm6', channelId: 'c1', authorId: BOT, authorIsBot: true, reactorId: BOB, emoji: '❤️', delta: 1, at: Date.UTC(2026, 11, 21, 9, 10) });

  run(db, "INSERT INTO member_events (user_id, kind, occurred_at, local_day, source) VALUES (?, 'join', ?, ?, 'test')", DAVE, Date.UTC(2026, 11, 20, 12, 0), DAY0);
  setMeta(db, 'tracking_since', String(Date.UTC(2026, 11, 14, 12, 0)));

  markDirty(db, [DAY0, DAY1], NOW);
  expect(flushDirty(db, time, 100, NOW)).toBe(2);
});

afterAll(() => {
  db.close();
});

describe('voiceOverlapMs', () => {
  it('clamps sessions to the day window and to now', () => {
    const dayStart = time.dayStartMs(DAY1);
    const dayEnd = time.dayStartMs('2026-12-22');
    expect(voiceOverlapMs(Date.UTC(2026, 11, 20, 18, 0), Date.UTC(2026, 11, 20, 19, 0), dayStart, dayEnd, NOW)).toBe(1_800_000);
    expect(voiceOverlapMs(dayStart, null, dayStart, dayEnd, dayStart + 60_000)).toBe(60_000);
    expect(voiceOverlapMs(dayEnd, dayEnd + 60_000, dayStart, dayEnd, NOW)).toBe(0);
  });
});

describe('recomputeDay', () => {
  it('rolls up human messages, bots, active members, voice and reactions', () => {
    const row = db.prepare('SELECT * FROM daily_stats WHERE local_day = ?').get(DAY1) as Record<string, number>;
    expect(row.messages).toBe(5); // deleted row excluded
    expect(row.bot_messages).toBe(2); // one bot + one webhook
    expect(row.active_members).toBe(3); // Alice, Bob, Dave (voice after midnight)
    expect(row.voice_seconds).toBe(1800);
    expect(row.reactions).toBe(3); // 🔥 net 1 + ❤️ 1 + 👍 1; bot reactor excluded
    expect(row.joins).toBe(0);
    expect(row.leaves).toBe(0);
  });

  it('keeps Sunday facts separate', () => {
    const row = db.prepare('SELECT * FROM daily_stats WHERE local_day = ?').get(DAY0) as Record<string, number>;
    expect(row.messages).toBe(1);
    expect(row.voice_seconds).toBe(5400);
    expect(row.reactions).toBe(0);
    expect(row.joins).toBe(1);
    expect(row.active_members).toBe(3); // Alice, Carol, Dave
  });

  it('builds hourly buckets from local hours', () => {
    const rows = db.prepare('SELECT hour, messages FROM hourly_stats WHERE local_day = ? ORDER BY hour').all(DAY1) as { hour: number; messages: number }[];
    expect(rows.map((r) => r.hour)).toEqual([9, 10, 11, 12, 13]);
    expect(rows.every((r) => r.messages === 1)).toBe(true);
  });

  it('recomputes idempotently after a deletion', () => {
    run(db, 'UPDATE messages SET deleted_at = ? WHERE id = ?', NOW, 'm1');
    recomputeDay(db, DAY1, time, NOW);
    const row = db.prepare('SELECT messages, active_members FROM daily_stats WHERE local_day = ?').get(DAY1) as Record<string, number>;
    expect(row.messages).toBe(4);
    expect(row.active_members).toBe(3);
    run(db, 'UPDATE messages SET deleted_at = NULL WHERE id = ?', 'm1');
    recomputeDay(db, DAY1, time, NOW);
  });
});

describe('buildDashboard', () => {
  it('resolves the 7-day range ending today in IST', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    expect(d.range.key).toBe('7d');
    expect(d.range.from).toBe('2026-12-15');
    expect(d.range.to).toBe(DAY1);
    expect(d.range.days).toBe(7);
    expect(d.range.prevFrom).toBe('2026-12-08');
    expect(d.range.prevTo).toBe('2026-12-14');
    expect(d.range.label).toBe('Dec 15 – Dec 21, 2026');
  });

  it('totals the current window and compares with the previous one', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    expect(d.hasData).toBe(true);
    expect(d.overview.messages.current).toBe(6);
    expect(d.overview.messages.previous).toBe(0);
    expect(d.overview.messages.diff).toBe(6);
    expect(d.overview.messages.pct).toBeNull();
    expect(d.overview.voiceSeconds.current).toBe(7200);
    expect(d.overview.reactions.current).toBe(3);
    expect(d.overview.activeMembers.current).toBe(4);
    expect(d.overview.membersTotal).toBe(4);
    expect(d.overview.peak).toEqual({ day: DAY1, label: 'Dec 21', messages: 5 });
    expect(d.overview.avgMessagesPerDay).toBe(0.9);
    expect(d.overview.firstDayWithData).toBe(DAY0);
  });

  it('produces a 7-day series with membership counts', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    expect(d.series).toHaveLength(7);
    expect(d.series[0].day).toBe('2026-12-15');
    const last = d.series[d.series.length - 1];
    expect(last).toMatchObject({ day: DAY1, messages: 5, voiceSeconds: 1800, reactions: 3, activeMembers: 3, joins: 0, leaves: 0, members: 4 });
  });

  it('builds the Monday-first heatmap', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    expect(d.heatmap.grid).toHaveLength(7);
    expect(d.heatmap.grid.every((row) => row.length === 24)).toBe(true);
    expect(d.heatmap.total).toBe(6);
    expect(d.heatmap.max).toBe(1);
    expect(d.heatmap.grid[6][23]).toBe(1); // Sunday 23:00 IST
    expect(d.heatmap.busiestDay).toBe(0);
    expect(d.heatmap.nightShare).toBe(16.7);
  });

  it('ranks members and channels without bots', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    expect(d.members.totalActive).toBe(4);
    expect(d.members.totalMembers).toBe(4);
    const bob = d.members.rows.find((r) => r.member.id === BOB);
    expect(bob?.messages).toBe(3);
    expect(bob?.reactionsReceived).toBe(0); // reactions he gave are not received reactions
    const alice = d.members.rows.find((r) => r.member.id === ALICE);
    expect(alice?.reactionsReceived).toBe(2);
    expect(d.members.rows.some((r) => r.member.id === BOT)).toBe(false);

    const chill = d.channels.find((c) => c.id === 'c1');
    expect(chill).toMatchObject({ messages: 5, type: 'text', share: 83.3 });
    const lounge = d.channels.find((c) => c.id === 'v1');
    expect(lounge?.voiceSeconds).toBe(7200);
  });

  it('breaks messages down by type and author', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    const byKey = Object.fromEntries(d.messageTypes.buckets.map((b) => [b.key, b.count]));
    expect(d.messageTypes.totalHuman).toBe(6);
    expect(byKey).toMatchObject({ text: 1, reply: 1, attachment: 1, link: 1, command: 1, system: 1 });
    expect(d.messageTypes.totalAll).toBe(8);
    const authors = Object.fromEntries(d.messageTypes.authors.map((a) => [a.key, a.count]));
    expect(authors).toMatchObject({ members: 6, bots: 1, webhooks: 1 });
    expect(d.messageTypes.flags).toMatchObject({
      replies: 1,
      attachments: 1,
      commands: 1,
      embeds: 1,
      edited: 0,
      deleted: 1,
      images: 1,
      videos: 1,
      gifs: 1,
      audio: 1,
      files: 1,
      links: 1,
      stickers: 1,
    });
    const media = Object.fromEntries(d.messageTypes.media.map((m) => [m.key, m.count]));
    expect(media).toMatchObject({
      image: 1,
      video: 1,
      gif: 1,
      audio: 1,
      file: 1,
      sticker: 1,
      embed: 1,
      link: 1,
    });
  });

  it('sums reactions with deltas and excludes bot reactors', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    expect(d.reactions.total).toBe(3);
    expect(d.reactions.uniqueEmojis).toBe(3);
    const byName = Object.fromEntries(d.reactions.top.map((e) => [e.name, e.count]));
    expect(byName).toEqual({ '🔥': 1, '👍': 1, '❤️': 1 });
    expect(d.reactions.topGivers[0]).toMatchObject({ count: 2 });
    expect(d.reactions.topGivers[0].member.id).toBe(BOB);
    expect(d.reactions.topReceivers[0]).toMatchObject({ count: 2 });
    expect(d.reactions.topReceivers[0].member.id).toBe(ALICE);
  });

  it('reports membership changes and recent joins', () => {
    const d = buildDashboard(db, time, '7d', live, NOW);
    expect(d.membership).toMatchObject({ current: 4, joined: 1, left: 0, net: 1, bots: 1 });
    expect(d.membership.recent[0].id).toBe(DAVE);
    expect(d.membership.series[d.membership.series.length - 1].members).toBe(4);
    expect(d.membership.trackingSince).toBe(Date.UTC(2026, 11, 14, 12, 0));
  });

  it('resolves all-time ranges from the first stored day', () => {
    const d = buildDashboard(db, time, 'all', live, NOW);
    expect(d.range.from).toBe(DAY0);
    expect(d.range.days).toBe(2);
    expect(d.range.granularity).toBe('day');
    expect(d.range.prevFrom).toBeNull();
    expect(d.overview.messages.previous).toBeNull();
    expect(d.overview.messages.current).toBe(6);
  });
});

describe('closeOrphanVoiceSessions', () => {
  it('closes open sessions at the last heartbeat and marks days dirty', () => {
    const started = Date.UTC(2026, 11, 21, 9, 0);
    insertVoice(ALICE, 'v1', started, null);
    const closed = closeOrphanVoiceSessions(db, time, Date.UTC(2026, 11, 21, 9, 20), NOW);
    expect(closed).toBe(1);
    const row = db.prepare("SELECT * FROM voice_sessions WHERE user_id = ? AND end_reason = 'boot_reconcile'").get(ALICE) as Record<string, number | string>;
    expect(row.ended_at).toBe(Date.UTC(2026, 11, 21, 9, 20));
    expect(row.duration_ms).toBe(20 * 60_000);
    const dirty = db.prepare('SELECT local_day FROM rollup_dirty WHERE local_day = ?').get(DAY1);
    expect(dirty).toBeTruthy();
  });
});
