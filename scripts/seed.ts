/**
 * Deterministic demo seed for local development and screenshots.
 *
 * Writes realistic raw metadata rows (messages, reactions, voice sessions, members, joins/leaves)
 * into a throwaway SQLite database and then runs the real rollup pipeline so the dashboard can be
 * reviewed end to end without a Discord token.
 *
 * Usage:  SEED_DIR=./data-seed npm run seed
 * Never point this at a production database: it deletes any existing database in SEED_DIR.
 */
import fs from 'node:fs';
import path from 'node:path';
import { messageBucket } from '../server/src/classify.js';
import { openDb, run, setMeta, tx, type DB } from '../server/src/db.js';
import { flushDirty, markDirty } from '../server/src/rollups.js';
import { createTime, type TimeHelpers } from '../server/src/time.js';

// ---------------------------------------------------------------------------
// Deterministic RNG
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x51a7c0de);
const rand = () => rng();
const randInt = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];

function pickWeighted<T>(items: T[], weights: number[]): T {
  let total = 0;
  for (const w of weights) total += w;
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

/** Split an integer total across weights, preserving the exact total (largest remainder). */
function splitInts(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map((x) => Math.floor(x));
  let rem = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => ({ i, f: x - Math.floor(x) })).sort((a, b) => b.f - a.f);
  let k = 0;
  while (rem > 0 && order.length > 0) {
    out[order[k % order.length].i]++;
    rem--;
    k++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TZ = 'Asia/Kolkata';
const GUILD_ID = '804937561101172766';
const GUILD_NAME = 'Patha Zone';
const GUILD_ICON = 'aa12df433b650e3d0883e14b7c3afc60';

const HUMAN_NAMES = [
  'Arjun', 'Meera', 'Kabir', 'Ishaan', 'Ananya', 'Riya', 'Aditya', 'Sara', 'Nikhil', 'Diya',
  'Vivaan', 'Kiara', 'Rohan', 'Tara', 'Dev', 'Zoya', 'Aryan', 'Naina', 'Kunal', 'Ishita',
  'Yash', 'Pooja', 'Manav', 'Sneha', 'Rahul', 'Aisha', 'Varun', 'Neha', 'Karan', 'Nidhi',
  'Sameer', 'Priya', 'Aakash', 'Simran', 'Harsh', 'Divya', 'Om', 'Kavya', 'Gaurav', 'Ritika',
  'Sahil', 'Muskan', 'Dhruv', 'Anjali', 'Rohit', 'Payal', 'Aman', 'Bhavya',
];
const FORMER_NAMES = ['Tanya', 'Vikram', 'Farhan'];
const BOT_NAMES = ['Patha', 'Badge', 'Dank Memer'];
const ALL_HUMAN_NAMES = [...HUMAN_NAMES, ...FORMER_NAMES];

const HUMAN_COUNT = HUMAN_NAMES.length; // 48 current members
const TOTAL_HUMANS = ALL_HUMAN_NAMES.length; // 51 including 3 former members

const idFor = (i: number) => (300000000000000000n + BigInt(i + 1) * 1000n + 7n).toString();
const botIdFor = (i: number) => (400000000000000000n + BigInt(i + 1) * 1000n + 3n).toString();

const CATS = [
  { id: '806160060996780100', name: 'Chat' },
  { id: '806160060996780101', name: 'Media' },
  { id: '806160060996780102', name: 'Info' },
  { id: '806160060996780103', name: 'Voice' },
];

const TEXT_CHANNELS = [
  { id: '806160060996780052', name: 'chill-chat', cat: CATS[0].id, weight: 0.44 },
  { id: '806160060996780053', name: 'memes', cat: CATS[1].id, weight: 0.2 },
  { id: '806160060996780055', name: 'youthoob', cat: CATS[1].id, weight: 0.07 },
  { id: '806160060996780056', name: 'dank-memer', cat: CATS[1].id, weight: 0.08 },
  { id: '806160060996780054', name: 'music', cat: CATS[1].id, weight: 0.085 },
  { id: '806160060996780057', name: 'sky', cat: CATS[0].id, weight: 0.06 },
  { id: '806160060996780058', name: 'afafaw', cat: CATS[0].id, weight: 0.05 },
  { id: '806160060996780059', name: 'rules', cat: CATS[2].id, weight: 0.015 },
];

const VOICE_CHANNELS = [
  { id: '806160060996780060', name: 'Lounge', weight: 0.55 },
  { id: '806160060996780061', name: 'Music', weight: 0.22 },
  { id: '806160060996780062', name: 'Study', weight: 0.13 },
  { id: '806160060996780063', name: 'Gaming', weight: 0.1 },
];

// Monday-first weekday multipliers (0 = Mon ... 6 = Sun)
const DOW_WEIGHT = [0.78, 0.8, 0.85, 0.88, 1.05, 1.55, 1.15];

// Hour-of-day weights in IST (evening/night peak)
const HOUR_WEIGHT = [
  7, 4, 2, 1, 0.5, 0.4, 0.5, 1, 1.5, 2, 2.5, 3,
  4, 4.5, 4, 3.5, 3.5, 4, 4.5, 5, 6, 8, 9, 8,
];

// Last-7-days human message targets, oldest → today (Tue … Mon, peak Saturday)
const LAST7_COUNTS = [92, 96, 108, 132, 412, 168, 126]; // sum 1,134
const LAST7_VOICE = [9600, 8400, 7200, 8400, 15600, 11400, 6000]; // sum 66,600 s

const TARGET_7D_MSGS = 1134;
const TARGET_30D_MSGS = 3218;
const TARGET_PREV30D_MSGS = 2727; // 3218 is +18.0% vs 2727
const TARGET_30D_REACTIONS = 1842;
const TARGET_7D_REACTIONS = 498;
const TARGET_PREV30D_REACTIONS = 1561;
const TARGET_30D_VOICE = 221040; // 61h 24m
const TARGET_7D_VOICE = 66600; // 18h 30m
const TARGET_PREV30D_VOICE = 192209;
const TARGET_30D_BOTS = 423;
const TARGET_30D_WEBHOOKS = 152;
const OLD_DAYS = 200;

const BIG_EMOJIS: [string, number][] = [
  ['😂', 412],
  ['🔥', 288],
  ['💀', 244],
  ['❤️', 180],
  ['👍', 142],
  ['😭', 116],
  ['👀', 98],
  ['🥰', 84],
  ['🤣', 52],
  ['🎉', 44],
  ['✨', 36],
  ['💯', 30],
  ['🙏', 26],
  ['👏', 22],
  ['😮', 20],
  ['😎', 18],
  ['🤔', 16],
  ['🤡', 14],
]; // sum 1,842

// ---------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------

const time: TimeHelpers = createTime(TZ);
const now = Date.now();
const today = time.localDay(now);
const todayStart = time.dayStartMs(today);

function dayStart(offset: number): number {
  return todayStart + offset * 86_400_000;
}
function dayStr(offset: number): string {
  return time.addDays(today, offset);
}
function weekdayWeight(offset: number): number {
  return DOW_WEIGHT[time.localDow(dayStart(offset))];
}

// ---------------------------------------------------------------------------
// Member roster
// ---------------------------------------------------------------------------

interface Member {
  index: number;
  id: string;
  name: string;
  joinedOffset: number; // day offset (negative) relative to today
  leftOffset: number | null;
  joinedAt: number;
  leftAt: number | null;
  isBot: boolean;
  current: boolean;
  username: string;
}

function tsAtOffsetDay(offset: number, hourIST: number, min = 0, sec = 0): number {
  return dayStart(offset) + hourIST * 3_600_000 + min * 60_000 + sec * 1000;
}

function monthsAgoTs(months: number, jitterDays = 0): number {
  return now - months * 30.44 * 86_400_000 - jitterDays * 86_400_000;
}

const recentJoinOffsets: Record<number, number> = { 16: -25, 17: -21, 18: -13, 19: -8, 20: -3 };
const recentJoinHours: Record<number, number> = { 16: 19, 17: 21, 18: 18, 19: 20, 20: 17 };

const humans: Member[] = [];
for (let i = 0; i < TOTAL_HUMANS; i++) {
  let joinedAt: number;
  let leftOffset: number | null = null;
  let leftAt: number | null = null;

  if (i <= 15) {
    const start = Date.UTC(2021, 0, 30);
    const end = Date.UTC(2024, 11, 31);
    joinedAt = start + rand() * (end - start);
  } else if (i <= 20) {
    joinedAt = tsAtOffsetDay(recentJoinOffsets[i], recentJoinHours[i], randInt(5, 50), randInt(0, 59));
  } else if (i < HUMAN_COUNT) {
    const start = Date.UTC(2025, 1, 1);
    const end = dayStart(-40);
    joinedAt = start + rand() * (end - start);
  } else if (i === 48) {
    joinedAt = monthsAgoTs(48, 20);
    leftOffset = -17;
    leftAt = tsAtOffsetDay(-17, 19, 42, 0);
  } else if (i === 49) {
    joinedAt = monthsAgoTs(55, 5);
    leftOffset = -95;
    leftAt = tsAtOffsetDay(-95, 21, 15, 0);
  } else {
    joinedAt = monthsAgoTs(30, 10);
    leftOffset = -150;
    leftAt = tsAtOffsetDay(-150, 20, 5, 0);
  }

  const joinedOffset = Math.round((joinedAt - todayStart) / 86_400_000);
  const name = ALL_HUMAN_NAMES[i];
  humans.push({
    index: i,
    id: idFor(i),
    name,
    joinedOffset,
    leftOffset,
    joinedAt,
    leftAt,
    isBot: false,
    current: i < HUMAN_COUNT,
    username: name.toLowerCase(),
  });
}

const bots: Member[] = BOT_NAMES.map((name, i) => ({
  index: 200 + i,
  id: botIdFor(i),
  name,
  joinedOffset: -1500 + i * 120,
  leftOffset: null,
  joinedAt: Date.UTC(2021, 2, 1) + i * 60 * 86_400_000,
  leftAt: null,
  isBot: true,
  current: true,
  username: name.toLowerCase().replace(/\s+/g, '_'),
}));

/**
 * Audience pool for a day offset. Membership on a day requires having joined on an earlier day
 * and not having left yet. Pools are arranged so that exactly 21 members are active in the last
 * 7 days (0..20), 27 in the last 30 days (0..26), and a broader set contributes to older history.
 */
function poolForDay(dayOffset: number): number[] {
  let candidates: number[];
  if (dayOffset >= -6) {
    candidates = Array.from({ length: 21 }, (_, i) => i);
  } else if (dayOffset >= -29) {
    candidates = Array.from({ length: 27 }, (_, i) => i);
  } else if (dayOffset >= -59) {
    candidates = [...Array.from({ length: 32 }, (_, i) => i), 48];
  } else {
    candidates = Array.from({ length: TOTAL_HUMANS }, (_, i) => i);
  }
  return candidates.filter((i) => humans[i].joinedOffset < dayOffset && (humans[i].leftOffset === null || dayOffset < humans[i].leftOffset));
}

function authorWeight(index: number): number {
  // Long-tail participation: earliest members are most active.
  return 1 / Math.pow(index + 2.2, 0.82);
}

function pickAuthor(dayOffset: number): number {
  const pool = poolForDay(dayOffset);
  return pickWeighted(pool, pool.map((i) => authorWeight(i)));
}

// ---------------------------------------------------------------------------
// Message generation
// ---------------------------------------------------------------------------

interface Stmts {
  insMessage: ReturnType<DB['prepare']>;
  insReaction: ReturnType<DB['prepare']>;
  insVoice: ReturnType<DB['prepare']>;
  insMemberEvent: ReturnType<DB['prepare']>;
  updMessageAuthor: ReturnType<DB['prepare']>;
}

interface MsgRef {
  id: string;
  channelId: string;
  authorId: string;
  authorIndex: number;
  createdAt: number;
  localDay: string;
  offset: number;
}

let snowflakeCounter = 1n;
function nextMessageId(ts: number): string {
  const base = BigInt(Math.max(0, ts - 1420070400000)) << 22n;
  snowflakeCounter++;
  return (base + snowflakeCounter).toString();
}

const msgRefs: MsgRef[] = [];

function insertHumanMessage(
  stmts: Stmts,
  authorIdx: number,
  offset: number,
  channel: { id: string },
  ts: number,
  opts: { deleted?: boolean } = {},
): MsgRef {
  const author = humans[authorIdx];
  const hour = time.localHour(ts);
  const localDay = time.localDay(ts);
  const dow = time.localDow(ts);

  // Bucket mix: 3% commands, ~27% replies, 2% system, ~10% attachments, ~8% embeds,
  // ~10% bare links, ~3% stickers, rest text. Attachments and embeds carry media kind counts.
  const r = rand();
  let type = 0;
  let hasReply = 0;
  let hasAttachment = 0;
  let hasEmbed = 0;
  let hasLink = 0;
  let attachmentCount = 0;
  let imageCount = 0;
  let videoCount = 0;
  let gifCount = 0;
  let audioCount = 0;
  let fileCount = 0;
  let stickerCount = 0;
  let embedCount = 0;
  let linkCount = 0;
  if (r < 0.03) {
    type = 20; // CHAT_INPUT_COMMAND
  } else if (r < 0.3) {
    type = 19; // REPLY
    hasReply = 1;
  } else if (r < 0.32) {
    type = 7; // system message (e.g. pin notice)
  } else {
    const m = rand();
    if (m < 0.045) {
      attachmentCount = 1;
      imageCount = 1;
    } else if (m < 0.0625) {
      attachmentCount = 1;
      videoCount = 1;
    } else if (m < 0.075) {
      attachmentCount = 1;
      gifCount = 1;
    } else if (m < 0.085) {
      attachmentCount = 1;
      audioCount = 1;
    } else if (m < 0.105) {
      attachmentCount = 1;
      fileCount = 1;
    } else if (m < 0.13) {
      attachmentCount = 2;
      imageCount = 1;
      fileCount = 1;
    } else if (m < 0.21) {
      // A link that Discord unfurls into an embed, sometimes with image/GIF/video media.
      linkCount = 1;
      embedCount = 1;
      const mediaRoll = rand();
      if (mediaRoll < 0.3) imageCount = 1;
      else if (mediaRoll < 0.5) gifCount = 1;
      else if (mediaRoll < 0.65) videoCount = 1;
    } else if (m < 0.31) {
      linkCount = 1;
    } else if (m < 0.34) {
      stickerCount = 1;
    }
    hasAttachment = attachmentCount > 0 ? 1 : 0;
    hasEmbed = embedCount > 0 ? 1 : 0;
    hasLink = linkCount > 0 ? 1 : 0;
  }
  const bucket = messageBucket(type, hasReply === 1, hasAttachment === 1, hasEmbed === 1, hasLink === 1, stickerCount > 0);
  const editedTs = rand() < 0.06 ? Math.min(now, ts + randInt(30, 900) * 1000) : null;
  const deletedAt = opts.deleted ? Math.min(now, ts + randInt(20, 600) * 1000) : null;
  const id = nextMessageId(ts);

  stmts.insMessage.run(
    id,
    channel.id,
    author.id,
    0,
    0,
    type,
    bucket,
    ts,
    localDay,
    hour,
    dow,
    hasReply,
    null,
    hasAttachment,
    hasEmbed,
    hasLink,
    attachmentCount,
    imageCount,
    videoCount,
    gifCount,
    audioCount,
    fileCount,
    stickerCount,
    embedCount,
    linkCount,
    editedTs,
    deletedAt,
    'seed',
  );

  const ref: MsgRef = { id, channelId: channel.id, authorId: author.id, authorIndex: authorIdx, createdAt: ts, localDay, offset };
  if (deletedAt === null) msgRefs.push(ref);
  return ref;
}

function randomTimestampForDay(offset: number): number {
  const hour = pickWeighted(
    Array.from({ length: 24 }, (_, h) => h),
    HOUR_WEIGHT,
  );
  const ts = dayStart(offset) + hour * 3_600_000 + randInt(0, 59) * 60_000 + randInt(0, 59) * 1000;
  const dayEnd = dayStart(offset) + 86_400_000 - 1000;
  const maxTs = offset === 0 ? now - 30_000 : dayEnd;
  if (ts <= maxTs) return ts;
  // Fold into the elapsed part of the day (handles seeding early in the IST day).
  const minTs = dayStart(offset) + 6 * 3_600_000;
  const span = Math.max(1000, maxTs - minTs);
  return minTs + ((ts - dayStart(offset)) % span);
}

const channelWeights = TEXT_CHANNELS.map((c) => c.weight);
function pickTextChannel() {
  return pickWeighted(TEXT_CHANNELS, channelWeights);
}

function humanCountsByOffset(): Map<number, number> {
  const counts = new Map<number, number>();

  for (let k = 0; k < 7; k++) counts.set(-6 + k, LAST7_COUNTS[k]);

  // Days -29..-7: weighted by weekday, exact sum.
  {
    const days: number[] = [];
    for (let o = -29; o <= -7; o++) days.push(o);
    const weights = days.map((o) => weekdayWeight(o) * (0.92 + rand() * 0.16));
    const parts = splitInts(TARGET_30D_MSGS - TARGET_7D_MSGS, weights);
    days.forEach((o, i) => counts.set(o, parts[i]));
  }

  // Previous 30 days: weighted, exact sum.
  {
    const days: number[] = [];
    for (let o = -59; o <= -30; o++) days.push(o);
    const weights = days.map((o) => weekdayWeight(o) * (0.9 + rand() * 0.2));
    const parts = splitInts(TARGET_PREV30D_MSGS, weights);
    days.forEach((o, i) => counts.set(o, parts[i]));
  }

  // Older history: weekday pattern slowly tapering into the past.
  for (let o = -OLD_DAYS; o <= -60; o++) {
    const age = (-o - 60) / (OLD_DAYS - 60);
    const base = 30 + rand() * 70;
    counts.set(o, Math.max(10, Math.round(weekdayWeight(o) * base * (1.05 - age * 0.35))));
  }

  return counts;
}

function insertPlainSeedMessage(
  stmts: Stmts,
  id: string,
  channelId: string,
  authorId: string,
  authorIsBot: number,
  isWebhook: number,
  ts: number,
): void {
  stmts.insMessage.run(
    id,
    channelId,
    authorId,
    authorIsBot,
    isWebhook,
    0,
    'text',
    ts,
    time.localDay(ts),
    time.localHour(ts),
    time.localDow(ts),
    0,
    null,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    null,
    null,
    'seed',
  );
}

function generateMessages(stmts: Stmts): void {
  const counts = humanCountsByOffset();

  for (let offset = -OLD_DAYS; offset <= 0; offset++) {
    const target = counts.get(offset) ?? 0;

    for (let n = 0; n < target; n++) {
      const authorIdx = pickAuthor(offset);
      insertHumanMessage(stmts, authorIdx, offset, pickTextChannel(), randomTimestampForDay(offset));
    }

    // Extra deleted messages (~1.5%), excluded from every message count.
    const deletedExtra = Math.round(target * 0.015);
    for (let n = 0; n < deletedExtra; n++) {
      const authorIdx = pickAuthor(offset);
      insertHumanMessage(stmts, authorIdx, offset, pickTextChannel(), randomTimestampForDay(offset), { deleted: true });
    }

    // Bots and webhooks: excluded from human counts, shown only in the author mix.
    if (offset >= -29) {
      const recent = offset >= -6;
      const botPerDay = recent ? Math.round((TARGET_30D_BOTS * 0.3) / 7) : Math.round((TARGET_30D_BOTS * 0.7) / 23);
      const hookPerDay = recent ? Math.round((TARGET_30D_WEBHOOKS * 0.3) / 7) : Math.round((TARGET_30D_WEBHOOKS * 0.7) / 23);
      for (let n = 0; n < Math.max(0, botPerDay + randInt(-1, 1)); n++) {
        const bot = pick([bots[0], bots[0], bots[1], bots[1], bots[2], bots[2], bots[2]]);
        const ts = randomTimestampForDay(offset);
        const ch = pick([TEXT_CHANNELS[1], TEXT_CHANNELS[3], TEXT_CHANNELS[0], TEXT_CHANNELS[2]]);
        insertPlainSeedMessage(stmts, nextMessageId(ts), ch.id, bot.id, 1, 0, ts);
      }
      for (let n = 0; n < Math.max(0, hookPerDay + randInt(-1, 1)); n++) {
        const ts = randomTimestampForDay(offset);
        const ch = pick([TEXT_CHANNELS[1], TEXT_CHANNELS[2]]);
        const hookId = rand() < 0.5 ? 'webhook-9001' : 'webhook-9002';
        insertPlainSeedMessage(stmts, nextMessageId(ts), ch.id, hookId, 0, 1, ts);
      }
    } else {
      for (let n = 0; n < randInt(1, 6); n++) {
        const bot = pick(bots);
        const ts = randomTimestampForDay(offset);
        const ch = pick([TEXT_CHANNELS[1], TEXT_CHANNELS[3], TEXT_CHANNELS[0]]);
        insertPlainSeedMessage(stmts, nextMessageId(ts), ch.id, bot.id, 1, 0, ts);
      }
      for (let n = 0; n < randInt(0, 3); n++) {
        const ts = randomTimestampForDay(offset);
        const ch = pick([TEXT_CHANNELS[1], TEXT_CHANNELS[2]]);
        insertPlainSeedMessage(stmts, nextMessageId(ts), ch.id, rand() < 0.5 ? 'webhook-9001' : 'webhook-9002', 0, 1, ts);
      }
    }
  }

  // Guarantee the headline active-member counts: every member of the window's audience pool
  // authors at least one message. Missing members take over a message from a prolific author.
  const ensureActive = (windowStart: number, windowEnd: number, required: number[], allowPeak: boolean) => {
    const window = msgRefs.filter((m) => m.offset >= windowStart && m.offset <= windowEnd);
    const present = new Set(window.map((m) => m.authorIndex));
    for (const idx of required) {
      if (present.has(idx)) continue;
      const authorCounts = new Map<number, number>();
      for (const m of window) authorCounts.set(m.authorIndex, (authorCounts.get(m.authorIndex) ?? 0) + 1);
      const candidates = window.filter(
        (m) =>
          m.offset > humans[idx].joinedOffset &&
          m.authorIndex !== idx &&
          (authorCounts.get(m.authorIndex) ?? 0) > 1 &&
          (allowPeak || m.offset !== -2),
      );
      if (candidates.length === 0) continue;
      const chosen = candidates[Math.floor(rand() * candidates.length)];
      stmts.updMessageAuthor.run(humans[idx].id, chosen.id);
      const oldCount = authorCounts.get(chosen.authorIndex) ?? 0;
      authorCounts.set(chosen.authorIndex, oldCount - 1);
      chosen.authorId = humans[idx].id;
      chosen.authorIndex = idx;
      present.add(idx);
    }
  };

  ensureActive(-6, 0, Array.from({ length: 21 }, (_, i) => i), false);
  ensureActive(-29, -7, [21, 22, 23, 24, 25, 26], true);
}

// ---------------------------------------------------------------------------
// Voice generation
// ---------------------------------------------------------------------------

function insertVoiceDay(stmts: Stmts, offset: number, seconds: number): void {
  if (seconds <= 0) return;
  const pool = poolForDay(offset);
  if (pool.length === 0) return;

  const n = Math.max(2, Math.min(pool.length, Math.round(1.6 + seconds / 2400 + rand() * 1.2)));
  // Weighted sampling without replacement (Efraimidis–Spirakis).
  const participants = pool
    .map((i) => ({ i, key: Math.pow(rand() || 1e-9, 1 / authorWeight(i)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, n)
    .map((x) => x.i);

  // Split the day's total voice seconds across participants (at least 60 s each).
  const minEach = 60;
  let shares: number[];
  if (seconds >= minEach * n) {
    const extra = splitInts(seconds - minEach * n, participants.map(() => 0.5 + rand()));
    shares = extra.map((e) => e + minEach);
  } else {
    shares = splitInts(seconds, participants.map(() => 1));
  }

  const mainChannel = pickWeighted(VOICE_CHANNELS, VOICE_CHANNELS.map((c) => c.weight));
  const altChannel = pickWeighted(VOICE_CHANNELS, VOICE_CHANNELS.map((c) => c.weight));
  const splitChannels = n >= 4 && rand() < 0.3;

  const windowStart = dayStart(offset) + Math.round((17.5 + rand() * 2) * 3_600_000);
  const dayEnd = dayStart(offset) + 86_400_000;
  const hardEnd = offset === 0 ? now - 30_000 : dayEnd - 1000;
  const maxShareMs = Math.max(...shares) * 1000;
  const earliest = dayStart(offset) + 60_000;

  participants.forEach((idx, k) => {
    const shareSec = shares[k];
    const channel = splitChannels && k % 2 === 1 ? altChannel : mainChannel;
    let start = Math.round((Math.min(windowStart, hardEnd - maxShareMs - 40 * 60_000) + rand() * 40 * 60_000) / 1000) * 1000;
    const latest = hardEnd - shareSec * 1000;
    if (start > latest) start = latest;
    if (start < earliest) start = Math.max(earliest, dayStart(offset) + 6 * 3_600_000);
    if (start < dayStart(offset) || start + shareSec * 1000 > hardEnd + 45_000) return; // does not fit (seeded near midnight)
    if (offset === 0 && start + shareSec * 1000 > now) return;
    stmts.insVoice.run(
      humans[idx].id,
      channel.id,
      start,
      start + shareSec * 1000,
      shareSec * 1000,
      rand() < 0.12 ? 1 : 0,
      rand() < 0.1 ? 1 : 0,
      'seed',
    );
  });
}

function generateVoice(stmts: Stmts): void {
  for (let k = 0; k < 7; k++) insertVoiceDay(stmts, -6 + k, LAST7_VOICE[k]);

  {
    const days: number[] = [];
    for (let o = -29; o <= -7; o++) days.push(o);
    const weights = days.map((o) => weekdayWeight(o) * (0.9 + rand() * 0.2));
    const parts = splitInts(TARGET_30D_VOICE - TARGET_7D_VOICE, weights);
    days.forEach((o, i) => insertVoiceDay(stmts, o, parts[i]));
  }

  {
    const days: number[] = [];
    for (let o = -59; o <= -30; o++) days.push(o);
    const weights = days.map((o) => weekdayWeight(o) * (0.9 + rand() * 0.2));
    const parts = splitInts(TARGET_PREV30D_VOICE, weights);
    days.forEach((o, i) => insertVoiceDay(stmts, o, parts[i]));
  }

  for (let o = -OLD_DAYS; o <= -60; o++) {
    if (rand() < 0.12) continue; // quiet day
    insertVoiceDay(stmts, o, Math.round(weekdayWeight(o) * (1200 + rand() * 2600)));
  }
}

// ---------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------

function scaledCounts(targets: [string, number][], total: number): { emoji: string; count: number }[] {
  const base = targets.reduce((a, [, n]) => a + n, 0);
  const out = targets.map(([emoji, n]) => ({ emoji, count: Math.round((n * total) / base) }));
  const sum = out.reduce((a, x) => a + x.count, 0);
  let idx = 0;
  for (let i = 1; i < out.length; i++) if (out[i].count > out[idx].count) idx = i;
  out[idx].count += total - sum; // make the segment sum exactly
  return out;
}

function reactorPool(offset: number): number[] {
  return Array.from({ length: TOTAL_HUMANS }, (_, i) => i).filter(
    (i) => humans[i].joinedOffset <= offset && (humans[i].leftOffset === null || offset < humans[i].leftOffset),
  );
}

function insertReaction(stmts: Stmts, emoji: string, msg: MsgRef): void {
  const dayEndBound = time.dayStartMs(time.addDays(msg.localDay, 1)) - 1000;
  const maxAdd = Math.max(5_000, Math.min(3 * 3_600_000, now - msg.createdAt, dayEndBound - msg.createdAt));
  const occurredAt = Math.min(now, msg.createdAt + Math.floor(rand() * Math.max(1, maxAdd)));
  const occurredDay = time.localDay(occurredAt);
  const occurredOffset = Math.round((time.dayStartMs(occurredDay) - todayStart) / 86_400_000);

  const pool = reactorPool(occurredOffset).filter((i) => i !== msg.authorIndex && humans[i].joinedAt <= occurredAt);
  const reactorIdx = pool.length > 0 ? pickWeighted(pool, pool.map((i) => authorWeight(i))) : 0;
  const reactor = humans[reactorIdx];

  stmts.insReaction.run(
    msg.id,
    msg.channelId,
    msg.authorId,
    0,
    reactor.id,
    0,
    emoji, // Unicode emoji: key = name = glyph
    emoji,
    null,
    1,
    occurredAt,
    occurredDay,
    'seed',
  );
}

function generateReactions(stmts: Stmts): void {
  const segA = msgRefs.filter((m) => m.offset >= -6);
  const segB = msgRefs.filter((m) => m.offset >= -29 && m.offset <= -7);
  const segC = msgRefs.filter((m) => m.offset >= -59 && m.offset <= -30);
  const segOld = msgRefs.filter((m) => m.offset <= -60);

  const scaled7 = scaledCounts(BIG_EMOJIS, TARGET_7D_REACTIONS);
  const sevenMap = new Map(scaled7.map((x) => [x.emoji, x.count]));

  for (const [emoji, n] of BIG_EMOJIS) {
    const a = Math.min(n, sevenMap.get(emoji) ?? 0);
    const b = n - a;
    for (let k = 0; k < a; k++) insertReaction(stmts, emoji, pick(segA));
    for (let k = 0; k < b; k++) insertReaction(stmts, emoji, pick(segB));
  }

  for (const { emoji, count } of scaledCounts(BIG_EMOJIS, TARGET_PREV30D_REACTIONS)) {
    for (let k = 0; k < count; k++) insertReaction(stmts, emoji, pick(segC));
  }

  // Older history, grouped per day so reactions stay near their messages.
  const oldByDay = new Map<number, MsgRef[]>();
  for (const m of segOld) {
    let arr = oldByDay.get(m.offset);
    if (!arr) {
      arr = [];
      oldByDay.set(m.offset, arr);
    }
    arr.push(m);
  }
  const oldEmoji = BIG_EMOJIS.map(([e]) => e);
  const oldWeights = BIG_EMOJIS.map(([, n]) => n);
  for (let offset = -OLD_DAYS; offset <= -60; offset++) {
    const dayMsgs = oldByDay.get(offset);
    if (!dayMsgs || dayMsgs.length === 0) continue;
    const c = randInt(6, 26);
    for (let k = 0; k < c; k++) insertReaction(stmts, pickWeighted(oldEmoji, oldWeights), pick(dayMsgs));
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const seedDir = path.resolve(process.env.SEED_DIR || path.join(process.cwd(), 'data-seed'));
  if (seedDir === '/' || seedDir === process.cwd()) {
    throw new Error(`Refusing to seed into ${seedDir}`);
  }
  fs.mkdirSync(seedDir, { recursive: true });
  for (const f of fs.readdirSync(seedDir)) {
    if (/^patha\.sqlite/.test(f)) fs.rmSync(path.join(seedDir, f), { force: true });
  }
  const dbPath = path.join(seedDir, 'patha.sqlite');
  console.log(`Seeding demo database at ${dbPath} (as of ${new Date(now).toISOString()})`);

  const db = openDb(dbPath);

  const stmts: Stmts = {
    insMessage: db.prepare(
      `INSERT INTO messages (id, channel_id, author_id, author_is_bot, is_webhook, type, bucket, created_at, local_day, hour, dow, has_reply, reply_to_id, has_attachment, has_embed, has_link, attachment_count, image_count, video_count, gif_count, audio_count, file_count, sticker_count, embed_count, link_count, edited_ts, deleted_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    insReaction: db.prepare(
      `INSERT INTO reaction_events (message_id, channel_id, author_id, author_is_bot, reactor_id, reactor_is_bot, emoji_key, emoji_name, emoji_id, delta, occurred_at, local_day, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    insVoice: db.prepare(
      `INSERT INTO voice_sessions (user_id, channel_id, started_at, ended_at, duration_ms, self_stream, self_video, end_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    insMemberEvent: db.prepare(`INSERT OR IGNORE INTO member_events (user_id, kind, occurred_at, local_day, source) VALUES (?, ?, ?, ?, ?)`),
    updMessageAuthor: db.prepare('UPDATE messages SET author_id = ? WHERE id = ?'),
  };

  tx(db, () => {
    setMeta(db, 'tracking_since', String(now - 16 * 3_600_000));
    setMeta(db, 'seed_generated_at', String(now));

    run(
      db,
      `INSERT INTO guild (id, name, icon, description, created_at, member_count, boost_tier, boost_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      GUILD_ID,
      GUILD_NAME,
      GUILD_ICON,
      'A private Discord server for friends.',
      Date.UTC(2021, 0, 30, 12, 0, 0),
      HUMAN_COUNT + 3,
      1,
      4,
      now,
    );

    for (const c of CATS) {
      run(db, 'INSERT INTO channels (id, type, name, parent_id, position, deleted_at, updated_at) VALUES (?, 4, ?, NULL, 0, NULL, ?)', c.id, c.name, now);
    }
    TEXT_CHANNELS.forEach((c, i) => {
      run(db, 'INSERT INTO channels (id, type, name, parent_id, position, deleted_at, updated_at) VALUES (?, 0, ?, ?, ?, NULL, ?)', c.id, c.name, c.cat, i, now);
    });
    VOICE_CHANNELS.forEach((c, i) => {
      run(db, 'INSERT INTO channels (id, type, name, parent_id, position, deleted_at, updated_at) VALUES (?, 2, ?, ?, ?, NULL, ?)', c.id, c.name, CATS[3].id, i, now);
    });

    for (const m of [...humans, ...bots]) {
      run(
        db,
        `INSERT INTO members (id, username, global_name, display_name, avatar, is_bot, joined_at, left_at, is_current, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        m.id,
        m.username,
        m.name,
        m.name,
        m.isBot ? 1 : 0,
        m.joinedAt,
        m.leftAt,
        m.current ? 1 : 0,
        now,
      );
      if (!m.isBot) {
        stmts.insMemberEvent.run(m.id, 'join', m.joinedAt, time.localDay(m.joinedAt), 'seed');
        if (m.leftAt !== null) stmts.insMemberEvent.run(m.id, 'leave', m.leftAt, time.localDay(m.leftAt), 'seed');
      }
    }

    generateMessages(stmts);
    generateVoice(stmts);
    generateReactions(stmts);
  });

  // Roll up every day through the production rollup pipeline.
  const days: string[] = [];
  for (let o = -OLD_DAYS; o <= 0; o++) days.push(dayStr(o));
  markDirty(db, days, now);
  const processed = flushDirty(db, time, 1000, now);

  const summary = (fromOff: number, toOff: number) => {
    const from = dayStr(fromOff);
    const to = dayStr(toOff);
    const d = db
      .prepare(
        `SELECT COALESCE(SUM(messages), 0) AS messages, COALESCE(SUM(voice_seconds), 0) AS voice, COALESCE(SUM(reactions), 0) AS reactions
         FROM daily_stats WHERE local_day BETWEEN ? AND ?`,
      )
      .get(from, to) as { messages: number; voice: number; reactions: number };
    const active = db
      .prepare(
        `SELECT COUNT(*) AS c FROM (
           SELECT author_id AS uid FROM messages WHERE local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL
           UNION
           SELECT user_id AS uid FROM voice_sessions WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)
         )`,
      )
      .get(from, to, time.dayStartMs(dayStr(toOff + 1)), time.dayStartMs(from)) as { c: number };
    return { messages: Number(d.messages), voiceSeconds: Number(d.voice), reactions: Number(d.reactions), activeMembers: Number(active.c) };
  };

  const totals = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM messages WHERE author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL) AS human_messages,
        (SELECT COUNT(*) FROM messages) AS all_messages,
        (SELECT COUNT(*) FROM members WHERE is_bot = 0 AND is_current = 1) AS members,
        (SELECT COUNT(*) FROM voice_sessions) AS voice_sessions`,
    )
    .get() as Record<string, number>;

  console.log(`Rolled up ${processed} day partitions. Rows: ${JSON.stringify(totals)}`);
  console.log('Last 7 days:', JSON.stringify(summary(-6, 0)));
  console.log('Last 30 days:', JSON.stringify(summary(-29, 0)));
  console.log('Previous 30 days:', JSON.stringify(summary(-59, -30)));
  console.log('Previous 7 days:', JSON.stringify(summary(-13, -7)));

  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();

  console.log('Done. Start the server with:');
  console.log(`  DATA_DIR=${seedDir} PORT=3000 npm start`);
}

main();
