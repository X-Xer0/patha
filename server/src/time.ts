/**
 * Timezone + date helpers. All buckets shown on the dashboard are computed in the
 * configured reporting timezone (default Asia/Kolkata) from UTC epoch milliseconds.
 */

export interface TimeHelpers {
  tz: string;
  localDay(ts: number): string;
  localHour(ts: number): number;
  localDow(ts: number): number;
  dayStartMs(day: string): number;
  addDays(day: string, n: number): string;
  diffDays(from: string, to: string): number;
  today(): string;
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_NAMES_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function createTime(tz: string): TimeHelpers {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    throw new Error(`Invalid timezone: ${tz}`);
  }

  const cache = new Map<number, { day: string; hour: number; offsetMs: number }>();

  function parts(ts: number) {
    const p = fmt.formatToParts(new Date(ts));
    const get = (type: string) => Number(p.find((x) => x.type === type)?.value ?? 0);
    return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
  }

  /** Offset of local wall-clock time from UTC at instant ts, in ms (e.g. +5:30 → 19800000). */
  function offsetMs(ts: number): number {
    const q = parts(ts);
    const asUtc = Date.UTC(q.y, q.m - 1, q.d, q.h, q.mi, q.s);
    return asUtc - Math.floor(ts / 1000) * 1000;
  }

  function localDay(ts: number): string {
    // Cache in 15-minute UTC buckets: every real timezone offset is a multiple of 15 minutes,
    // so a local calendar day never changes inside one bucket.
    const bucket = Math.floor(ts / 900_000);
    const cached = cache.get(bucket);
    if (cached) return cached.day;
    const q = parts(ts);
    const day = `${String(q.y).padStart(4, '0')}-${String(q.m).padStart(2, '0')}-${String(q.d).padStart(2, '0')}`;
    if (cache.size > 5000) cache.clear();
    cache.set(bucket, { day, hour: q.h, offsetMs: 0 });
    return day;
  }

  function localHour(ts: number): number {
    return parts(ts).h;
  }

  function localDow(ts: number): number {
    const day = localDay(ts);
    const jsDow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
    return (jsDow + 6) % 7;
  }

  function dayStartMs(day: string): number {
    // First guess: local midnight treated as UTC. Refine once with the real offset.
    const guess = Date.parse(`${day}T00:00:00Z`);
    let candidate = guess - offsetMs(guess);
    // Refine in case the guess landed across a DST boundary.
    const refined = guess - offsetMs(candidate);
    if (refined !== candidate) candidate = refined;
    return candidate;
  }

  function addDays(day: string, n: number): string {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function diffDays(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  }

  return {
    tz,
    localDay,
    localHour,
    localDow,
    dayStartMs,
    addDays,
    diffDays,
    today: () => localDay(Date.now()),
  };
}

/** Pure date-string helpers (calendar dates, no timezone math). */
export function monthDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function monthDayYear(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function dayNameLong(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return DAY_NAMES_LONG[(d.getUTCDay() + 6) % 7];
}

export function dayNameShort(dow: number): string {
  return DAY_NAMES[((dow % 7) + 7) % 7];
}

export function dayNameShortLong(dow: number): string {
  return DAY_NAMES_LONG[((dow % 7) + 7) % 7];
}

export function monthDayWithWeekday(day: string): string {
  return `${dayNameShort((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)}, ${monthDay(day)}`;
}

/** Monday of the week containing `day`. */
export function weekStart(day: string): string {
  const jsDow = new Date(`${day}T00:00:00Z`).getUTCDay();
  const diff = (jsDow + 6) % 7;
  return addDaysPure(day, -diff);
}

export function addDaysPure(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function rangeLabel(from: string, to: string): string {
  const fy = from.slice(0, 4);
  const ty = to.slice(0, 4);
  if (fy === ty) return `${monthDay(from)} – ${monthDay(to)}, ${ty}`;
  return `${monthDayYear(from)} – ${monthDayYear(to)}`;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}
