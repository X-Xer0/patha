import {
  all,
  avatarUrl,
  customEmojiUrl,
  get,
  getGuildRow,
  guildIconUrl,
  memberDisplayName,
  type DB,
  type MemberRow,
} from './db.js';
import { markDirty, voiceOverlapMs } from './rollups.js';
import {
  addDaysPure,
  dayNameShortLong,
  monthDay,
  monthDayYear,
  pad2,
  rangeLabel,
  weekStart,
} from './time.js';
import type { TimeHelpers } from './time.js';
import type {
  ChannelRow,
  DashboardResponse,
  GuildInfo,
  HeatmapInfo,
  LeaderRow,
  LiveInfo,
  MediaKind,
  MemberRef,
  MembershipInfo,
  MembersInfo,
  MessageBucket,
  MessageTypesInfo,
  OverviewStats,
  RangeInfo,
  RangeKey,
  ReactionsInfo,
  SeriesPoint,
  StatDelta,
  VoiceInfo,
} from './types.js';
import { RANGE_KEYS } from './types.js';

const RANGE_DAYS: Record<Exclude<RangeKey, 'all'>, number> = { '7d': 7, '30d': 30, '90d': 90 };

export function parseRangeKey(raw: unknown): RangeKey | null {
  if (typeof raw !== 'string') return null;
  return (RANGE_KEYS as string[]).includes(raw) ? (raw as RangeKey) : null;
}

interface DailyRow {
  local_day: string;
  messages: number;
  active_members: number;
  voice_seconds: number;
  reactions: number;
  joins: number;
  leaves: number;
  bot_messages: number;
}

interface Bucket {
  start: string;
  end: string;
  label: string;
}

