import { useMemo } from 'react';
import type { DashboardResponse } from '../../../server/src/types';
import { Avatar } from '../components/Avatar';
import { ChartBox } from '../components/ChartBox';
import { Panel } from '../components/Panel';
import { lineChartSvg, type LineOpts } from '../lib/charts';
import { RANGE_UPPER, RANGE_WORD } from '../lib/derive';
import { compact, dayLabelForPoint, fmt, joinedAgo, longDateIST } from '../lib/format';

interface MembershipProps {
  data: DashboardResponse;
  now: number;
}

export function Membership({ data, now }: MembershipProps) {
  const { membership: m, range } = data;
  const granularity = range.granularity;
  const rangeWord = RANGE_WORD[range.key];
  const isRolling = range.key !== 'all';

  const labels = useMemo(() => m.series.map((p) => p.label), [m.series]);
  const fullLabels = useMemo(
    () => m.series.map((p) => dayLabelForPoint({ day: p.day, endDay: p.day }, granularity)),
    [m.series, granularity],
  );

  const chart = useMemo(() => {
    const values = m.series.map((p) => p.members);
    const opts: LineOpts = {
      values,
      labels,
      fullLabels,
      width: 640,
      height: 170,
      padL: 40,
      padR: 16,
      padT: 16,
      padB: 28,
      color: 'var(--mint)',
      fillOpacity: 0.16,
      strokeWidth: 2,
      showPeak: false,
      showAvg: false,
      yTicks: 3,
      xTickCount: values.length > 45 ? 6 : values.length > 14 ? 5 : values.length > 7 ? 4 : Math.max(2, values.length),
      yFormat: (v) => compact(Math.round(v)),
      tipFormat: (v) => fmt(v),
      tipUnit: 'members',
      ariaLabel: `Member count over time, ${range.label}`,
    };
    return lineChartSvg(opts);
  }, [m.series, labels, fullLabels, range.label]);

  const hasSeries = m.series.length > 0;
  const netSign = m.net > 0 ? '+' : '';
  const netCls = m.net > 0 ? 'pos' : m.net < 0 ? 'neg' : '';

  let sub: string;
  if (!isRolling) {
    sub = m.trackingSince
      ? `Human members since tracking began on ${longDateIST(m.trackingSince)}.`
      : 'Human members over time. Join and leave counts are recorded from launch.';
  } else if (m.joined === 0 && m.left === 0) {
    sub = `No members joined or left in the ${rangeWord}.`;
  } else {
    sub = `${m.joined} ${m.joined === 1 ? 'member' : 'members'} joined and ${m.left} left in the ${rangeWord} (net ${netSign}${m.net}).`;
  }

  return (
    <Panel
      id="membership"
      sid="09"
      title="Membership"
      right={
        <>
          <b>{fmt(m.current)}</b> {m.current === 1 ? 'member' : 'members'} · net {netSign}
          {m.net} · {RANGE_UPPER[range.key]}
        </>
      }
    >
      <div className="sec-intro">
        <div>
          <h2>Server membership.</h2>
          <p className="sub">{sub}</p>
        </div>
      </div>

      {hasSeries && m.current > 0 ? (
        <div className="chartbox">
          <ChartBox chart={chart} />
        </div>
      ) : (
        <p className="empty">No membership history recorded yet.</p>
      )}

      <div className="roll">
        <div className="trio">
          <div className="trio-item">
            <b className={m.joined > 0 ? 'pos' : undefined}>{m.joined > 0 ? '+' : ''}{fmt(m.joined)}</b>
            <span>Joined</span>
          </div>
          <div className="trio-item">
            <b className={m.left > 0 ? 'neg' : undefined}>{m.left > 0 ? '−' : ''}{fmt(m.left)}</b>
            <span>Left</span>
          </div>
          <div className="trio-item">
            <b className={netCls || undefined}>
              {netSign}
              {fmt(m.net)}
            </b>
            <span>Net change</span>
          </div>
        </div>

        <div className="arrivals">
          <div className="mini-h">Recent joins</div>
          {m.recent.length > 0 ? (
            <div className="arr-chips">
              {m.recent.slice(0, 8).map((r) => (
                <span className="arr" key={r.id} title={`${r.name} · joined ${longDateIST(r.joinedAt)}`}>
                  <Avatar name={r.name} url={r.avatarUrl} size={24} />
                  <span className="arr-n">{r.name}</span>
                  <span className="arr-d">{joinedAgo(r.joinedAt, now)}</span>
                </span>
              ))}
            </div>
          ) : (
            <p className="mini-empty">No joins recorded yet.</p>
          )}
        </div>

        <div className="roll-foot">
          <span>{m.trackingSince ? `Tracking since ${longDateIST(m.trackingSince)} IST` : 'Tracking start not recorded'}</span>
          <span>{m.bots > 0 ? `${fmt(m.bots)} ${m.bots === 1 ? 'bot' : 'bots'} excluded` : 'Bots excluded'}</span>
        </div>
      </div>
    </Panel>
  );
}
