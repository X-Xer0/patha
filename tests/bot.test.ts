import { GatewayIntentBits } from 'discord.js';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGatewayIntents, PathaBot } from '../server/src/bot.js';
import type { AppConfig } from '../server/src/config.js';
import { get, getMeta, openDb, run, setMeta, type DB } from '../server/src/db.js';
import { createTime } from '../server/src/time.js';

const NOW = Date.UTC(2026, 11, 21, 10, 0, 0);
const time = createTime('Asia/Kolkata');

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    version: 'test',
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    dbPath: ':memory:',
    tz: 'Asia/Kolkata',
    guildId: '100000000000000001',
    clientId: '',
    token: '',
    logLevel: 'error',
    trustProxy: false,
    backfillEnabled: false,
    backfillMaxPages: 0,
    presenceSampleSec: 300,
    heartbeatSec: 15,
    enablePresence: true,
    enableMembers: true,
    enableMessageContent: true,
    voiceAudioPath: 'assets/Standard_recording_1.mp3',
    dashboardUrl: '',
    defaultTriggers: [],
    webDistDir: 'dist/web',
    ...overrides,
  };
}

interface BotInternals {
  messageContentActive: boolean;
  mediaRescanPrepared: boolean;
  prepareMediaRescan(): void;
  clearMediaRescanPrepared(): void;
  upsertMessage(
    meta: Record<string, unknown>,
    source: 'gateway' | 'backfill' | 'catchup',
    now: number,
  ): { inserted: boolean; updated: boolean; day: string };
}

function internals(bot: PathaBot): BotInternals {
  return bot as unknown as BotInternals;
}

function messageMeta(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'm1',
    channelId: 'c1',
    authorId: 'a1',
    authorIsBot: false,
    isWebhook: false,
    type: 0,
    hasReply: false,
    replyToId: null,
    hasAttachment: false,
    hasEmbed: false,
    hasLink: false,
    attachmentCount: 0,
    imageCount: 0,
    videoCount: 0,
    gifCount: 0,
    audioCount: 0,
    fileCount: 0,
    stickerCount: 0,
    embedCount: 0,
    linkCount: 0,
    mediaAvailable: true,
    createdTimestamp: NOW,
    ...overrides,
  };
}

let db: DB | null = null;

function setup(): { db: DB; bot: PathaBot; inner: BotInternals } {
  db = openDb(':memory:');
  const bot = new PathaBot({ db, time, config: makeConfig() });
  return { db, bot, inner: internals(bot) };
}

afterEach(() => {
  db?.close();
  db = null;
});

describe('buildGatewayIntents', () => {
  it('requests Message Content and the other configured intents', () => {
    const intents = buildGatewayIntents({
      enableMembers: true,
      enablePresence: true,
      enableMessageContent: true,
    });
    expect(intents).toContain(GatewayIntentBits.MessageContent);
    expect(intents).toContain(GatewayIntentBits.GuildMessages);
    expect(intents).toContain(GatewayIntentBits.GuildMembers);
    expect(intents).toContain(GatewayIntentBits.GuildPresences);
  });

  it('omits privileged intents that are disabled', () => {
    const intents = buildGatewayIntents({
      enableMembers: false,
      enablePresence: false,
      enableMessageContent: false,
    });
    expect(intents).toEqual([
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
    ]);
  });
});

