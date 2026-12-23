import fs from 'node:fs';
import path from 'node:path';
import { parseTriggerSeeds, type TriggerSeed } from './triggers.js';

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
    webDistDir: env.WEB_DIST_DIR || path.resolve(process.cwd(), 'dist', 'web'),
  };
}
