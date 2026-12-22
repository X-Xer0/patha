/** Formatting + date helpers (browser side). All displayed wall-clock times use IST. */

export const IST = 'Asia/Kolkata';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function compact(n: number): string {
  return n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'k' : fmt(n);
}

export function pct(part: number, total: number): string {
  if (!total) return '0%';
  const v = (part / total) * 100;
  return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + '%';
}

/** Seconds → "18h 30m" (or "42m", "0m"). */
export function hm(totalSeconds: number): string {
  const totalMinutes = Math.max(0, Math.round(totalSeconds / 60));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return m + 'm';
  return h + 'h' + (m ? ' ' + pad2(m) + 'm' : '');
}

/** Seconds → hours number with one decimal. */
export function hoursOf(totalSeconds: number): number {
  return Math.round((totalSeconds / 3600) * 10) / 10;
}

/** Hours → "18.5h" or "18h 30m"-style compact axis label. */
export function hoursLabel(hours: number): string {
  return (Math.round(hours * 10) / 10) + 'h';
}

// ---------------------------------------------------------------------------
// Calendar-day helpers (day strings are YYYY-MM-DD in IST, treated as plain dates)
// ---------------------------------------------------------------------------

function dayDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function monthDay(day: string): string {
  if (!day) return '';
  const d = dayDate(day);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function monthDayYear(day: string): string {
  if (!day) return '';
  const d = dayDate(day);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function weekdayShort(day: string): string {
  const d = dayDate(day);
  return DAYS[(d.getUTCDay() + 6) % 7];
}

export function weekdayLong(day: string): string {
  const d = dayDate(day);
  return DAYS_LONG[(d.getUTCDay() + 6) % 7];
}

/** "Sat, Dec 19" */
export function weekdayDay(day: string): string {
  if (!day) return '';
  return `${weekdayShort(day)}, ${monthDay(day)}`;
}

/** "Saturday, December 19" style (plain, for tooltips). */
export function fullDayLabel(day: string): string {
  if (!day) return '';
  return `${weekdayLong(day)}, ${monthDay(day)}`;
}

export function dayLabelForPoint(p: { day: string; endDay: string }, granularity: 'day' | 'week'): string {
  if (granularity === 'week') {
    return p.day === p.endDay ? `Week of ${monthDay(p.day)}` : `Week of ${monthDay(p.day)} – ${monthDay(p.endDay)}`;
  }
  return fullDayLabel(p.day);
}

export function dayName(dow: number): string {
  return DAYS[((dow % 7) + 7) % 7];
}

export function dayNameLong(dow: number): string {
  return DAYS_LONG[((dow % 7) + 7) % 7];
}

export { MONTHS, DAYS, DAYS_LONG };

// ---------------------------------------------------------------------------
// IST wall-clock formatting from epoch ms
// ---------------------------------------------------------------------------

export interface IstParts {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

let partsFmt: Intl.DateTimeFormat | null = null;
function getPartsFmt(): Intl.DateTimeFormat {
  if (!partsFmt) {
    partsFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: IST,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  }
  return partsFmt;
}

export function istParts(ts: number | Date): IstParts {
  const p = getPartsFmt().formatToParts(ts instanceof Date ? ts : new Date(ts));
  const get = (type: string) => Number(p.find((x) => x.type === type)?.value ?? 0);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
}

/** "21:47:03" in IST. */
export function clockIST(ts: number | Date = Date.now()): string {
  const p = istParts(ts);
  return `${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}`;
}

/** "21:47" in IST. */
export function hmIST(ts: number | Date = Date.now()): string {
  const p = istParts(ts);
  return `${pad2(p.h)}:${pad2(p.mi)}`;
}

/** "Dec 21, 2026 · 21:47 IST" */
export function dateTimeIST(ts: number | null | undefined): string {
  if (!ts) return '—';
  const p = istParts(ts);
  return `${MONTHS[p.m - 1]} ${p.d}, ${p.y} · ${pad2(p.h)}:${pad2(p.mi)} IST`;
}

/** "Dec 21" */
export function shortDateIST(ts: number | null | undefined): string {
  if (!ts) return '—';
  const p = istParts(ts);
  return `${MONTHS[p.m - 1]} ${p.d}`;
}

/** "Dec 21, 2026" */
export function longDateIST(ts: number | null | undefined): string {
  if (!ts) return '—';
  const p = istParts(ts);
  return `${MONTHS[p.m - 1]} ${p.d}, ${p.y}`;
}

/** Relative time, e.g. "just now", "4 min ago", "3 hr ago", "2 days ago", then a date. */
export function timeAgo(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return '—';
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const days = Math.round(hr / 24);
  if (days < 14) return days === 1 ? '1 day ago' : `${days} days ago`;
  return shortDateIST(ts);
}

/** Whole days between a timestamp and today (IST), used for "joined X". */
export function joinedAgo(ts: number, now = Date.now()): string {
  const a = istParts(ts);
  const b = istParts(now);
  const da = Date.UTC(a.y, a.m - 1, a.d);
  const db = Date.UTC(b.y, b.m - 1, b.d);
  const days = Math.round((db - da) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  const months = Math.round(days / 30.44);
  if (months < 12) return months === 1 ? '1 month ago' : `${months} months ago`;
  const years = Math.floor(days / 365.25);
  const remMonths = Math.round((days - years * 365.25) / 30.44);
  if (remMonths <= 0) return years === 1 ? '1 year ago' : `${years} years ago`;
  return `${years}y ${remMonths}m ago`;
}
