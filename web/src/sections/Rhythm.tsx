import type { CSSProperties } from 'react';
import type { DashboardResponse } from '../../../server/src/types';
import { Panel } from '../components/Panel';
import { RANGE_WORD } from '../lib/derive';
import { dayName, dayNameLong, fmt, pad2 } from '../lib/format';

const RAMP = ['#241E4E', '#3A368F', '#5658D6', '#8C93FF', '#C9A7FF', '#FFB86B', '#FFD7A3'];
const THRESHOLDS = [0.035, 0.1, 0.22, 0.38, 0.56, 0.78];

function binOf(v: number, max: number): number {
  if (v <= 0 || max <= 0) return 0;
  const r = v / max;
  let b = 0;
  for (const t of THRESHOLDS) if (r >= t) b++;
  return Math.min(RAMP.length - 1, Math.max(1, b));
}

interface RhythmProps {
  data: DashboardResponse;
}

export function Rhythm({ data }: RhythmProps) {
  const { heatmap, range } = data;
  const hasAny = heatmap.total > 0 && heatmap.max > 0;
  const topSlots = heatmap.top.slice(0, 3);
  const isTop = (d: number, h: number) => topSlots.some((t) => t.dow === d && t.hour === h);
  const max = Math.max(1, heatmap.max);

  const dowTotals = heatmap.grid.map((row) => row.reduce((a, b) => a + b, 0));
  const hourTotals = Array.from({ length: 24 }, (_, h) => heatmap.grid.reduce((a, row) => a + (row[h] ?? 0), 0));
  const busiestDaySum = heatmap.busiestDay !== null ? dowTotals[heatmap.busiestDay] ?? 0 : 0;
  const busiestHourSum = heatmap.busiestHour !== null ? hourTotals[heatmap.busiestHour] ?? 0 : 0;

  const srSummary = hasAny
    ? `Heatmap of messages by weekday and hour in IST. Busiest slots: ${topSlots
        .map((t) => `${dayNameLong(t.dow)} ${pad2(t.hour)}:00 with ${fmt(t.value)} messages`)
        .join('; ')}.`
    : 'No messages recorded in this period.';

  const sub = hasAny
    ? `Messages by weekday and hour in IST. Brighter cells mean more messages${
        heatmap.nightShare > 0 ? `; ${heatmap.nightShare}% were sent between 21:00 and 00:59` : ''
      }.`
    : 'Messages by weekday and hour in IST. Brighter cells mean more messages.';

  return (
    <Panel
      id="rhythm"
      sid="02"
      title="Activity by hour"
      right={
        <>
          Messages · weekday × hour <b>· IST</b>
        </>
      }
    >
      <div className="sec-intro">
        <div>
          <h2>When the server is active.</h2>
          <p className="sub">{sub}</p>
        </div>
        <div className="rt">
          {hasAny && heatmap.busiestDay !== null && heatmap.busiestHour !== null ? (
            <>
              Busiest day <b>{dayName(heatmap.busiestDay)}</b> · <b>{fmt(busiestDaySum)}</b> msgs
              <br />
              Busiest hour <b>{pad2(heatmap.busiestHour)}:00</b> · <b>{fmt(busiestHourSum)}</b> msgs
            </>
          ) : (
            <>No messages yet</>
          )}
        </div>
      </div>

      {hasAny ? (
        <div className="matrix">
          <p className="sr-only">{srSummary}</p>
          <div aria-hidden="true">
            <div className="hm-hours">
              {Array.from({ length: 24 }, (_, h) => (
                <span key={h}>{h % 3 === 0 ? pad2(h) : ''}</span>
              ))}
            </div>
            {heatmap.grid.map((row, d) => (
              <div className="hm-row" key={d}>
                <span className="hm-day">{dayName(d)}</span>
                <div className="hm-cells">
                  {row.map((v, h) => {
                    const b = binOf(v, max);
                    const color = RAMP[b];
                    const label = `${dayNameLong(d)} ${pad2(h)}:00 — ${fmt(v)} ${v === 1 ? 'message' : 'messages'}`;
                    const style = { '--hm-bg': color, backgroundColor: color } as CSSProperties;
                    const cls = `hm-cell${v <= 0 ? ' hm-zero' : ''}${isTop(d, h) ? ' hm-top' : ''}`;
                    return <span className={cls} style={style} title={label} key={h} />;
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="hm-tops" aria-hidden="true">
            {topSlots.map((t, i) => (
              <span key={i}>
                {String(i + 1).padStart(2, '0')} · {dayName(t.dow).toUpperCase()} {pad2(t.hour)}:00 — {fmt(t.value)}
              </span>
            ))}
          </div>
          <div className="matrix-foot">
            <span>
              Low{' '}
              <span className="ramp" aria-hidden="true">
                {RAMP.map((c) => (
                  <i key={c} style={{ background: c }} />
                ))}
              </span>{' '}
              High <span style={{ color: 'var(--peach)', marginLeft: 10 }}>◻ Peach ring = top 3</span>
            </span>
            <span>168 cells · {RANGE_WORD[range.key]}</span>
          </div>
        </div>
      ) : (
        <p className="empty">No messages recorded in this period, so there is no hourly pattern to show yet.</p>
      )}
    </Panel>
  );
}
