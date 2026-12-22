import { describe, expect, it } from 'vitest';
import {
  addDaysPure,
  createTime,
  dayNameLong,
  monthDay,
  monthDayWithWeekday,
  monthDayYear,
  rangeLabel,
  weekStart,
} from '../server/src/time.js';

describe('createTime — Asia/Kolkata', () => {
  const time = createTime('Asia/Kolkata');

  it('handles the half-hour IST midnight without cache bleed', () => {
    // 18:29:59 UTC = 23:59:59 IST; 18:30 UTC = 00:00 IST next day.
    expect(time.localDay(Date.UTC(2026, 11, 21, 18, 29, 59))).toBe('2026-12-21');
    expect(time.localDay(Date.UTC(2026, 11, 21, 18, 30, 0))).toBe('2026-12-22');
    // Regression: a 1-hour cache bucket used to leak 18:15 across the 18:30 boundary.
    expect(time.localDay(Date.UTC(2026, 11, 21, 18, 15, 0))).toBe('2026-12-21');
    expect(time.localDay(Date.UTC(2026, 11, 21, 18, 30, 1))).toBe('2026-12-22');
    expect(time.localDay(Date.UTC(2026, 11, 21, 18, 44, 59))).toBe('2026-12-22');
  });

  it('reports local hours in 24-hour form', () => {
    expect(time.localHour(Date.UTC(2026, 11, 21, 18, 29))).toBe(23);
    expect(time.localHour(Date.UTC(2026, 11, 21, 18, 30))).toBe(0);
    expect(time.localHour(Date.UTC(2026, 11, 21, 12, 0))).toBe(17); // 17:30 IST
  });

  it('numbers weekdays Monday = 0 through Sunday = 6', () => {
    expect(time.localDow(Date.UTC(2026, 11, 21, 12, 0))).toBe(0); // Monday
    expect(time.localDow(Date.UTC(2026, 11, 20, 12, 0))).toBe(6); // Sunday
    expect(time.localDow(Date.UTC(2026, 11, 19, 12, 0))).toBe(5); // Saturday
  });

  it('computes local midnight for a day string', () => {
    expect(new Date(time.dayStartMs('2026-12-22')).toISOString()).toBe('2026-12-21T18:30:00.000Z');
    expect(new Date(time.dayStartMs('2026-12-21')).toISOString()).toBe('2026-12-20T18:30:00.000Z');
    expect(time.localDay(time.dayStartMs('2026-01-01'))).toBe('2026-01-01');
  });

  it('adds days and diffs calendar dates', () => {
    expect(time.addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(time.addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(time.diffDays('2026-11-22', '2026-12-21')).toBe(29);
    expect(time.diffDays('2026-12-21', '2026-11-22')).toBe(-29);
  });

  it('rejects invalid timezones', () => {
    expect(() => createTime('Not/AZone')).toThrow(/Invalid timezone/);
  });
});

describe('createTime — DST boundaries', () => {
  it('uses the correct offset on both sides of a DST change', () => {
    const ny = createTime('America/New_York');
    // US DST starts 2026-03-08: 05:00 UTC before, 04:00 UTC after.
    expect(new Date(ny.dayStartMs('2026-03-08')).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(new Date(ny.dayStartMs('2026-03-09')).toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(ny.localDay(Date.UTC(2026, 2, 8, 4, 59))).toBe('2026-03-07');
    expect(ny.localDay(Date.UTC(2026, 2, 8, 5, 0))).toBe('2026-03-08');
  });
});

describe('pure date helpers', () => {
  it('formats ranges', () => {
    expect(monthDay('2026-12-21')).toBe('Dec 21');
    expect(monthDayYear('2026-12-21')).toBe('Dec 21, 2026');
    expect(dayNameLong('2026-12-21')).toBe('Monday');
    expect(monthDayWithWeekday('2026-12-19')).toBe('Sat, Dec 19');
    expect(rangeLabel('2026-11-22', '2026-12-21')).toBe('Nov 22 – Dec 21, 2026');
    expect(rangeLabel('2025-12-20', '2026-01-03')).toBe('Dec 20, 2025 – Jan 3, 2026');
  });

  it('finds the Monday of a week', () => {
    expect(weekStart('2026-12-21')).toBe('2026-12-21');
    expect(weekStart('2026-12-27')).toBe('2026-12-21');
    expect(addDaysPure('2026-12-21', 7)).toBe('2026-12-28');
  });
});
