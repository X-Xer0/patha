import { useMemo, useState } from 'react';
import type { DashboardResponse, LiveInfo, RangeKey } from '../../../server/src/types';
import { ChartBox } from '../components/ChartBox';
import { IstClock } from '../components/IstClock';
import { lineChartSvg, sparklineSvg, type LineOpts } from '../lib/charts';
import { deltaClass, deltaView, metricUnit, RANGE_OPTIONS, RANGE_UPPER, RANGE_WORD } from '../lib/derive';
import { compact, dayLabelForPoint, fmt, hm, timeAgo, weekdayDay } from '../lib/format';

type HeroMetric = 'messages' | 'voice' | 'reactions';

const HERO_METRICS: { key: HeroMetric; label: string }[] = [
  { key: 'messages', label: 'Messages' },
  { key: 'voice', label: 'Voice time' },
  { key: 'reactions', label: 'Reactions' },
];

const METRIC_COLOR: Record<HeroMetric, string> = {
  messages: 'var(--peri)',
  voice: 'var(--peach)',
  reactions: 'var(--rose)',
};

interface OverviewProps {
  data: DashboardResponse;
  live: LiveInfo;
  now: number;
  onRangeChange: (r: RangeKey) => void;
}

export function Overview({ data, live, now, onRangeChange }: OverviewProps) {
  const [metric, setMetric] = useState<HeroMetric>('messages');
  const [showTable, setShowTable] = useState(false);
  const { range, overview: ov, series } = data;
  const granularity = range.granularity;

  const labels = useMemo(() => series.map((p) => p.label), [series]);
  const fullLabels = useMemo(() => series.map((p) => dayLabelForPoint(p, granularity)), [series, granularity]);

  const chart = useMemo(() => {
    const values = series.map((p) =>
      metric === 'messages' ? p.messages : metric === 'voice' ? Math.round((p.voiceSeconds / 3600) * 10) / 10 : p.reactions,
    );
    const n = values.length;
    const maxV = n ? Math.max(...values) : 0;
    const avg = n ? values.reduce((a, b) => a + b, 0) / n : 0;
    const peakIdx = n ? values.indexOf(maxV) : -1;
    const per = granularity === 'week' ? 'WK' : 'DAY';
    const peakShort =
      metric === 'messages'
        ? `${fmt(maxV)} MSG`
        : metric === 'voice'
          ? `${(Math.round(maxV * 10) / 10).toFixed(1)} HRS`
          : `${fmt(maxV)} RXNS`;
    let peakLabel: string | null = null;
    if (maxV > 0 && peakIdx >= 0) {
      const p = series[peakIdx];
      const when = granularity === 'week' ? `WEEK OF ${p.label.toUpperCase()}` : weekdayDay(p.day).toUpperCase();
      peakLabel = `PEAK · ${when} · ${peakShort}`;
    }
    let avgLabel: string | null = null;
    if (avg > 0) {
      const avgTxt = metric === 'messages' ? fmt(avg) : metric === 'voice' ? avg.toFixed(1) + 'H' : fmt(avg);
      avgLabel = `AVG ${avgTxt} / ${per}`;
    }
    const opts: LineOpts = {
      values,
      labels,
      fullLabels,
      width: 1240,
      height: 300,
      padL: 54,
      padR: 26,
      padT: 42,
      padB: 34,
      color: METRIC_COLOR[metric],
      fillOpacity: 0.2,
      strokeWidth: 2.2,
      showAvg: true,
      showPeak: true,
      xTickCount: n > 45 ? 7 : n > 10 ? 6 : Math.max(2, n),
      avgLabel,
      peakLabel,
      yFormat: metric === 'voice' ? (v) => (Math.round(v * 10) / 10) + 'h' : (v) => compact(Math.round(v)),
      tipFormat: metric === 'voice' ? (v) => v.toFixed(1) : (v) => fmt(v),
      tipUnit: metricUnit(metric),
      ariaLabel: `${granularity === 'week' ? 'Weekly' : 'Daily'} ${metric === 'voice' ? 'voice hours' : metric} in ${range.label}`,
    };
    return lineChartSvg(opts);
  }, [series, metric, granularity, labels, fullLabels, range.label]);

  const totalLabel = `MESSAGES · ${RANGE_UPPER[range.key]}`;
  const vsText = ov.messages.previous === null ? 'all recorded history' : `vs previous ${range.days} days`;

  // Plain-English summary
  const curMsgs = ov.messages.current;
  const curActive = ov.activeMembers.current;
  const headline = !data.hasData
    ? 'No activity recorded yet'
    : curMsgs === 0 && curActive === 0
      ? `No messages in the ${RANGE_WORD[range.key]}`
      : null;

  const deckParts: string[] = [];
  if (data.hasData) {
    const d = ov.messages;
    if (d.previous !== null && d.diff !== null) {
      if (d.diff === 0) {
        deckParts.push(`Message volume is unchanged from the previous ${range.days} days.`);
      } else if (d.previous > 0 && d.pct !== null) {
        const p = Math.abs(d.pct);
        const pctText = (p >= 10 ? Math.round(p) : Math.round(p * 10) / 10) + '%';
        deckParts.push(`${d.diff > 0 ? 'Up' : 'Down'} ${pctText} from the previous ${range.days} days.`);
      } else {
        deckParts.push(`${d.diff > 0 ? 'Up' : 'Down'} by ${fmt(Math.abs(d.diff))} from the previous ${range.days} days.`);
      }
    }
    if (ov.peak && ov.peak.messages > 0) {
      const peakYear = ov.peak.day.slice(0, 4);
      const peakWhen = weekdayDay(ov.peak.day) + (peakYear !== range.to.slice(0, 4) ? `, ${peakYear}` : '');
      deckParts.push(`Busiest day: ${peakWhen} with ${fmt(ov.peak.messages)} messages.`);
    }
    if (ov.voiceSeconds.current > 0) {
      deckParts.push(`Voice time: ${hm(ov.voiceSeconds.current)}.`);
    } else {
      deckParts.push('No voice time recorded in this period.');
    }
  }

  const activeDelta = deltaView(ov.activeMembers, 'count');
  const msgDelta = deltaView(ov.messages, 'pct');
  const voiceDelta = deltaView(ov.voiceSeconds, 'pct');
  const reactDelta = deltaView(ov.reactions, 'pct');

  const sparks = useMemo(() => {
    const tail = series.slice(-14);
    return {
      messages: sparklineSvg(tail.map((p) => p.messages), 'var(--peri)'),
      active: sparklineSvg(tail.map((p) => p.activeMembers), 'var(--lilac)'),
      voice: sparklineSvg(tail.map((p) => p.voiceSeconds / 3600), 'var(--peach)'),
      reactions: sparklineSvg(tail.map((p) => p.reactions), 'var(--rose)'),
    };
  }, [series]);

  const onlineNow = live.online.online + live.online.idle + live.online.dnd;
  const caption = `${granularity === 'week' ? 'Weekly' : 'Daily'} ${metric === 'messages' ? 'messages' : metric === 'voice' ? 'voice hours' : 'reactions'} in IST (Asia/Kolkata) · ${range.label} · dashed line = average`;

  return (
    <section className="panel hero" id="activity" aria-label="Activity overview">
      <div className="strip">
        <span className="sid">01</span>
        <span className="stitle">Overview</span>
        <span className="sright">
          <span className="chiprow" role="group" aria-label="Time range">
            {RANGE_OPTIONS.map((o) => {
              const active = o.key === range.key;
              return (
                <button
                  key={o.key}
                  type="button"
                  className={active ? 'is-active' : undefined}
                  aria-pressed={active}
                  aria-label={o.aria}
                  onClick={() => onRangeChange(o.key)}
                >
                  {o.label}
                </button>
              );
            })}
          </span>
        </span>
      </div>

      <div className="ticker" aria-label="Live summary">
        <i className={`led${live.hasLive ? '' : live.bot.error ? ' err' : ' off'}`} aria-hidden="true" />
        <span>
          <IstClock /> IST
        </span>
        {live.hasLive ? (
          <>
            <span className="tsep">/</span>
            <span>
              <b>{onlineNow}</b> online
            </span>
            <span className="tsep">/</span>
            <span>
              <b>{live.inVoice}</b> in voice
            </span>
            <span className="tsep">/</span>
            <span>
              <b>{live.messagesPerMinute5.toFixed(1)}</b> msg/min
            </span>
          </>
        ) : (
          <>
            <span className="tsep">/</span>
            <span>Live tracking: {live.bot.configured ? 'not connected' : 'not configured'}</span>
          </>
        )}
        {ov.peak && ov.peak.messages > 0 ? (
          <>
            <span className="tsep">/</span>
            <span className="hot">▲ Peak {weekdayDay(ov.peak.day)} · {fmt(ov.peak.messages)}</span>
          </>
        ) : null}
        <span className="tright">Updated {timeAgo(data.generatedAt, now)}</span>
      </div>

      <div className="hero-main">
        <div className="hero-copy">
          <div className="k">
            {range.key === 'all' ? 'ALL TIME' : RANGE_UPPER[range.key]} · {range.label.toUpperCase()}
          </div>
          <h1>
            {headline !== null ? (
              headline
            ) : (
              <>
                <em>{fmt(curMsgs)}</em> {curMsgs === 1 ? 'message' : 'messages'} from <em>{fmt(curActive)}</em> active{' '}
                {curActive === 1 ? 'member' : 'members'}
              </>
            )}
          </h1>
          <p>
            {deckParts.length > 0
              ? deckParts.join(' ')
              : 'Counts will appear here once the Patha bot is running in the server and members start chatting.'}
          </p>
        </div>
        <div className="hero-total">
          <div className="tl">{totalLabel}</div>
          <div className="tv">
            <span>{fmt(ov.messages.current)}</span>
            <small>MSG</small>
          </div>
          <div className="td">
            <b className={msgDelta.cls === 'up' ? 'up' : msgDelta.cls === 'down' ? 'down' : 'flat'}>{msgDelta.text}</b>{' '}
            <span>{vsText}</span>
          </div>
        </div>
      </div>

      <div className="hero-chart">
        <ChartBox chart={chart} />
      </div>
      <div className="hero-foot">
        <span>{caption}</span>
        <span className="hero-tools">
          <span className="chiprow chiprow-sm" role="group" aria-label="Chart metric">
            {HERO_METRICS.map((m) => (
              <button
                key={m.key}
                type="button"
                className={metric === m.key ? 'is-active' : undefined}
                aria-pressed={metric === m.key}
                onClick={() => setMetric(m.key)}
              >
                {m.label}
              </button>
            ))}
          </span>
          <button
            type="button"
            className="linkbtn"
            aria-expanded={showTable}
            aria-controls="overview-table"
            onClick={() => setShowTable((v) => !v)}
          >
            {showTable ? 'Hide table ▴' : 'View as table ▾'}
          </button>
        </span>
      </div>

      {showTable ? (
        <div id="overview-table" className="datatable">
          <table>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Messages</th>
                <th scope="col">Voice time</th>
                <th scope="col">Reactions</th>
                <th scope="col">Active members</th>
              </tr>
            </thead>
            <tbody>
              {series.map((p, i) => (
                <tr key={p.day}>
                  <td>{fullLabels[i]}</td>
                  <td>{fmt(p.messages)}</td>
                  <td>{hm(p.voiceSeconds)}</td>
                  <td>{fmt(p.reactions)}</td>
                  <td>{fmt(p.activeMembers)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="readouts" aria-label="Key readouts">
        <div className="ro">
          <div className="rl">Messages</div>
          <div className="rv">
            <b>{fmt(ov.messages.current)}</b>
          </div>
          <div className="rd">
            <span className={deltaClass(ov.messages)}>{msgDelta.text}</span>
            <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: sparks.messages }} />
          </div>
        </div>
        <div className="ro">
          <div className="rl">Active members</div>
          <div className="rv">
            <b>
              {fmt(ov.activeMembers.current)}
              <small>
                {ov.activeMembers.current > ov.membersTotal
                  ? 'incl. former members'
                  : `of ${fmt(ov.membersTotal)}`}
              </small>
            </b>
          </div>
          <div className="rd">
            <span className={deltaClass(ov.activeMembers, 'count')}>{activeDelta.text}</span>
            <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: sparks.active }} />
          </div>
        </div>
        <div className="ro">
          <div className="rl">Voice time</div>
          <div className="rv">
            <b>{hm(ov.voiceSeconds.current)}</b>
          </div>
          <div className="rd">
            <span className={deltaClass(ov.voiceSeconds)}>{voiceDelta.text}</span>
            <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: sparks.voice }} />
          </div>
        </div>
        <div className="ro">
          <div className="rl">Reactions added</div>
          <div className="rv">
            <b>{fmt(ov.reactions.current)}</b>
          </div>
          <div className="rd">
            <span className={deltaClass(ov.reactions)}>{reactDelta.text}</span>
            <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: sparks.reactions }} />
          </div>
        </div>
      </div>
    </section>
  );
}