function share(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

function delta(current: number, previous: number | null): StatDelta {
  if (previous === null) return { current, previous: null, diff: null, pct: null };
  const diff = current - previous;
  return { current, previous, diff, pct: previous > 0 ? Math.round((diff / previous) * 1000) / 10 : null };
}

function buildBuckets(from: string, to: string, granularity: 'day' | 'week'): Bucket[] {
  const out: Bucket[] = [];
  let cur = from;
  let guard = 0;
  while (cur <= to && guard < 10000) {
    guard++;
    const end = granularity === 'week' ? (addDaysPure(cur, 6) > to ? to : addDaysPure(cur, 6)) : cur;
    out.push({ start: cur, end, label: monthDay(cur) });
    cur = addDaysPure(end, 1);
  }
  return out;
}

function dataStartDay(db: DB): string | null {
  const row = get<{ d: string | null }>(
    db,
    `SELECT MIN(d) AS d FROM (
       SELECT MIN(local_day) AS d FROM messages WHERE deleted_at IS NULL
       UNION ALL SELECT MIN(local_day) AS d FROM reaction_events
       UNION ALL SELECT MIN(local_day) AS d FROM daily_stats
     )`,
  );
  return row?.d ?? null;
}

export function resolveRange(db: DB, time: TimeHelpers, key: RangeKey, now = Date.now()): RangeInfo {
  const today = time.localDay(now);
  if (key === 'all') {
    const start = dataStartDay(db);
    const from = start && start < today ? start : today;
    const days = time.diffDays(from, today) + 1;
    return {
      key,
      from,
      to: today,
      days,
      prevFrom: null,
      prevTo: null,
      label: rangeLabel(from, today),
      prevLabel: null,
      granularity: days > 370 ? 'week' : 'day',
    };
  }
  const days = RANGE_DAYS[key];
  const from = addDaysPure(today, -(days - 1));
  const prevTo = addDaysPure(from, -1);
  const prevFrom = addDaysPure(prevTo, -(days - 1));
  return {
    key,
    from,
    to: today,
    days,
    prevFrom,
    prevTo,
    label: rangeLabel(from, today),
    prevLabel: `previous ${days} days`,
    granularity: 'day',
  };
}

function guildInfo(db: DB): GuildInfo {
  const g = getGuildRow(db);
  if (!g) return { id: '', name: 'Patha Zone', iconUrl: null, createdAt: null, description: null };
  return {
    id: g.id,
    name: g.name || 'Patha Zone',
    iconUrl: guildIconUrl(g.id, g.icon),
    createdAt: g.created_at,
    description: g.description,
  };
}

function memberRef(m: MemberRow | undefined, id: string): MemberRef {
  if (!m) return { id, name: 'Former member', username: '', avatarUrl: null };
  return {
    id,
    name: memberDisplayName(m),
    username: m.username || '',
    avatarUrl: avatarUrl(m.id, m.avatar),
  };
}

interface VoiceAgg {
  totalSeconds: number;
  sessions: number;
  peakConcurrent: number;
  userSeconds: Map<string, number>;
  userDays: Map<string, Set<string>>;
  channelSeconds: Map<string, number>;
  activeUsers: Set<string>;
}

interface SessionRow {
  user_id: string;
  channel_id: string;
  started_at: number;
  ended_at: number | null;
}

/** Aggregate voice sessions clipped to [rangeStart, rangeEnd), capped at `now` for open sessions. */
function aggregateVoice(sessions: SessionRow[], rangeStart: number, rangeEnd: number, time: TimeHelpers, now: number): VoiceAgg {
  const agg: VoiceAgg = {
    totalSeconds: 0,
    sessions: 0,
    peakConcurrent: 0,
    userSeconds: new Map(),
    userDays: new Map(),
    channelSeconds: new Map(),
    activeUsers: new Set(),
  };
  let totalMs = 0;
  const events: [number, number][] = [];
  for (const s of sessions) {
    const end = Math.min(s.ended_at ?? now, rangeEnd, now);
    const start = Math.max(s.started_at, rangeStart);
    if (end <= start) continue;
    const ms = end - start;
    totalMs += ms;
    agg.sessions++;
    agg.activeUsers.add(s.user_id);
    agg.userSeconds.set(s.user_id, (agg.userSeconds.get(s.user_id) ?? 0) + ms);
    agg.channelSeconds.set(s.channel_id, (agg.channelSeconds.get(s.channel_id) ?? 0) + ms);
    let days = agg.userDays.get(s.user_id);
    if (!days) {
      days = new Set();
      agg.userDays.set(s.user_id, days);
    }
    // Add every local day touched by the clipped interval.
    let d = time.localDay(start);
    const lastDay = time.localDay(end - 1);
    let guard = 0;
    while (d <= lastDay && guard < 4000) {
      guard++;
      days.add(d);
      d = time.addDays(d, 1);
    }
    events.push([start, 1], [end, -1]);
  }
  agg.totalSeconds = Math.round(totalMs / 1000);
  for (const [k, v] of agg.userSeconds) agg.userSeconds.set(k, Math.round(v / 1000));
  for (const [k, v] of agg.channelSeconds) agg.channelSeconds.set(k, Math.round(v / 1000));
  events.sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  let cur = 0;
  for (const [, d] of events) {
    cur += d;
    if (cur > agg.peakConcurrent) agg.peakConcurrent = cur;
  }
  return agg;
}

function fetchSessions(db: DB, startMs: number, endMs: number): SessionRow[] {
  return all<SessionRow>(
    db,
    `SELECT user_id, channel_id, started_at, ended_at FROM voice_sessions
     WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)`,
    endMs,
    startMs,
  );
}

function countActiveMembers(db: DB, time: TimeHelpers, from: string, to: string): number {
  const startMs = time.dayStartMs(from);
  const endMs = time.dayStartMs(addDaysPure(to, 1));
  const rows = all<{ uid: string }>(
    db,
    `SELECT author_id AS uid FROM messages
       WHERE local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL
     UNION
     SELECT user_id AS uid FROM voice_sessions
       WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)`,
    from,
    to,
    endMs,
    startMs,
  );
  return rows.length;
}

function sumDaily(db: DB, from: string, to: string): { messages: number; voiceSeconds: number; reactions: number; activeSum: number } {
  const row = get<{ m: number; v: number; r: number; a: number }>(
    db,
    `SELECT COALESCE(SUM(messages), 0) AS m, COALESCE(SUM(voice_seconds), 0) AS v,
            COALESCE(SUM(reactions), 0) AS r, COALESCE(SUM(active_members), 0) AS a
     FROM daily_stats WHERE local_day BETWEEN ? AND ?`,
    from,
    to,
  );
  return { messages: Number(row?.m ?? 0), voiceSeconds: Number(row?.v ?? 0), reactions: Number(row?.r ?? 0), activeSum: Number(row?.a ?? 0) };
}

interface MembershipCalc {
  joinedByDay: Map<string, number>;
  leftByDay: Map<string, number>;
  cumulativeByDay: Map<string, number>;
}

function computeMembership(db: DB, time: TimeHelpers, from: string, to: string, buckets: Bucket[]): MembershipCalc {
  const members = all<{ joined_at: number | null; left_at: number | null }>(
    db,
    'SELECT joined_at, left_at FROM members WHERE is_bot = 0',
  );
  const joinedByDay = new Map<string, number>();
  const leftByDay = new Map<string, number>();
  let base = 0;
  for (const m of members) {
    const jd = m.joined_at != null ? time.localDay(m.joined_at) : null;
    const ld = m.left_at != null ? time.localDay(m.left_at) : null;
    if (jd) joinedByDay.set(jd, (joinedByDay.get(jd) ?? 0) + 1);
    if (ld) leftByDay.set(ld, (leftByDay.get(ld) ?? 0) + 1);
    if (jd && jd < from && (ld === null || ld >= from)) base++;
  }
  const cumulativeByDay = new Map<string, number>();
  let running = base;
  for (const b of buckets) {
    let d = b.start;
    let guard = 0;
    while (d <= b.end && guard < 4000) {
      guard++;
      running += joinedByDay.get(d) ?? 0;
      running -= leftByDay.get(d) ?? 0;
      cumulativeByDay.set(d, running);
      d = addDaysPure(d, 1);
    }
  }
  return { joinedByDay, leftByDay, cumulativeByDay };
}

function buildSeries(
  db: DB,
  time: TimeHelpers,
  range: RangeInfo,
  buckets: Bucket[],
  membership: MembershipCalc,
): SeriesPoint[] {
  const rows = all<DailyRow>(
    db,
    'SELECT * FROM daily_stats WHERE local_day BETWEEN ? AND ?',
    range.from,
    range.to,
  );
  const byDay = new Map(rows.map((r) => [r.local_day, r]));
  return buckets.map((b) => {
    let messages = 0;
    let voiceSeconds = 0;
    let reactions = 0;
    let activeMembers = 0;
    let joins = 0;
    let leaves = 0;
    let members = 0;
    let d = b.start;
    let guard = 0;
    while (d <= b.end && guard < 4000) {
      guard++;
      const r = byDay.get(d);
      if (r) {
        messages += Number(r.messages);
        voiceSeconds += Number(r.voice_seconds);
        reactions += Number(r.reactions);
        activeMembers = Math.max(activeMembers, Number(r.active_members));
        joins += membership.joinedByDay.get(d) ?? 0;
        leaves += membership.leftByDay.get(d) ?? 0;
      } else {
        joins += membership.joinedByDay.get(d) ?? 0;
        leaves += membership.leftByDay.get(d) ?? 0;
      }
      const c = membership.cumulativeByDay.get(d);
      if (c !== undefined) members = c;
      d = addDaysPure(d, 1);
    }
    return {
      day: b.start,
      endDay: b.end,
      label: b.label,
      messages,
      voiceSeconds,
      reactions,
      activeMembers,
      joins,
      leaves,
      members,
    };
  });
}

function buildHeatmap(db: DB, range: RangeInfo): HeatmapInfo {
  const grid: number[][] = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  const rows = all<{ dow: number; hour: number; v: number }>(
    db,
    'SELECT dow, hour, SUM(messages) AS v FROM hourly_stats WHERE local_day BETWEEN ? AND ? GROUP BY dow, hour',
    range.from,
    range.to,
  );
  let total = 0;
  let night = 0;
  const dowTotals = Array.from({ length: 7 }, () => 0);
  const hourTotals = Array.from({ length: 24 }, () => 0);
  const cells: { dow: number; hour: number; value: number }[] = [];
  for (const r of rows) {
    const d = Number(r.dow);
    const h = Number(r.hour);
    const v = Number(r.v);
    if (d < 0 || d > 6 || h < 0 || h > 23) continue;
    grid[d][h] = v;
    total += v;
    dowTotals[d] += v;
    hourTotals[h] += v;
    if (v > 0) cells.push({ dow: d, hour: h, value: v });
    if (h >= 21 || h === 0) night += v;
  }
  cells.sort((a, b) => b.value - a.value || a.dow - b.dow || a.hour - b.hour);
  const max = cells.length ? cells[0].value : 0;
  let busiestDay: number | null = null;
  let busiestHour: number | null = null;
  if (total > 0) {
    for (let d = 0; d < 7; d++) if (busiestDay === null || dowTotals[d] > dowTotals[busiestDay]) busiestDay = d;
    for (let h = 0; h < 24; h++) if (busiestHour === null || hourTotals[h] > hourTotals[busiestHour]) busiestHour = h;
  }
  return {
    grid,
    max,
    total,
    top: cells.slice(0, 3),
    nightShare: share(night, total),
    busiestDay,
    busiestHour,
  };
}

function buildMembers(
  db: DB,
  time: TimeHelpers,
  range: RangeInfo,
  memberMap: Map<string, MemberRow>,
  voice: VoiceAgg,
): MembersInfo {
  const msgRows = all<{ author_id: string; c: number; days: number; last: string | null }>(
    db,
    `SELECT author_id, COUNT(*) AS c, COUNT(DISTINCT local_day) AS days, MAX(local_day) AS last
     FROM messages
     WHERE local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL
     GROUP BY author_id`,
    range.from,
    range.to,
  );
  const recvRows = all<{ author_id: string; v: number }>(
    db,
    `SELECT author_id, SUM(delta) AS v FROM reaction_events
     WHERE local_day BETWEEN ? AND ? AND reactor_is_bot = 0 AND author_is_bot = 0 AND author_id IS NOT NULL
     GROUP BY author_id`,
    range.from,
    range.to,
  );
  const byId = new Map<string, { messages: number; msgDays: number; last: string | null; reactions: number }>();
  for (const r of msgRows) {
    byId.set(r.author_id, { messages: Number(r.c), msgDays: Number(r.days), last: r.last, reactions: 0 });
  }
  for (const r of recvRows) {
    const e = byId.get(r.author_id) ?? { messages: 0, msgDays: 0, last: null, reactions: 0 };
    e.reactions = Math.max(0, Number(r.v));
    byId.set(r.author_id, e);
  }
  for (const [uid, days] of voice.userDays) {
    if (!byId.has(uid)) byId.set(uid, { messages: 0, msgDays: 0, last: null, reactions: 0 });
    const entry = byId.get(uid)!;
    // Last active day also considers voice activity.
    let lastDay: string | null = null;
    for (const d of days) if (lastDay === null || d > lastDay) lastDay = d;
    if (lastDay && (entry.last === null || lastDay > entry.last)) entry.last = lastDay;
  }
  const rows: LeaderRow[] = [];
  for (const [uid, e] of byId) {
    const msgDays = allMsgDays(db, uid, range, e.messages > 0 ? e.msgDays : 0);
    const activeDays = new Set<string>(msgDays);
    const vdays = voice.userDays.get(uid);
    if (vdays) for (const d of vdays) activeDays.add(d);
    rows.push({
      member: memberRef(memberMap.get(uid), uid),
      messages: e.messages,
      voiceSeconds: voice.userSeconds.get(uid) ?? 0,
      reactionsReceived: e.reactions,
      activeDays: activeDays.size,
      lastActiveDay: e.last,
    });
  }
  rows.sort((a, b) => b.messages - a.messages || b.voiceSeconds - a.voiceSeconds || a.member.name.localeCompare(b.member.name));
  const totalMembers = Number(
    get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM members WHERE is_bot = 0 AND is_current = 1')?.c ?? 0,
  );
  return { totalActive: rows.length, totalMembers, rows };
}

function allMsgDays(db: DB, userId: string, range: RangeInfo, knownCount: number): Set<string> {
  if (knownCount <= 0) return new Set();
  const rows = all<{ local_day: string }>(
    db,
    `SELECT DISTINCT local_day FROM messages
     WHERE author_id = ? AND local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL`,
    userId,
    range.from,
    range.to,
  );
  return new Set(rows.map((r) => r.local_day));
}

function channelTypeLabel(type: number | undefined): 'text' | 'voice' | 'other' {
  if (type === 2 || type === 13) return 'voice';
  if (type === 0 || type === 5 || type === 15 || (type !== undefined && type >= 10 && type <= 12)) return 'text';
  return 'other';
}

function buildChannels(
  db: DB,
  range: RangeInfo,
  voice: VoiceAgg,
  totalHumanMessages: number,
): ChannelRow[] {
  const chRows = all<{ id: string; type: number; name: string; parent_id: string | null; deleted_at: number | null }>(
    db,
    'SELECT id, type, name, parent_id, deleted_at FROM channels',
  );
  const chMap = new Map(chRows.map((c) => [c.id, c]));
  const msgRows = all<{ channel_id: string; c: number; a: number }>(
    db,
    `SELECT channel_id, COUNT(*) AS c, COUNT(DISTINCT author_id) AS a
     FROM messages
     WHERE local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL
     GROUP BY channel_id`,
    range.from,
    range.to,
  );
  const reactRows = all<{ channel_id: string; v: number }>(
    db,
    `SELECT channel_id, SUM(delta) AS v FROM reaction_events
     WHERE local_day BETWEEN ? AND ? AND reactor_is_bot = 0 AND channel_id IS NOT NULL
     GROUP BY channel_id`,
    range.from,
    range.to,
  );
  const ids = new Set<string>();
  const messages = new Map<string, { c: number; a: number }>();
  for (const r of msgRows) {
    ids.add(r.channel_id);
    messages.set(r.channel_id, { c: Number(r.c), a: Number(r.a) });
  }
  const reactions = new Map<string, number>();
  for (const r of reactRows) {
    ids.add(r.channel_id);
    reactions.set(r.channel_id, Number(r.v));
  }
  for (const r of chRows) {
    if (r.type === 4) continue; // categories are not activity rows
  }
  for (const r of msgRows) if (chMap.get(r.channel_id)?.type === 4) ids.delete(r.channel_id);
  for (const r of reactRows) if (chMap.get(r.channel_id)?.type === 4) ids.delete(r.channel_id);
  for (const cid of voice.channelSeconds.keys()) {
    if ((voice.channelSeconds.get(cid) ?? 0) > 0 && chMap.get(cid)?.type !== 4) ids.add(cid);
  }
  const out: ChannelRow[] = [];
  for (const id of ids) {
    const ch = chMap.get(id);
    const m = messages.get(id) ?? { c: 0, a: 0 };
    const v = voice.channelSeconds.get(id) ?? 0;
    const r = Math.max(0, reactions.get(id) ?? 0);
    if (m.c === 0 && v === 0 && r === 0) continue;
    const parent = ch?.parent_id ? chMap.get(ch.parent_id) : undefined;
    out.push({
      id,
      name: ch?.name ?? 'unknown-channel',
      type: channelTypeLabel(ch?.type),
      category: parent?.name ?? null,
      messages: m.c,
      share: share(m.c, totalHumanMessages),
      activeMembers: m.a,
      voiceSeconds: v,
      reactions: r,
    });
  }
  out.sort((a, b) => b.messages - a.messages || b.voiceSeconds - a.voiceSeconds || a.name.localeCompare(b.name));
  return out;
}

function buildMessageTypes(db: DB, range: RangeInfo): MessageTypesInfo {
  const bucketOrder: { key: MessageBucket; label: string }[] = [
    { key: 'text', label: 'Text only' },
    { key: 'reply', label: 'Replies' },
    { key: 'attachment', label: 'Attachments' },
    { key: 'sticker', label: 'Stickers' },
    { key: 'embed', label: 'Embeds' },
    { key: 'link', label: 'Links' },
    { key: 'command', label: 'Commands' },
    { key: 'system', label: 'System' },
  ];
  const mediaOrder: { key: MediaKind; label: string; field: string }[] = [
    { key: 'image', label: 'Images', field: 'images' },
    { key: 'video', label: 'Videos', field: 'videos' },
    { key: 'gif', label: 'GIFs', field: 'gifs' },
    { key: 'audio', label: 'Audio', field: 'audio' },
    { key: 'file', label: 'Files', field: 'files' },
    { key: 'sticker', label: 'Stickers', field: 'stickers' },
    { key: 'embed', label: 'Embeds', field: 'embeds' },
    { key: 'link', label: 'Links', field: 'links' },
  ];
  const bucketRows = all<{ bucket: string; c: number }>(
    db,
    `SELECT bucket, COUNT(*) AS c FROM messages
     WHERE local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL
     GROUP BY bucket`,
    range.from,
    range.to,
  );
  const bucketMap = new Map(bucketRows.map((r) => [r.bucket, Number(r.c)]));
  const totalHuman = bucketRows.reduce((a, r) => a + Number(r.c), 0);
  const buckets = bucketOrder.map((b) => {
    const count = bucketMap.get(b.key) ?? 0;
    return { key: b.key, label: b.label, count, share: share(count, totalHuman) };
  });
  const authorRows = all<{ k: string; c: number }>(
    db,
    `SELECT CASE WHEN is_webhook = 1 THEN 'webhooks' WHEN author_is_bot = 1 THEN 'bots' ELSE 'members' END AS k, COUNT(*) AS c
     FROM messages WHERE local_day BETWEEN ? AND ? AND deleted_at IS NULL GROUP BY k`,
    range.from,
    range.to,
  );
  const authorMap = new Map(authorRows.map((r) => [r.k, Number(r.c)]));
  const totalAll = authorRows.reduce((a, r) => a + Number(r.c), 0);
  const authors = (
    [
      { key: 'members', label: 'Members' },
      { key: 'bots', label: 'Bots' },
      { key: 'webhooks', label: 'Webhooks' },
    ] as const
  ).map((a) => {
    const count = authorMap.get(a.key) ?? 0;
    return { key: a.key, label: a.label, count, share: share(count, totalAll) };
  });
  const f = get<{
    replies: number;
    attachments: number;
    embeds: number;
    commands: number;
    edited: number;
    images: number;
    videos: number;
    gifs: number;
    audio: number;
    files: number;
    links: number;
    stickers: number;
  }>(
    db,
    `SELECT
       COALESCE(SUM(CASE WHEN has_reply = 1 THEN 1 ELSE 0 END), 0) AS replies,
       COALESCE(SUM(CASE WHEN has_attachment = 1 OR attachment_count > 0 THEN 1 ELSE 0 END), 0) AS attachments,
       COALESCE(SUM(CASE WHEN has_embed = 1 OR embed_count > 0 THEN 1 ELSE 0 END), 0) AS embeds,
       COALESCE(SUM(CASE WHEN image_count > 0 THEN 1 ELSE 0 END), 0) AS images,
       COALESCE(SUM(CASE WHEN video_count > 0 THEN 1 ELSE 0 END), 0) AS videos,
       COALESCE(SUM(CASE WHEN gif_count > 0 THEN 1 ELSE 0 END), 0) AS gifs,
       COALESCE(SUM(CASE WHEN audio_count > 0 THEN 1 ELSE 0 END), 0) AS audio,
       COALESCE(SUM(CASE WHEN file_count > 0 THEN 1 ELSE 0 END), 0) AS files,
       COALESCE(SUM(CASE WHEN link_count > 0 OR has_link = 1 THEN 1 ELSE 0 END), 0) AS links,
       COALESCE(SUM(CASE WHEN sticker_count > 0 THEN 1 ELSE 0 END), 0) AS stickers,
       COALESCE(SUM(CASE WHEN bucket = 'command' THEN 1 ELSE 0 END), 0) AS commands,
       COALESCE(SUM(CASE WHEN edited_ts IS NOT NULL THEN 1 ELSE 0 END), 0) AS edited
     FROM messages WHERE local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL`,
    range.from,
    range.to,
  );
  const flagMap: Record<string, number> = {
    replies: Number(f?.replies ?? 0),
    attachments: Number(f?.attachments ?? 0),
    embeds: Number(f?.embeds ?? 0),
    commands: Number(f?.commands ?? 0),
    edited: Number(f?.edited ?? 0),
    images: Number(f?.images ?? 0),
    videos: Number(f?.videos ?? 0),
    gifs: Number(f?.gifs ?? 0),
    audio: Number(f?.audio ?? 0),
    files: Number(f?.files ?? 0),
    links: Number(f?.links ?? 0),
    stickers: Number(f?.stickers ?? 0),
  };
  const media = mediaOrder.map((m) => {
    const count = flagMap[m.field] ?? 0;
    return { key: m.key, label: m.label, count, share: share(count, totalHuman) };
  });
  const deleted = Number(
    get<{ c: number }>(
      db,
      `SELECT COUNT(*) AS c FROM messages
       WHERE local_day BETWEEN ? AND ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NOT NULL`,
      range.from,
      range.to,
    )?.c ?? 0,
  );
  return {
    totalHuman,
    totalAll,
    buckets,
    media,
    authors,
    flags: {
      replies: flagMap.replies,
      attachments: flagMap.attachments,
      embeds: flagMap.embeds,
      commands: flagMap.commands,
      edited: flagMap.edited,
      deleted,
      images: flagMap.images,
      videos: flagMap.videos,
      gifs: flagMap.gifs,
      audio: flagMap.audio,
      files: flagMap.files,
      links: flagMap.links,
      stickers: flagMap.stickers,
    },
  };
}

function buildReactions(db: DB, range: RangeInfo, memberMap: Map<string, MemberRow>): ReactionsInfo {
  const totals = get<{ total: number; uniq: number }>(
    db,
    `SELECT COALESCE(SUM(delta), 0) AS total, COUNT(DISTINCT CASE WHEN delta > 0 THEN emoji_key END) AS uniq
     FROM reaction_events WHERE local_day BETWEEN ? AND ? AND reactor_is_bot = 0`,
    range.from,
    range.to,
  );
  const total = Math.max(0, Number(totals?.total ?? 0));
  const topRows = all<{ emoji_key: string; emoji_name: string; emoji_id: string | null; v: number }>(
    db,
    `SELECT emoji_key, MAX(emoji_name) AS emoji_name, MAX(emoji_id) AS emoji_id, SUM(delta) AS v
     FROM reaction_events WHERE local_day BETWEEN ? AND ? AND reactor_is_bot = 0
     GROUP BY emoji_key HAVING SUM(delta) > 0 ORDER BY v DESC LIMIT 8`,
    range.from,
    range.to,
  );
  const top = topRows.map((r) => ({
    key: r.emoji_key,
    name: r.emoji_name,
    emojiId: r.emoji_id || null,
    url: customEmojiUrl(r.emoji_id),
    count: Number(r.v),
    share: share(Number(r.v), total),
  }));
  const giverRows = all<{ reactor_id: string; v: number }>(
    db,
    `SELECT reactor_id, SUM(delta) AS v FROM reaction_events
     WHERE local_day BETWEEN ? AND ? AND reactor_is_bot = 0 AND reactor_id IS NOT NULL
     GROUP BY reactor_id HAVING SUM(delta) > 0 ORDER BY v DESC LIMIT 5`,
    range.from,
    range.to,
  );
  const receiverRows = all<{ author_id: string; v: number }>(
    db,
    `SELECT author_id, SUM(delta) AS v FROM reaction_events
     WHERE local_day BETWEEN ? AND ? AND reactor_is_bot = 0 AND author_is_bot = 0 AND author_id IS NOT NULL
     GROUP BY author_id HAVING SUM(delta) > 0 ORDER BY v DESC LIMIT 5`,
    range.from,
    range.to,
  );
  return {
    total,
    uniqueEmojis: Number(totals?.uniq ?? 0),
    top,
    topGivers: giverRows.map((r) => ({ member: memberRef(memberMap.get(r.reactor_id), r.reactor_id), count: Number(r.v) })),
    topReceivers: receiverRows.map((r) => ({ member: memberRef(memberMap.get(r.author_id), r.author_id), count: Number(r.v) })),
  };
}

function buildMembership(
  db: DB,
  time: TimeHelpers,
  range: RangeInfo,
  buckets: Bucket[],
  membership: MembershipCalc,
  series: SeriesPoint[],
): MembershipInfo {
  const current = Number(
    get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM members WHERE is_bot = 0 AND is_current = 1')?.c ?? 0,
  );
  const bots = Number(get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM members WHERE is_bot = 1')?.c ?? 0);
  let joined = 0;
  let left = 0;
  let d = range.from;
  let guard = 0;
  while (d <= range.to && guard < 4000) {
    guard++;
    joined += membership.joinedByDay.get(d) ?? 0;
    left += membership.leftByDay.get(d) ?? 0;
    d = addDaysPure(d, 1);
  }
  const recentRows = all<MemberRow & { joined_at: number }>(
    db,
    `SELECT * FROM members WHERE is_bot = 0 AND is_current = 1 AND joined_at IS NOT NULL
     ORDER BY joined_at DESC LIMIT 8`,
  );
  const sinceMeta = Number(get<{ value: string }>(db, "SELECT value FROM meta WHERE key = 'tracking_since'")?.value ?? NaN);
  return {
    current,
    joined,
    left,
    net: joined - left,
    bots,
    recent: recentRows.map((m) => ({
      id: m.id,
      name: memberDisplayName(m),
      avatarUrl: avatarUrl(m.id, m.avatar),
      joinedAt: m.joined_at,
      isBot: false,
    })),
    series: series.map((p) => ({ day: p.day, label: p.label, members: p.members, joined: p.joins, left: p.leaves })),
    trackingSince: Number.isFinite(sinceMeta) ? sinceMeta : null,
  };
}

export function buildDashboard(
  db: DB,
  time: TimeHelpers,
  key: RangeKey,
  live: LiveInfo,
  now = Date.now(),
): DashboardResponse {
  const range = resolveRange(db, time, key, now);
  const buckets = buildBuckets(range.from, range.to, range.granularity);
  const memberMap = new Map(all<MemberRow>(db, 'SELECT * FROM members').map((m) => [m.id, m]));

  const cur = sumDaily(db, range.from, range.to);
  const curActive = countActiveMembers(db, time, range.from, range.to);
  let prevMessages: number | null = null;
  let prevVoice: number | null = null;
  let prevReactions: number | null = null;
  let prevActive: number | null = null;
  if (range.prevFrom && range.prevTo) {
    const prev = sumDaily(db, range.prevFrom, range.prevTo);
    prevMessages = prev.messages;
    prevVoice = prev.voiceSeconds;
    prevReactions = prev.reactions;
    prevActive = countActiveMembers(db, time, range.prevFrom, range.prevTo);
  }

  // Daily series + membership
  const membership = computeMembership(db, time, range.from, range.to, buckets);
  const series = buildSeries(db, time, range, buckets, membership);
  const peakRow = get<{ local_day: string; messages: number }>(
    db,
    `SELECT local_day, messages FROM daily_stats WHERE local_day BETWEEN ? AND ? AND messages > 0 ORDER BY messages DESC, local_day ASC LIMIT 1`,
    range.from,
    range.to,
  );
  const membersTotal = Number(
    get<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM members WHERE is_bot = 0 AND is_current = 1')?.c ?? 0,
  );
  const firstDay = get<{ d: string | null }>(
    db,
    `SELECT MIN(local_day) AS d FROM daily_stats WHERE local_day BETWEEN ? AND ? AND (messages > 0 OR voice_seconds > 0 OR reactions > 0 OR active_members > 0)`,
    range.from,
    range.to,
  )?.d ?? null;
  const anyStats = get<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM daily_stats WHERE local_day BETWEEN ? AND ? AND (messages > 0 OR voice_seconds > 0 OR reactions > 0 OR active_members > 0)`,
    range.from,
    range.to,
  );
  const lastMessage = get<{ ts: number | null }>(db, 'SELECT MAX(created_at) AS ts FROM messages WHERE deleted_at IS NULL')?.ts ?? null;
  const sinceMeta = Number(get(db, "SELECT value FROM meta WHERE key = 'tracking_since'")?.value ?? NaN);

  const overview: OverviewStats = {
    messages: delta(cur.messages, prevMessages),
    activeMembers: delta(curActive, prevActive),
    membersTotal,
    voiceSeconds: delta(cur.voiceSeconds, prevVoice),
    reactions: delta(Math.max(0, cur.reactions), prevReactions === null ? null : Math.max(0, prevReactions)),
    peak: peakRow ? { day: peakRow.local_day, label: monthDay(peakRow.local_day), messages: Number(peakRow.messages) } : null,
    avgMessagesPerDay: range.days > 0 ? Math.round((cur.messages / range.days) * 10) / 10 : 0,
    trackingSince: Number.isFinite(sinceMeta) ? time.localDay(sinceMeta) : null,
    firstDayWithData: firstDay,
    lastMessageAt: lastMessage,
  };

  const heatmap = buildHeatmap(db, range);

  // Voice aggregation over the selected range
  const rangeStartMs = time.dayStartMs(range.from);
  const rangeEndMs = time.dayStartMs(addDaysPure(range.to, 1));
  const voiceAgg = aggregateVoice(fetchSessions(db, rangeStartMs, rangeEndMs), rangeStartMs, rangeEndMs, time, now);
  const voice: VoiceInfo = {
    totalSeconds: voiceAgg.totalSeconds,
    sessions: voiceAgg.sessions,
    peakConcurrent: voiceAgg.peakConcurrent,
    activeMembers: voiceAgg.activeUsers.size,
    topMembers: [...voiceAgg.userSeconds.entries()]
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([uid, seconds]) => ({ member: memberRef(memberMap.get(uid), uid), seconds })),
    topChannels: [...voiceAgg.channelSeconds.entries()]
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([cid, seconds]) => ({ id: cid, name: channelName(db, cid), seconds })),
  };

  const members = buildMembers(db, time, range, memberMap, voiceAgg);
  const channels = buildChannels(db, range, voiceAgg, cur.messages);
  const messageTypes = buildMessageTypes(db, range);
  const reactions = buildReactions(db, range, memberMap);
  const membershipInfo = buildMembership(db, time, range, buckets, membership, series);

  const hasData =
    cur.messages > 0 || curActive > 0 || membersTotal > 0 || Boolean(anyStats && anyStats.c > 0) || cur.voiceSeconds > 0 || cur.reactions > 0;

  return {
    generatedAt: now,
    range,
    guild: guildInfo(db),
    timezone: time.tz,
    hasData,
    overview,
    series,
    heatmap,
    live,
    members,
    channels,
    voice,
    messageTypes,
    reactions,
    membership: membershipInfo,
  };
}

function channelName(db: DB, id: string): string {
  const row = get<{ name: string }>(db, 'SELECT name FROM channels WHERE id = ?', id);
  return row?.name ?? 'unknown-channel';
}

export { markDirty, dayNameShortLong, monthDayYear, pad2, weekStart, voiceOverlapMs };