describe('message metadata fallback', () => {
  it('preserves stored media counts when updates arrive without Message Content', () => {
    const { db, inner } = setup();
    run(
      db,
      `INSERT INTO messages
        (id, channel_id, author_id, author_is_bot, is_webhook, type, bucket, created_at, local_day, hour, dow,
         has_reply, reply_to_id, has_attachment, has_embed, has_link,
         attachment_count, image_count, video_count, gif_count, audio_count, file_count, sticker_count, embed_count, link_count, source)
       VALUES ('m1', 'c1', 'a1', 0, 0, 0, 'attachment', ?, ?, ?, ?, 0, NULL, 1, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 'test')`,
      NOW,
      time.localDay(NOW),
      time.localHour(NOW),
      time.localDow(NOW),
    );

    // No Message Content intent: Discord sends empty content/attachments, so stored counts stay.
    const fallback = inner.upsertMessage(messageMeta({ mediaAvailable: false }), 'gateway', NOW);
    expect(fallback).toMatchObject({ inserted: false, updated: false });
    const kept = get<Record<string, number | string>>(db, 'SELECT * FROM messages WHERE id = ?', 'm1');
    expect(kept).toMatchObject({
      bucket: 'attachment',
      has_attachment: 1,
      has_link: 1,
      attachment_count: 1,
      image_count: 1,
      link_count: 1,
    });

    // With Message Content active, a real edit clearing the attachment updates the row.
    const active = inner.upsertMessage(messageMeta({ mediaAvailable: true }), 'gateway', NOW);
    expect(active).toMatchObject({ inserted: false, updated: true });
    const cleared = get<Record<string, number | string>>(db, 'SELECT * FROM messages WHERE id = ?', 'm1');
    expect(cleared).toMatchObject({
      bucket: 'text',
      has_attachment: 0,
      has_link: 0,
      attachment_count: 0,
      image_count: 0,
      link_count: 0,
    });
  });
});

describe('media rescan marker', () => {
  it('only resets backfill progress while Message Content is active, once', () => {
    const { db, inner } = setup();
    run(
      db,
      `INSERT INTO backfill_progress (channel_id, before_id, pages, done, blocked, messages, updated_at)
       VALUES ('c1', '100', 4, 1, 0, 200, 1)`,
    );

    inner.messageContentActive = false;
    inner.prepareMediaRescan();
    expect(getMeta(db, 'media_rescan_prepared_v1')).toBeNull();
    expect(get<Record<string, number | string>>(db, 'SELECT * FROM backfill_progress WHERE channel_id = ?', 'c1')).toMatchObject({
      before_id: '100',
      pages: 4,
      done: 1,
      messages: 200,
    });

    inner.messageContentActive = true;
    inner.prepareMediaRescan();
    expect(getMeta(db, 'media_rescan_prepared_v1')).toBe('1');
    expect(get<Record<string, number | string>>(db, 'SELECT * FROM backfill_progress WHERE channel_id = ?', 'c1')).toMatchObject({
      before_id: null,
      pages: 0,
      done: 0,
      blocked: 0,
      messages: 0,
    });

    // Repeated calls in the same run do not wipe progress again.
    run(db, "UPDATE backfill_progress SET before_id = '50', pages = 2, done = 1, messages = 20 WHERE channel_id = 'c1'");
    inner.prepareMediaRescan();
    expect(get<Record<string, number | string>>(db, 'SELECT * FROM backfill_progress WHERE channel_id = ?', 'c1')).toMatchObject({
      before_id: '50',
      pages: 2,
      done: 1,
      messages: 20,
    });

    // An intent fallback clears the prepared marker so a later run restarts the rescan.
    inner.clearMediaRescanPrepared();
    expect(getMeta(db, 'media_rescan_prepared_v1')).toBeNull();
    inner.mediaRescanPrepared = false;
    inner.prepareMediaRescan();
    expect(get<Record<string, number | string>>(db, 'SELECT * FROM backfill_progress WHERE channel_id = ?', 'c1')).toMatchObject({
      before_id: null,
      pages: 0,
      done: 0,
    });

    // Once the rescan marker is complete, nothing is reset again.
    setMeta(db, 'media_rescan_v1', '1');
    run(db, "UPDATE backfill_progress SET before_id = '9', pages = 1, done = 1, messages = 9 WHERE channel_id = 'c1'");
    inner.mediaRescanPrepared = false;
    inner.prepareMediaRescan();
    expect(get<Record<string, number | string>>(db, 'SELECT * FROM backfill_progress WHERE channel_id = ?', 'c1')).toMatchObject({
      before_id: '9',
      pages: 1,
      done: 1,
      messages: 9,
    });
  });
});
