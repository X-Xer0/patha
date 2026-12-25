import fs from 'node:fs';
import path from 'node:path';
import { parseTriggerSeeds, type TriggerSeed } from './triggers.js';

/** Optional @mention AI responder configuration (off by default). */
export interface AiConfig {
  enabled: boolean;
  geminiApiKey: string;
  geminiModel: string;
  groqApiKey: string;
  groqModel: string;
  serpApiKey: string;
  /** Empty = every channel allowed; otherwise only these channel IDs (threads match their parent). */
  allowedChannelIds: string[];
  /** Global persisted requests per local day. */
  dailyRequestLimit: number;
  /**
   * Global in-memory provider calls admitted per rolling minute (Gemini free tier is 15 RPM).
   * A mention with remembered context spends one call on the context check plus one on the reply.
   */
  minuteRequestLimit: number;
  /** Persisted requests per user per local day. */
  userDailyLimit: number;
  /** Per-user cooldown between accepted requests. */
  userCooldownSec: number;
  /** Per-channel cooldown between accepted requests. */
  channelCooldownSec: number;
  /** Maximum in-flight provider requests across the process. */
  maxConcurrent: number;
  /** Per-request timeout for provider/image calls. */
  timeoutMs: number;
  /** Cap on generated reply tokens (also bounds Discord output length). */
  maxOutputTokens: number;
  /** Monthly SerpApi cap shared by web search and Google Lens; 0 disables SerpApi calls. */
  serpMonthlyLimit: number;
  /** Truncation limit for the user's request text sent to providers. */
  maxInputChars: number;
  /** Maximum bytes for a single downloaded Discord image attachment. */
  maxImageBytes: number;
  /** Remembered messages per user + channel (user mentions + bot replies combined); 0 disables context. */
  contextMessages: number;
  /** How long remembered messages stay usable, in minutes. */
  contextTtlMin: number;
  /** Total character budget for the remembered context sent with a request. */
  contextMaxChars: number;
}

export const DEFAULT_AI_CONFIG: AiConfig = {
  enabled: false,
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  groqApiKey: '',
  groqModel: 'openai/gpt-oss-20b',
  serpApiKey: '',
  allowedChannelIds: [],
  dailyRequestLimit: 400,
  minuteRequestLimit: 15,
  userDailyLimit: 200,
  userCooldownSec: 5,
  channelCooldownSec: 5,
  maxConcurrent: 3,
  timeoutMs: 25000,
  maxOutputTokens: 320,
  serpMonthlyLimit: 200,
  maxInputChars: 6000,
  maxImageBytes: 8_000_000,
  contextMessages: 10,
  contextTtlMin: 15,
  contextMaxChars: 8000,
};

/** Build an AI config with defaults filled in (used by tests and loadConfig). */
export function defaultAiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    ...DEFAULT_AI_CONFIG,
    ...overrides,
    allowedChannelIds: [...(overrides.allowedChannelIds ?? DEFAULT_AI_CONFIG.allowedChannelIds)],
  };
}

export interface AppConfig {
  version: string;
  nodeEnv: string;
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  tz: string;
  guildId: string;
  clientId: string;
  token: string;
  logLevel: string;
  trustProxy: boolean;
  backfillEnabled: boolean;
  backfillMaxPages: number;
  presenceSampleSec: number;
  heartbeatSec: number;
  enablePresence: boolean;
  enableMembers: boolean;
  /** Request Discord's privileged Message Content intent so attachments/embeds/links can be classified. */
  enableMessageContent: boolean;
  /** Audio file played by the /playclip voice command. */
  voiceAudioPath: string;
  /** Optional public dashboard URL shown in bot embeds. */
  dashboardUrl: string;
  /** Optional default triggers seeded once when the triggers table is first populated. */
  defaultTriggers: TriggerSeed[];
  /** Optional @mention AI responder (disabled unless AI_ENABLED and a provider key are set). */
  ai: AiConfig;
  webDistDir: string;
}

function loadEnvFiles(): void {
  const candidates = [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '..', '.env')];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      // Node >= 20.12: loads KEY=VALUE pairs into process.env without overriding existing vars.
      (process as unknown as { loadEnvFile: (p: string) => void }).loadEnvFile(file);
    } catch {
      // Fall back to a minimal parser if loadEnvFile is unavailable.
      const text = fs.readFileSync(file, 'utf8');
      for (const line of text.split(/\r?\n/)) {
        const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
        if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  }
}

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(v);
}

