import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { AppConfig } from './config.js';
import { get, type DB } from './db.js';
import { log } from './log.js';
import { buildDashboard, parseRangeKey } from './queries.js';
import type { TimeHelpers } from './time.js';
import type { ApiErrorBody, DashboardResponse, HealthResponse, LiveInfo, RangeKey } from './types.js';

export interface BotLike {
  start(): void;
  stop(): Promise<void>;
  getLiveInfo(now?: number): LiveInfo;
  getBotInfo(): HealthResponse['bot'];
  backfillActive(): boolean;
}

export interface ServerDeps {
  db: DB;
  time: TimeHelpers;
  config: AppConfig;
  bot: BotLike;
  startedAt?: number;
}

const DEFAULT_RANGE: RangeKey = '30d';
const CORE_TTL_MS = 8_000;

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: https://cdn.discordapp.com",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "connect-src 'self'",
  "script-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/** Tiny in-memory token bucket per client IP (single-instance app). */
class RateLimiter {
  private buckets = new Map<string, { tokens: number; updated: number }>();
  constructor(
    private readonly capacity = 120,
    private readonly refillPerSec = 2,
  ) {}

  take(key: string, now = Date.now()): { ok: boolean; retryAfterSec: number } {
    if (this.buckets.size > 5000) {
      // Opportunistically drop buckets that have fully refilled (idle clients).
      for (const [k, b] of this.buckets) {
        if (now - b.updated > 120_000) this.buckets.delete(k);
      }
    }
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.capacity, updated: now };
      this.buckets.set(key, b);
    }
    const elapsed = Math.max(0, now - b.updated) / 1000;
    b.tokens = Math.min(this.capacity, b.tokens + elapsed * this.refillPerSec);
    b.updated = now;
    if (b.tokens < 1) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / this.refillPerSec)) };
    }
    b.tokens -= 1;
    return { ok: true, retryAfterSec: 0 };
  }
}

function errorBody(code: string, message: string): ApiErrorBody {
  return { error: { code, message } };
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { db, time, config, bot } = deps;
  const startedAt = deps.startedAt ?? Date.now();
  const app = Fastify({
    logger: false,
    trustProxy: config.trustProxy,
    bodyLimit: 16 * 1024,
    routerOptions: { ignoreTrailingSlash: true, maxParamLength: 200 },
  });

  const limiter = new RateLimiter();
  const coreCache = new Map<RangeKey, { at: number; core: Omit<DashboardResponse, 'live' | 'generatedAt'> }>();

  function invalidate(): void {
    coreCache.clear();
  }

  // Reject write methods outright: this service is public, read-only.
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      reply.header('Allow', 'GET, HEAD').code(405).send(errorBody('method_not_allowed', 'This API is read-only.'));
      return reply;
    }
    if (req.url.startsWith('/api/')) {
      const r = limiter.take(req.ip || 'unknown');
      if (!r.ok) {
        reply.header('Retry-After', String(r.retryAfterSec)).code(429).send(errorBody('rate_limited', 'Too many requests. Try again shortly.'));
        return reply;
      }
    }
    return undefined;
  });

  // Security headers on every response (static + API).
  app.addHook('onSend', async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    if (config.nodeEnv === 'production' || req.protocol === 'https') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.url.startsWith('/api/')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  app.get('/api/health', async (_req, reply) => {
    let dbOk = true;
    let counts = { messages: 0, members: 0, lastMessageAt: null as number | null };
    try {
      db.exec('SELECT 1');
      counts = {
        messages: Number(get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM messages WHERE deleted_at IS NULL')?.c ?? 0),
        members: Number(get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM members WHERE is_bot = 0 AND is_current = 1')?.c ?? 0),
        lastMessageAt: get<{ ts: number | null }>(db, 'SELECT MAX(created_at) AS ts FROM messages WHERE deleted_at IS NULL')?.ts ?? null,
      };
    } catch (err) {
      dbOk = false;
      log.error('health check DB failure', { error: err });
    }
    const body: HealthResponse = {
      status: dbOk ? 'ok' : 'degraded',
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      db: dbOk ? 'ok' : 'error',
      time: Date.now(),
      version: config.version,
      bot: bot.getBotInfo(),
      data: counts,
    };
    return reply.code(dbOk ? 200 : 503).send(body);
  });

  app.get('/api/live', async (_req, reply) => {
    return reply.send(bot.getLiveInfo());
  });

  app.get('/api/dashboard', async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    let raw = query.range;
    if (Array.isArray(raw)) raw = raw[0];
    let key: RangeKey | null;
    if (raw === undefined || raw === '') key = DEFAULT_RANGE;
    else key = parseRangeKey(raw);
    if (!key) {
      return reply.code(400).send(errorBody('invalid_range', 'range must be one of: 7d, 30d, 90d, all'));
    }
    const now = Date.now();
    const cached = coreCache.get(key);
    let core: Omit<DashboardResponse, 'live' | 'generatedAt'>;
    if (cached && now - cached.at < CORE_TTL_MS) {
      core = cached.core;
    } else {
      const livePlaceholder = bot.getLiveInfo(now);
      const full = buildDashboard(db, time, key, livePlaceholder, now);
      const { live: _live, generatedAt: _gen, ...rest } = full;
      core = rest;
      coreCache.set(key, { at: now, core });
    }
    const live = bot.getLiveInfo(now);
    const body: DashboardResponse = { ...core, live, generatedAt: now };
    return reply.send(body);
  });

  // Static SPA assets (built by Vite into dist/web).
  const webDir = config.webDistDir;
  const indexFile = path.join(webDir, 'index.html');
  if (fs.existsSync(webDir) && fs.existsSync(indexFile)) {
    app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      wildcard: false,
      index: ['index.html'],
      cacheControl: false,
      etag: true,
      lastModified: true,
      dotfiles: 'deny',
      setHeaders(reply, filePath) {
        const rel = path.relative(webDir, filePath).split(path.sep).join('/');
        if (rel.startsWith('assets/')) {
          // Vite emits content-hashed filenames under /assets.
          reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (rel === 'index.html') {
          reply.header('Cache-Control', 'no-cache');
        } else {
          reply.header('Cache-Control', 'public, max-age=3600');
        }
      },
    });
  } else {
    log.warn('Built web assets not found; serving API only', { webDir });
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.code(404).send(errorBody('not_found', 'Endpoint not found.'));
    }
    const method = req.method;
    if ((method === 'GET' || method === 'HEAD') && fs.existsSync(indexFile)) {
      reply.header('Content-Type', 'text/html; charset=utf-8');
      reply.header('Cache-Control', 'no-cache');
      return reply.send(fs.createReadStream(indexFile));
    }
    return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) log.error('request failed', { url: req.url, error: err });
    else log.debug('client error', { url: req.url, code: err.code });
    const code = status === 400 ? 'bad_request' : status === 404 ? 'not_found' : status === 413 ? 'payload_too_large' : status === 415 ? 'unsupported_media_type' : 'internal_error';
    const message = status === 500 ? 'Something went wrong on the server.' : status === 413 ? 'Request body too large.' : status === 415 ? 'Unsupported media type.' : 'Bad request.';
    return reply.code(status).send(errorBody(code, message));
  });

  app.decorate('patha', { invalidate });
  return app;
}

export function isBackfillRunning(bot: BotLike): boolean {
  return bot.backfillActive();
}
