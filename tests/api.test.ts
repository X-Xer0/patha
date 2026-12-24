import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BotLike } from '../server/src/api.js';
import { defaultAiConfig, type AppConfig } from '../server/src/config.js';
import { openDb, run, upsertChannel, upsertMember, type DB } from '../server/src/db.js';
import { setLogLevel } from '../server/src/log.js';
import { flushDirty, markDirty } from '../server/src/rollups.js';
import { createTime, type TimeHelpers } from '../server/src/time.js';
import type { LiveInfo } from '../server/src/types.js';

const TZ = 'Asia/Kolkata';
const time: TimeHelpers = createTime(TZ);

const live: LiveInfo = {
  ts: 0,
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
  online: { online: 1, idle: 2, dnd: 0, offline: 10, total: 13 },
  membersOnline: [],
  voiceChannels: [],
  inVoice: 0,
  messagesLast5m: 0,
  messagesPerMinute5: 0,
  messagesLastHour: 0,
  lastMessageAt: null,
  hasLive: false,
};

const bot: BotLike = {
  start() {},
  async stop() {},
  getLiveInfo: () => ({ ...live, ts: Date.now() }),
  getBotInfo: () => live.bot,
  backfillActive: () => false,
};

let webDir: string;
let db: DB;
let app: FastifyInstance;

function makeConfig(webDistDir: string): AppConfig {
  return {
    version: 'test',
    nodeEnv: 'production',
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    dbPath: ':memory:',
    tz: TZ,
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
    webDistDir,
  };
}

beforeAll(() => {
  setLogLevel('error');
  webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patha-web-'));
  fs.mkdirSync(path.join(webDir, 'assets'));
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>Patha test</title><div id="root"></div>');
  fs.writeFileSync(path.join(webDir, 'assets', 'app-abc123.js'), 'console.log("test");');

  db = openDb(':memory:');
  const now = Date.now();
  const today = time.localDay(now);
  run(
    db,
    `INSERT INTO guild (id, name, icon, description, created_at, member_count, boost_tier, boost_count, updated_at)
     VALUES ('100000000000000001', 'Test Guild', NULL, NULL, ?, 1, 0, 0, ?)`,
    Date.UTC(2021, 0, 30),
    now,
  );
  upsertChannel(db, { id: 'c1', type: 0, name: 'general', parentId: null, position: 0 }, now);
  upsertMember(db, { id: '1', username: 'alice', globalName: 'Alice', displayName: 'Alice', avatar: null, isBot: false, joinedAt: now - 86_400_000 }, now);
  run(
    db,
    `INSERT INTO messages (id, channel_id, author_id, author_is_bot, is_webhook, type, bucket, created_at, local_day, hour, dow, source)
     VALUES ('m1', 'c1', '1', 0, 0, 0, 'text', ?, ?, ?, ?, 'test')`,
    now - 60_000,
    today,
    time.localHour(now - 60_000),
    time.localDow(now - 60_000),
  );
  markDirty(db, [today], now);
  flushDirty(db, time, 10, now);

  app = buildServer({ db, time, config: makeConfig(webDir), bot, startedAt: now - 5000 });
});

afterAll(async () => {
  await app.close();
  db.close();
  fs.rmSync(webDir, { recursive: true, force: true });
});

describe('read-only API', () => {
  it('serves health', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ status: 'ok', db: 'ok', version: 'test' });
    expect(body.data.members).toBe(1);
    expect(body.bot.configured).toBe(false);
  });

  it('defaults the dashboard to 30 days', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/dashboard' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.range.key).toBe('30d');
    expect(body.range.days).toBe(30);
    expect(body.hasData).toBe(true);
    expect(body.overview.messages.current).toBe(1);
    expect(body.guild.id).toBe('100000000000000001');
    expect(body.timezone).toBe(TZ);
    expect(typeof body.generatedAt).toBe('number');
  });

  it('accepts every documented range and the first repeated value', async () => {
    for (const range of ['7d', '30d', '90d', 'all']) {
      const res = await app.inject({ method: 'GET', url: `/api/dashboard?range=${range}` });
      expect(res.statusCode).toBe(200);
      expect(res.json().range.key).toBe(range);
    }
    const repeated = await app.inject({ method: 'GET', url: '/api/dashboard?range=7d&range=90d' });
    expect(repeated.json().range.key).toBe('7d');
    const empty = await app.inject({ method: 'GET', url: '/api/dashboard?range=' });
    expect(empty.json().range.key).toBe('30d');
  });

  it('rejects invalid ranges with a 400', async () => {
    for (const range of ['14d', '30', 'ALL', '90d%20']) {
      const res = await app.inject({ method: 'GET', url: `/api/dashboard?range=${range}` });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('invalid_range');
    }
  });

  it('returns live state', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/live' });
    expect(res.statusCode).toBe(200);
    expect(res.json().online.total).toBe(13);
    expect(res.json().hasLive).toBe(false);
  });

  it('refuses write methods', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await app.inject({ method, url: '/api/dashboard' });
      expect(res.statusCode).toBe(405);
      expect(res.headers.allow).toBe('GET, HEAD');
      expect(res.json().error.code).toBe('method_not_allowed');
    }
  });

  it('answers HEAD requests without a body', async () => {
    const res = await app.inject({ method: 'HEAD', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
  });

  it('returns JSON 404s for unknown API routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/not-a-route' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
  });
});

describe('security headers', () => {
  it('sets headers and no-store on API responses', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/dashboard?range=7d' });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).toContain("img-src 'self' data: https://cdn.discordapp.com");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
  });

  it('serves the SPA shell with no-cache and hashed assets as immutable', async () => {
    const home = await app.inject({ method: 'GET', url: '/' });
    expect(home.statusCode).toBe(200);
    expect(home.body).toContain('Patha test');
    expect(home.headers['cache-control']).toBe('no-cache');

    const asset = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('falls back to the SPA shell for client routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/some/client/route' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Patha test');
  });
});

describe('rate limiting', () => {
  it('caps bursts and reports Retry-After', async () => {
    const burstApp = buildServer({ db, time, config: makeConfig(webDir), bot });
    try {
      let last = await burstApp.inject({ method: 'GET', url: '/api/live' });
      for (let i = 1; i <= 120; i++) {
        last = await burstApp.inject({ method: 'GET', url: '/api/live' });
        if (last.statusCode === 429) break;
      }
      expect(last.statusCode).toBe(429);
      expect(last.json().error.code).toBe('rate_limited');
      expect(Number(last.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    } finally {
      await burstApp.close();
    }
  });
});
