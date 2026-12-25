import { GatewayIntentBits } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGatewayIntents, PathaBot } from '../server/src/bot.js';
import { defaultAiConfig, type AppConfig } from '../server/src/config.js';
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
    ai: defaultAiConfig(),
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

function setup(
  overrides: Partial<AppConfig> = {},
  fetchImpl?: typeof fetch,
): { db: DB; bot: PathaBot; inner: BotInternals } {
  db = openDb(':memory:');
  const bot = new PathaBot({ db, time, config: makeConfig(overrides), fetchImpl });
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

describe('AI mention responder', () => {
  const BOT_ID = '200000000000000001';
  const IMAGE_URL = 'https://cdn.discordapp.com/attachments/1/2/shot.png?ex=1';

  function geminiReply(text: string, sources: string[] = []): Response {
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text }] },
            groundingMetadata: { groundingChunks: sources.map((uri) => ({ web: { uri } })) },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }

  function aiOverrides(overrides: Partial<AppConfig['ai']> = {}): Partial<AppConfig> {
    return {
      clientId: BOT_ID,
      ai: defaultAiConfig({
        enabled: true,
        geminiApiKey: 'test-key',
        userCooldownSec: 0,
        channelCooldownSec: 0,
        ...overrides,
      }),
    };
  }

  function fakeMessage(sent: Array<Record<string, unknown>>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'm-ai-1',
      guildId: '100000000000000001',
      channelId: 'c1',
      content: `<@${BOT_ID}> Is this true?`,
      author: { id: 'u1', bot: false, username: 'alice' },
      webhookId: null,
      attachments: new Map(),
      embeds: [],
      stickers: new Map(),
      mentions: { users: new Map() },
      reference: null,
      channel: {
        id: 'c1',
        type: 0,
        name: 'general',
        send: vi.fn(async (payload: Record<string, unknown>) => {
          sent.push(payload);
          return payload;
        }),
      },
      createdTimestamp: NOW,
      type: 0,
      ...overrides,
    };
  }

  function onMessageCreate(bot: PathaBot, message: Record<string, unknown>): void {
    (bot as unknown as { onMessageCreate(m: unknown): void }).onMessageCreate(message);
  }

  it('replies to a mention with Gemini, including fetched reply context and image attachments', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let body: Record<string, unknown> | null = null;
      if (typeof init?.body === 'string') body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ url, body });
      if (url === IMAGE_URL) {
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return geminiReply('FALSE. That claim is malformed bait.', ['https://source.example/fact']);
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const { bot } = setup(aiOverrides(), fetchImpl);

    const referenced = {
      id: 'ref1',
      content: 'Original claim from a replied message',
      author: { username: 'bob' },
      attachments: new Map([['a1', { url: IMAGE_URL, contentType: 'image/png', size: 3, name: 'shot.png' }]]),
    };
    const fetchReference = vi.fn(async () => referenced);
    const message = fakeMessage(sent, {
      reference: { messageId: 'ref1' },
      referencedMessage: null,
      fetchReference,
    });

    onMessageCreate(bot, message);
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    expect(fetchReference).toHaveBeenCalledTimes(1);
    expect(sent[0]).toMatchObject({ allowedMentions: { parse: [] } });
    expect(String(sent[0]!.content)).toContain('FALSE. That claim is malformed bait.');
    expect(String(sent[0]!.content)).toContain('<https://source.example/fact>');

    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(IMAGE_URL);
    const gemini = calls[1]!;
    expect(gemini.url).toContain('/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(JSON.stringify(gemini.body)).toContain('Original claim from a replied message');
    expect(JSON.stringify(gemini.body)).toContain('inline_data');
    expect(JSON.stringify(gemini.body)).toContain('"thinkingLevel":"minimal"');
    expect(JSON.stringify(gemini.body)).not.toContain('google_search');
  });

  it('remembers a user exchange and includes it only when the context check flags a follow-up', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ url, body });
      if (!url.includes('generativelanguage.googleapis.com')) throw new Error(`unexpected fetch ${url}`);
      const serialized = JSON.stringify(body ?? {});
      if (serialized.includes('routing classifier')) {
        // The classifier sees earlier turns too, so key off the current message text.
        return geminiReply(serialized.includes('what is 2 + 2') ? '{"use_context":false}' : '{"use_context":true}');
      }
      if (serialized.includes('Earlier conversation with this user')) return geminiReply('Follow-up answer.');
      if (serialized.includes('what is 2 + 2')) return geminiReply('Four.');
      return geminiReply('Mangoes are tropical fruit.');
    }) as unknown as typeof fetch;
    const { bot } = setup(aiOverrides(), fetchImpl);
    const base = { channelId: 'ctx1', author: { id: 'u1', bot: false, username: 'alice' } };

    onMessageCreate(
      bot,
      fakeMessage(sent, { ...base, id: 'ctx-m1', content: `<@${BOT_ID}> tell me about mangoes` }),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(String(sent[0]!.content)).toContain('Mangoes are tropical fruit.');
    expect(calls).toHaveLength(1);

    // Follow-up in the same channel by the same user: classifier says yes, so history is sent.
    onMessageCreate(bot, fakeMessage(sent, { ...base, id: 'ctx-m2', content: `<@${BOT_ID}> why is that?` }));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(String(sent[1]!.content)).toContain('Follow-up answer.');
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(calls[1]!.body)).toContain('routing classifier');
    const followUpPrompt = JSON.stringify(calls[2]!.body);
    expect(followUpPrompt).toContain('Earlier conversation with this user');
    expect(followUpPrompt).toContain('tell me about mangoes');
    expect(followUpPrompt).toContain('Mangoes are tropical fruit.');
    expect(followUpPrompt).toContain('why is that?');

    // Fresh question: classifier says no, so the main prompt must not contain the old exchange.
    onMessageCreate(bot, fakeMessage(sent, { ...base, id: 'ctx-m3', content: `<@${BOT_ID}> what is 2 + 2?` }));
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(String(sent[2]!.content)).toContain('Four.');
    expect(calls).toHaveLength(5);
    expect(JSON.stringify(calls[3]!.body)).toContain('routing classifier');
    const freshPrompt = JSON.stringify(calls[4]!.body);
    expect(freshPrompt).not.toContain('Earlier conversation with this user');
    expect(freshPrompt).not.toContain('Mangoes are tropical fruit.');
  });

  it('clears remembered context on an explicit forget mention without calling providers', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const providerUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      providerUrls.push(url);
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      const serialized = JSON.stringify(body ?? {});
      if (serialized.includes('routing classifier')) return geminiReply('{"use_context":true}');
      return geminiReply(serialized.includes('Earlier conversation') ? 'Context answer.' : 'Fresh answer after reset.');
    }) as unknown as typeof fetch;
    const { bot } = setup(aiOverrides(), fetchImpl);
    const base = { channelId: 'ctx2', author: { id: 'u2', bot: false, username: 'bob' } };

    onMessageCreate(bot, fakeMessage(sent, { ...base, id: 'f-m1', content: `<@${BOT_ID}> remember the word pineapple` }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(providerUrls).toHaveLength(1);

    onMessageCreate(bot, fakeMessage(sent, { ...base, id: 'f-m2', content: `<@${BOT_ID}> forget` }));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(String(sent[1]!.content)).toBe('Context cleared. Fresh start.');
    expect(providerUrls).toHaveLength(1);

    // With memory cleared, the next mention skips the context check and gets no history.
    onMessageCreate(bot, fakeMessage(sent, { ...base, id: 'f-m3', content: `<@${BOT_ID}> what was the word?` }));
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(String(sent[2]!.content)).toContain('Fresh answer after reset.');
    expect(providerUrls).toHaveLength(2);
  });

  it('ignores empty mentions, other users mentions, bots and non-mentions', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async () => {
      throw new Error('should not fetch');
    }) as unknown as typeof fetch;
    const { bot } = setup(aiOverrides(), fetchImpl);

    const messages = [
      fakeMessage(sent, { id: 'm1', content: `<@${BOT_ID}>   ` }),
      fakeMessage(sent, { id: 'm2', content: `<@${BOT_ID}> hello`, author: { id: 'u2', bot: true } }),
      fakeMessage(sent, { id: 'm3', content: '<@999999999999999999> hello' }),
      fakeMessage(sent, { id: 'm4', content: 'hello without a mention' }),
      fakeMessage(sent, { id: 'm5', content: `<@${BOT_ID}> hello`, webhookId: 'wh1' }),
    ];
    for (const message of messages) onMessageCreate(bot, message);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it('sends the user daily-limit notice once and stays silent afterwards', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async () =>
      geminiReply('Fine, one answer for you.'),
    ) as unknown as typeof fetch;
    const { bot } = setup(aiOverrides({ dailyRequestLimit: 2, userDailyLimit: 1 }), fetchImpl);

    onMessageCreate(bot, fakeMessage(sent, { id: 'm1', channelId: 'c1', author: { id: 'u1', bot: false, username: 'a' } }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(String(sent[0]!.content)).toContain('Fine, one answer for you.');

    // Same user hits the per-user daily cap: one public notice.
    onMessageCreate(bot, fakeMessage(sent, { id: 'm2', channelId: 'c2', author: { id: 'u1', bot: false, username: 'a' } }));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(String(sent[1]!.content)).toMatch(/questions for today/i);

    // A second capped request stays silent instead of spamming the channel.
    onMessageCreate(bot, fakeMessage(sent, { id: 'm3', channelId: 'c3', author: { id: 'u1', bot: false, username: 'a' } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
