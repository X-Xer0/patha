import type { RangeKey, StatDelta } from '../../../server/src/types';

export const RANGE_WORD: Record<RangeKey, string> = {
  '7d': 'last 7 days',
  '30d': 'last 30 days',
  '90d': 'last 90 days',
  all: 'all time',
};

export const RANGE_UPPER: Record<RangeKey, string> = {
  '7d': 'LAST 7 DAYS',
  '30d': 'LAST 30 DAYS',
  '90d': 'LAST 90 DAYS',
  all: 'ALL TIME',
};

export const RANGE_OPTIONS: { key: RangeKey; label: string; aria: string }[] = [
  { key: '7d', label: '7D', aria: 'Last 7 days' },
  { key: '30d', label: '30D', aria: 'Last 30 days' },
  { key: '90d', label: '90D', aria: 'Last 90 days' },
  { key: 'all', label: 'ALL', aria: 'All time' },
];

export interface DeltaView {
  text: string;
  cls: 'up' | 'down' | 'flat';
}

function pctStr(p: number): string {
  const a = Math.abs(p);
  return (a >= 10 ? Math.round(a) : Math.round(a * 10) / 10) + '%';
}

/** Human delta label: ▲/▼ with percentage (or raw count when no baseline exists). */
export function deltaView(d: StatDelta, kind: 'pct' | 'count' = 'pct'): DeltaView {
  if (d.previous === null || d.diff === null) return { text: 'All time', cls: 'flat' };
  if (d.diff === 0) return { text: 'No change', cls: 'flat' };
  const up = d.diff > 0;
  const arrow = up ? '▲' : '▼';
  if (kind === 'count') {
    return {
      text: `${arrow} ${up ? '+' : ''}${Math.abs(d.diff).toLocaleString('en-US')}`,
      cls: up ? 'up' : 'down',
    };
  }
  if (d.pct !== null && d.pct !== 0) {
    return { text: `${arrow} ${pctStr(d.pct)}`, cls: up ? 'up' : 'down' };
  }
  return {
    text: `${arrow} ${up ? '+' : ''}${Math.abs(d.diff).toLocaleString('en-US')}`,
    cls: up ? 'up' : 'down',
  };
}

export function deltaClass(d: StatDelta, kind: 'pct' | 'count' = 'pct'): string {
  const v = deltaView(d, kind);
  return v.cls === 'up' ? 'up' : v.cls === 'down' ? 'up down' : 'up flat';
}

/** Unit word for a series metric. */
export function metricUnit(metric: 'messages' | 'voice' | 'reactions'): string {
  return metric === 'messages' ? 'messages' : metric === 'voice' ? 'hours' : 'reactions';
}