function int(v: string | undefined, fallback: number): number {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function parseChannelIds(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? '').split(',')) {
    const id = part.trim();
    if (!/^\d{1,20}$/.test(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  return defaultAiConfig({
    enabled: bool(env.AI_ENABLED, DEFAULT_AI_CONFIG.enabled),
    geminiApiKey: String(env.GEMINI_API_KEY ?? '').trim(),
    geminiModel: String(env.GEMINI_MODEL ?? '').trim() || DEFAULT_AI_CONFIG.geminiModel,
    groqApiKey: String(env.GROQ_API_KEY ?? '').trim(),
    groqModel: String(env.GROQ_MODEL ?? '').trim() || DEFAULT_AI_CONFIG.groqModel,
    serpApiKey: String(env.SERPAPI_KEY ?? '').trim(),
    allowedChannelIds: parseChannelIds(env.AI_ALLOWED_CHANNEL_IDS),
    dailyRequestLimit: clamp(int(env.AI_DAILY_REQUEST_LIMIT, DEFAULT_AI_CONFIG.dailyRequestLimit), 1, 400),
    minuteRequestLimit: clamp(int(env.AI_MINUTE_REQUEST_LIMIT, DEFAULT_AI_CONFIG.minuteRequestLimit), 1, 60),
    userDailyLimit: clamp(int(env.AI_USER_DAILY_LIMIT, DEFAULT_AI_CONFIG.userDailyLimit), 1, 200),
    userCooldownSec: clamp(int(env.AI_USER_COOLDOWN_SEC, DEFAULT_AI_CONFIG.userCooldownSec), 0, 300),
    channelCooldownSec: clamp(int(env.AI_CHANNEL_COOLDOWN_SEC, DEFAULT_AI_CONFIG.channelCooldownSec), 0, 300),
    maxConcurrent: clamp(int(env.AI_MAX_CONCURRENT, DEFAULT_AI_CONFIG.maxConcurrent), 1, 4),
    timeoutMs: clamp(int(env.AI_TIMEOUT_MS, DEFAULT_AI_CONFIG.timeoutMs), 5000, 60000),
    maxOutputTokens: clamp(int(env.AI_MAX_OUTPUT_TOKENS, DEFAULT_AI_CONFIG.maxOutputTokens), 64, 400),
    serpMonthlyLimit: clamp(int(env.AI_SERP_MONTHLY_LIMIT, DEFAULT_AI_CONFIG.serpMonthlyLimit), 0, 1000),
    maxInputChars: clamp(int(env.AI_MAX_INPUT_CHARS, DEFAULT_AI_CONFIG.maxInputChars), 500, 8000),
    maxImageBytes: clamp(int(env.AI_MAX_IMAGE_BYTES, DEFAULT_AI_CONFIG.maxImageBytes), 100_000, 10_000_000),
    contextMessages: clamp(int(env.AI_CONTEXT_MESSAGES, DEFAULT_AI_CONFIG.contextMessages), 0, 40),
    contextTtlMin: clamp(int(env.AI_CONTEXT_TTL_MIN, DEFAULT_AI_CONFIG.contextTtlMin), 1, 1440),
    contextMaxChars: clamp(int(env.AI_CONTEXT_MAX_CHARS, DEFAULT_AI_CONFIG.contextMaxChars), 1000, 40_000),
  });
}

function readVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (env === process.env) loadEnvFiles();
  const nodeEnv = env.NODE_ENV || 'development';
  const dataDir = env.DATA_DIR || path.resolve(process.cwd(), 'data');
  const tz = env.REPORT_TZ || 'Asia/Kolkata';
  const bundledVoiceAudio = path.resolve(process.cwd(), 'assets', 'Standard_recording_1.mp3');
  const voiceAudioPath = (env.VOICE_AUDIO_PATH || '').trim() || bundledVoiceAudio;
  return {
    version: readVersion(),
    nodeEnv,
    port: int(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    dataDir,
    dbPath: env.DATABASE_PATH || path.join(dataDir, 'patha.sqlite'),
    tz,
    guildId: (env.DISCORD_GUILD_ID || '').trim(),
    clientId: (env.DISCORD_CLIENT_ID || '').trim(),
    token: (env.DISCORD_BOT_TOKEN || '').trim(),
    logLevel: env.LOG_LEVEL || 'info',
    trustProxy: bool(env.TRUST_PROXY, nodeEnv === 'production'),
    backfillEnabled: bool(env.BACKFILL_ENABLED, true),
    backfillMaxPages: int(env.BACKFILL_MAX_PAGES, 0), // 0 = unlimited (full history)
    presenceSampleSec: Math.max(30, int(env.PRESENCE_SAMPLE_SEC, 300)),
    heartbeatSec: Math.max(5, int(env.HEARTBEAT_SEC, 15)),
    enablePresence: bool(env.ENABLE_PRESENCE, true),
    enableMembers: bool(env.ENABLE_MEMBERS, true),
    enableMessageContent: bool(env.ENABLE_MESSAGE_CONTENT, true),
    voiceAudioPath,
    dashboardUrl: (env.DASHBOARD_URL || '').trim(),
    defaultTriggers: parseTriggerSeeds(env.DEFAULT_TRIGGERS_JSON),
    ai: loadAiConfig(env),
    webDistDir: env.WEB_DIST_DIR || path.resolve(process.cwd(), 'dist', 'web'),
  };
}
