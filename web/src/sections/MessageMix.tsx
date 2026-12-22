import { useMemo } from 'react';
import type { DashboardResponse, MessageBucket } from '../../../server/src/types';
import { ChartBox } from '../components/ChartBox';
import { Panel } from '../components/Panel';
import { donutSvg } from '../lib/charts';
import { RANGE_UPPER, RANGE_WORD } from '../lib/derive';
import { compact, fmt, pct } from '../lib/format';

const BUCKET_COLOR: Record<MessageBucket, string> = {
  text: 'var(--peri)',
  reply: 'var(--lilac)',
  attachment: 'var(--mint)',
  command: 'var(--peach)',
  system: 'var(--rose)',
};

const BUCKET_HEX: Record<MessageBucket, string> = {
  text: '#8C93FF',
  reply: '#C9A7FF',
  attachment: '#5EE0B8',
  command: '#FFB86B',
  system: '#FF7EA8',
};

const AUTHOR_COLOR: Record<'members' | 'bots' | 'webhooks', string> = {
  members: 'var(--blurple)',
  bots: 'var(--lilac)',
  webhooks: 'var(--peach)',
};

const AUTHOR_HEX: Record<'members' | 'bots' | 'webhooks', string> = {
  members: '#5865F2',
  bots: '#C9A7FF',
  webhooks: '#FFB86B',
};

interface MessageMixProps {
  data: DashboardResponse;
}

export function MessageMix({ data }: MessageMixProps) {
  const { messageTypes: mt, range } = data;
  const rangeWord = RANGE_WORD[range.key];
  const hasHuman = mt.totalHuman > 0;
  const hasAny = mt.totalAll > 0;

  const segments = useMemo(
    () => mt.buckets.map((b) => ({ label: b.label, value: b.count })),
    [mt.buckets],
  );
  const colors = useMemo(() => mt.buckets.map((b) => BUCKET_HEX[b.key]), [mt.buckets]);

  const donut = useMemo(() => {
    if (!hasHuman) return { svg: '', tip: null, dataCount: 0 };
    return {
      svg: donutSvg({
        segments,
        colors,
        size: 200,
        thickness: 13,
        gap: 3,
        centerValue: compact(mt.totalHuman),
        centerLabel: 'MESSAGES',
        ariaLabel: `Member messages by type, ${range.label}`,
      }),
      tip: null,
      dataCount: segments.length,
    };
  }, [segments, colors, hasHuman, mt.totalHuman, range.label]);

  const topBucket = hasHuman
    ? [...mt.buckets].sort((a, b) => b.count - a.count)[0]
    : null;
  let sub: string;
  if (!hasHuman) {
    sub = 'A breakdown of member messages by type: text, replies, attachments, commands and system messages.';
  } else if (topBucket && topBucket.key === 'text') {
    sub = `${pct(topBucket.count, mt.totalHuman)} of member messages are plain text${
      mt.flags.replies > 0 ? `; ${fmt(mt.flags.replies)} ${mt.flags.replies === 1 ? 'is a reply' : 'are replies'}` : ''
    }.`;
  } else if (topBucket) {
    sub = `${topBucket.label} make up ${pct(topBucket.count, mt.totalHuman)} of member messages.`;
  } else {
    sub = 'A breakdown of member messages by type.';
  }

  return (
    <Panel
      id="message-mix"
      sid="07"
      title="Message mix"
      ariaLabel="Message types"
      right={
        <>
          <b>{RANGE_UPPER[range.key]}</b> · by type
        </>
      }
    >
      <div className="sec-intro">
        <div>
          <h2>What kind of messages are sent.</h2>
          <p className="sub">{sub}</p>
        </div>
      </div>

      {hasHuman ? (
        <div className="mixbox">
          <div className="donut-box">
            <ChartBox chart={donut} />
          </div>
          <div className="legend">
            {mt.buckets.map((b) => (
              <div className="leg" key={b.key}>
                <i style={{ background: BUCKET_COLOR[b.key] }} />
                <span>{b.label}</span>
                <span className="lv">{fmt(b.count)}</span>
                <span className="ls">{b.share.toFixed(1)}%</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="empty">No member messages recorded in this period yet.</p>
      )}

      <div className="subblock">
        <div className="mini-h">Messages by author type</div>
        {hasAny ? (
          <>
            <div className="stack" aria-hidden="true">
              {mt.authors.map((a) =>
                a.count > 0 ? (
                  <i
                    key={a.key}
                    style={{ width: `${Math.max(1.5, a.share)}%`, background: AUTHOR_HEX[a.key] }}
                    title={`${a.label}: ${fmt(a.count)}`}
                  />
                ) : null,
              )}
            </div>
            <div className="stack-leg">
              {mt.authors.map((a) => (
                <span key={a.key}>
                  <i className="sw" style={{ background: AUTHOR_COLOR[a.key] }} />
                  {a.label} <b>{a.share.toFixed(1)}%</b> · {fmt(a.count)}
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="mini-empty">No messages recorded in this period.</p>
        )}
        <div className="kpis">
          <span>
            Reply rate <b>{pct(mt.flags.replies, mt.totalHuman)}</b>
          </span>
          <span>
            With attachments <b>{pct(mt.flags.attachments, mt.totalHuman)}</b>
          </span>
          <span>
            Slash commands <b>{pct(mt.flags.commands, mt.totalHuman)}</b>
          </span>
          <span>
            With embeds <b>{pct(mt.flags.embeds, mt.totalHuman)}</b>
          </span>
          <span>
            Edited <b>{fmt(mt.flags.edited)}</b>
          </span>
          <span>
            Deleted <b>{fmt(mt.flags.deleted)}</b>
          </span>
        </div>
      </div>
    </Panel>
  );
}
