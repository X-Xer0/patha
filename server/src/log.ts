/** Minimal structured logger with secret redaction. Never logs message content. */

const SECRET_PATTERNS = [
  /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}/g, // Discord bot tokens
  /(Bearer|Bot)\s+[A-Za-z0-9._-]{10,}/gi,
];

export function redact(input: string): string {
  let out = input;
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[redacted]');
  return out;
}

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
let minLevel: number = LEVELS.info;

export function setLogLevel(level: string): void {
  minLevel = LEVELS[(level as Level) in LEVELS ? (level as Level) : 'info'];
}

function emit(level: Level, msg: string, meta?: Record<string, unknown>): void {
  if (LEVELS[level] < minLevel) return;
  const line: Record<string, unknown> = { t: new Date().toISOString(), level, msg };
  if (meta) {
    for (const [k, v] of Object.entries(meta)) {
      if (v === undefined) continue;
      line[k] = typeof v === 'string' ? redact(v) : v instanceof Error ? redact(v.message) : v;
    }
  }
  const text = redact(JSON.stringify(line));
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
}

export const log = {
  debug: (msg: string, meta?: Record<string, unknown>) => emit('debug', msg, meta),
  info: (msg: string, meta?: Record<string, unknown>) => emit('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => emit('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => emit('error', msg, meta),
};
