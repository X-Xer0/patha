import { useMemo, useState } from 'react';
import type { DashboardResponse, LeaderRow } from '../../../server/src/types';
import { Avatar } from '../components/Avatar';
import { Panel } from '../components/Panel';
import { RANGE_WORD } from '../lib/derive';
import { fmt, hm, pct } from '../lib/format';

type MetricKey = 'messages' | 'voiceSeconds' | 'reactionsReceived' | 'activeDays';

const METRICS: { key: MetricKey; label: string; ribbon: string }[] = [
  { key: 'messages', label: 'Messages', ribbon: 'Most messages' },
  { key: 'voiceSeconds', label: 'Voice time', ribbon: 'Most voice time' },
  { key: 'reactionsReceived', label: 'Reactions received', ribbon: 'Most reacted' },
  { key: 'activeDays', label: 'Active days', ribbon: 'Most active days' },
];

function valueText(r: LeaderRow, k: MetricKey): string {
  switch (k) {
    case 'messages':
      return `${fmt(r.messages)} msgs`;
    case 'voiceSeconds':
      return hm(r.voiceSeconds);
    case 'reactionsReceived':
      return `${fmt(r.reactionsReceived)} received`;
    case 'activeDays':
      return `${r.activeDays} ${r.activeDays === 1 ? 'day' : 'days'}`;
  }
}

const RANK_LABEL: Record<MetricKey, string> = {
  messages: 'messages',
  voiceSeconds: 'voice time',
  reactionsReceived: 'reactions received',
  activeDays: 'active days',
};

interface MembersProps {
  data: DashboardResponse;
}

const COLLAPSED = 11;
const EXPANDED = 25;

export function Members({ data }: MembersProps) {
  const [metric, setMetric] = useState<MetricKey>('messages');
  const [showAll, setShowAll] = useState(false);
  const rows = data.members.rows;
  const rangeWord = RANGE_WORD[data.range.key];

  const sorted = useMemo(
    () =>
      rows
        .filter((r) => r[metric] > 0)
        .slice()
        .sort(
          (a, b) =>
            b[metric] - a[metric] || b.messages - a.messages || a.member.name.localeCompare(b.member.name),
        ),
    [rows, metric],
  );
  const total = sorted.reduce((a, r) => a + r[metric], 0);
  const max = sorted.length > 0 ? sorted[0][metric] : 1;

  const meta = METRICS.find((m) => m.key === metric)!;
  const top3 = sorted.slice(0, 3);
  const visibleRows = sorted.slice(3, showAll ? EXPANDED : COLLAPSED);
  const canExpand = sorted.length > COLLAPSED;

  const detail = (r: LeaderRow): string => {
    switch (metric) {
      case 'messages':
        return `${pct(r.messages, total)} of member messages`;
      case 'voiceSeconds':
        return `${pct(r.voiceSeconds, total)} of voice time`;
      case 'reactionsReceived':
        return `${fmt(r.messages)} msgs · ${r.activeDays} active ${r.activeDays === 1 ? 'day' : 'days'}`;
      case 'activeDays':
        return `${fmt(r.messages)} msgs · ${hm(r.voiceSeconds)} voice`;
    }
  };

  return (
    <Panel
      id="members"
      sid="04"
      title="Members"
      right={
        <>
          {rangeWord} · <b>members only</b>
        </>
      }
    >
      <div className="sec-intro">
        <div>
          <h2>Most active members.</h2>
          <p className="sub">
            Ranked by {RANGE_LABEL[metric]}. Bots and webhooks are excluded from every board.
          </p>
        </div>
        {data.members.totalActive > 0 ? (
          <div className="rt">
            <b>{fmt(data.members.totalActive)}</b> active {data.members.totalActive === 1 ? 'member' : 'members'}
            <br />
            <b>{fmt(data.members.totalMembers)}</b> current {data.members.totalMembers === 1 ? 'member' : 'members'}
          </div>
        ) : null}
      </div>

      <div className="tabs" role="tablist" aria-label="Leaderboard metric">
        {METRICS.map((m) => {
          const active = m.key === metric;
          return (
            <button
              key={m.key}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? 'is-active' : undefined}
              onClick={() => {
                setMetric(m.key);
                setShowAll(false);
              }}
            >
              {m.label}
            </button>
          );
        })}
      </div>

      {sorted.length === 0 ? (
        <p className="empty">No member activity recorded for this period yet.</p>
      ) : (
        <>
          <div className="top3">
            {top3.map((r, i) => (
              <div className={`t3${i === 0 ? ' first' : ''}`} key={r.member.id}>
                {i === 0 ? <span className="tag">{meta.ribbon}</span> : null}
                <div className="r">0{i + 1}</div>
                <div className="who">
                  <Avatar name={r.member.name} url={r.member.avatarUrl} size={i === 0 ? 42 : 36} />
                  <div>
                    <div className="nm" title={r.member.name}>
                      {r.member.name}
                    </div>
                    <div className="dt">{detail(r)}</div>
                  </div>
                </div>
                <div className="val">
                  {valueText(r, metric)}
                  <small>{pct(r[metric], total)} share</small>
                </div>
              </div>
            ))}
          </div>

          {visibleRows.length > 0 ? (
            <div className="rows">
              {visibleRows.map((r, idx) => (
                <div className="row" key={r.member.id}>
                  <span className="r">{String(idx + 4).padStart(2, '0')}</span>
                  <Avatar name={r.member.name} url={r.member.avatarUrl} size={26} />
                  <span className="n" title={r.member.name}>
                    {r.member.name}
                  </span>
                  <span className="bar">
                    <i style={{ width: `${Math.max(3, Math.round((r[metric] / max) * 100))}%` }} />
                  </span>
                  <span className="v">{valueText(r, metric)}</span>
                  <span className="p">{pct(r[metric], total)}</span>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}

      <div className="panel-foot">
        <span>Active day = at least one message or voice time that day.</span>
        {canExpand ? (
          <button
            type="button"
            className="linkbtn"
            aria-expanded={showAll}
            onClick={() => setShowAll((v) => !v)}
          >
            {showAll ? `Show top ${COLLAPSED} ↑` : `Show top ${EXPANDED} →`}
          </button>
        ) : (
          <span>
            {sorted.length} ranked · top {Math.min(EXPANDED, sorted.length)} shown
          </span>
        )}
      </div>
    </Panel>
  );
}

const RANGE_LABEL: Record<MetricKey, string> = {
  messages: 'messages sent',
  voiceSeconds: 'time spent in voice',
  reactionsReceived: 'reactions received on their messages',
  activeDays: 'days with a message or voice time',
};
