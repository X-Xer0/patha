import { useMemo } from 'react';
import type { DashboardResponse } from '../../../server/src/types';
import { Avatar } from '../components/Avatar';
import { ChartBox } from '../components/ChartBox';
import { Panel } from '../components/Panel';
import { barChartSvg, type BarOpts } from '../lib/charts';
import { RANGE_UPPER, RANGE_WORD } from '../lib/derive';
import { dateTimeIST, dayLabelForPoint, fmt, hm } from '../lib/format';

interface VoiceProps {
  data: DashboardResponse;
}

export function Voice({ data }: VoiceProps) {
  const { voice, series, range } = data;
  const granularity = range.granularity;
  const isWeek = granularity === 'week';

  const labels = useMemo(() => series.map((p) => p.label), [series]);
  const fullLabels = useMemo(() => series.map((p) => dayLabelForPoint(p, granularity)), [series, granularity]);

  const chart = useMemo(() => {
    const values = series.map((p) => Math.round((p.voiceSeconds / 3600) * 10) / 10);
    const opts: BarOpts = {
      values,
      labels,
      fullLabels,
      width: 720,
      height: 190,
      padL: 42,
      padR: 14,
      padT: 18,
      padB: 28,
      color: 'var(--peach)',
      peakColor: 'var(--peach)',
      barRatio: values.length > 31 ? 0.34 : 0.24,
      radius: 2,
      highlightPeak: true,
      yTicks: 3,
      xTickCount: values.length > 45 ? 7 : values.length > 14 ? 6 : values.length > 7 ? 5 : Math.max(2, values.length),
      yFormat: (v) => (Math.round(v * 10) / 10) + 'h',
      tipFormat: (v) => v.toFixed(1),
      tipUnit: 'hours',
      ariaLabel: `Voice hours per ${isWeek ? 'week' : 'day'}, ${range.label}`,
    };
    return barChartSvg(opts);
  }, [series, labels, fullLabels, range.label, isWeek]);

  const hasChart = chart.dataCount > 0 && voice.totalSeconds > 0;
  const topMembers = voice.topMembers;
  const topChannels = voice.topChannels;
  const avgSessionSec = voice.sessions > 0 ? voice.totalSeconds / voice.sessions : 0;

  let sub: string;
  if (voice.totalSeconds > 0) {
    const lead = topChannels[0];
    sub = `${hm(voice.totalSeconds)} across ${fmt(voice.sessions)} ${voice.sessions === 1 ? 'session' : 'sessions'} by ${voice.activeMembers} ${voice.activeMembers === 1 ? 'member' : 'members'}${
      lead ? `, mostly in ${lead.name}` : ''
    }.`;
  } else {
    sub = 'Voice time is counted from the moment the bot is connected to a voice channel.';
  }

  const totalChannelSeconds = topChannels.reduce((a, c) => a + c.seconds, 0);
  const otherBucket = Math.max(0, voice.totalSeconds - totalChannelSeconds);

  return (
    <Panel
      id="voice"
      sid="06"
      title="Voice"
      right={
        <>
          Hours per {isWeek ? 'week' : 'day'} · <b>{RANGE_UPPER[range.key]}</b>
        </>
      }
    >
      <div className="sec-intro">
        <div>
          <h2>Time spent in voice.</h2>
          <p className="sub">{sub}</p>
        </div>
      </div>

      <div className="vstats">
        <div className="vstat">
          <b>{hm(voice.totalSeconds)}</b>
          <span>Total voice time</span>
        </div>
        <div className="vstat">
          <b>{fmt(voice.peakConcurrent)}</b>
          <span>Peak in voice at once</span>
        </div>
        <div className="vstat">
          <b>{voice.sessions > 0 ? hm(avgSessionSec) : '—'}</b>
          <span>Average session</span>
        </div>
      </div>

      {hasChart ? (
        <div className="chartbox">
          <ChartBox chart={chart} />
        </div>
      ) : (
        <p className="empty">No voice time has been recorded in this period yet.</p>
      )}

      <div className="mini-cols">
        <div>
          <div className="mini-h">Most time in voice · {range.key === 'all' ? 'all time' : RANGE_WORD[range.key]}</div>
          {topMembers.length > 0 ? (
            <ul className="mini-list">
              {topMembers.map((m) => (
                <li key={m.member.id}>
                  <Avatar name={m.member.name} url={m.member.avatarUrl} size={22} />
                  <span className="nm" title={m.member.name}>
                    {m.member.name}
                  </span>
                  <span className="vv">{hm(m.seconds)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mini-empty">No voice sessions in this period.</p>
          )}
        </div>
        <div>
          <div className="mini-h">Voice channels used</div>
          {topChannels.length > 0 ? (
            <ul className="mini-list">
              {topChannels.map((c) => (
                <li key={c.id}>
                  <span className="nm" title={c.name}>
                    {c.name}
                  </span>
                  <span className="vv">{hm(c.seconds)}</span>
                </li>
              ))}
              {otherBucket > 60 ? (
                <li>
                  <span className="nm">Other channels</span>
                  <span className="vv">{hm(otherBucket)}</span>
                </li>
              ) : null}
            </ul>
          ) : (
            <p className="mini-empty">No voice channels used yet.</p>
          )}
          <div className="mini-h" style={{ marginTop: 14 }}>
            Tracked since
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text2)', letterSpacing: '0.02em' }}>
            {data.membership.trackingSince ? dateTimeIST(data.membership.trackingSince).toUpperCase() : 'Not recorded yet'}
          </div>
        </div>
      </div>
    </Panel>
  );
}
