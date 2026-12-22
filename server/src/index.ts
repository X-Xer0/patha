import { buildServer } from './api.js';
import { PathaBot } from './bot.js';
import { loadConfig } from './config.js';
import { getMeta, openDb, setMeta } from './db.js';
import { log, setLogLevel } from './log.js';
import { closeOrphanVoiceSessions, enqueueMissingRollups, flushDirty, markDirty } from './rollups.js';
import { createTime } from './time.js';

async function main(): Promise<void> {
  const startedAt = Date.now();
  const config = loadConfig();
  setLogLevel(config.logLevel);
  const time = createTime(config.tz);
  const db = openDb(config.dbPath);

  // Reconcile facts left over from a previous run before accepting traffic.
  const lastHeartbeat = Number(getMeta(db, 'last_heartbeat_at') ?? NaN);
  const orphanCount = closeOrphanVoiceSessions(db, time, Number.isFinite(lastHeartbeat) ? lastHeartbeat : null, startedAt);
  if (orphanCount > 0) log.info('Closed orphaned voice sessions from previous run', { count: orphanCount });
  const missing = enqueueMissingRollups(db);
  if (missing > 0) log.info('Queued missing daily rollups', { days: missing });
  markDirty(db, [time.localDay(startedAt)]);
  flushDirty(db, time, 1000, startedAt);
  setMeta(db, 'last_boot_at', String(startedAt));
  if (!getMeta(db, 'tracking_since') && lastHeartbeat) setMeta(db, 'tracking_since', String(startedAt));

  let invalidate: (() => void) | null = null;
  const bot = new PathaBot({
    db,
    time,
    config,
    onChange: () => invalidate?.(),
  });

  const app = buildServer({ db, time, config, bot, startedAt });
  invalidate = () => {
    try {
      (app as unknown as { patha?: { invalidate: () => void } }).patha?.invalidate();
    } catch {
      /* ignore */
    }
  };

  await app.listen({ port: config.port, host: config.host });
  log.info('Patha server listening', {
    port: config.port,
    host: config.host,
    env: config.nodeEnv,
    tz: config.tz,
    version: config.version,
    dbPath: config.dbPath,
  });

  bot.start();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('Shutting down', { signal });
    const hardStop = setTimeout(() => process.exit(0), 8000);
    hardStop.unref();
    try {
      await bot.stop();
    } catch (err) {
      log.warn('bot stop failed', { error: err });
    }
    try {
      await app.close();
    } catch (err) {
      log.warn('server close failed', { error: err });
    }
    try {
      // Fold any remaining dirty days so the next boot starts clean.
      flushDirty(db, time, 1000);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.close();
    } catch (err) {
      log.warn('db close failed', { error: err });
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    log.error('unhandled rejection', { error: reason instanceof Error ? reason : String(reason) });
  });
  process.on('uncaughtException', (err) => {
    log.error('uncaught exception', { error: err });
  });
}

main().catch((err) => {
  log.error('fatal startup error', { error: err instanceof Error ? err : String(err) });
  process.exit(1);
});
