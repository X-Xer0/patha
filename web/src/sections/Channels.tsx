import { useState } from 'react';
import type { DashboardResponse } from '../../../server/src/types';
import { Panel } from '../components/Panel';
import { RANGE_WORD } from '../lib/derive';
import { fmt, hm } from '../lib/format';

const TOP_N = 8;

interface ChannelsProps {
  data: DashboardResponse;
}

export function Channels({ data }: ChannelsProps) {
  const [showAll, setShowAll] = useState(false);
  const channels = data.channels;
  const rangeWord = RANGE_WORD[data.range.key];
  const shown = showAll ? channels : channels.slice(0, TOP_N);
  const top = channels.find((c) => c.type !== 'voice' && c.messages > 0) ?? channels[0];
  const maxMsg = Math.max(1, ...channels.map((c) => c.messages));
  const maxVoice = Math.max(1, ...channels.map((c) => c.voiceSeconds));
  const activeCount = channels.length;

  let sub: string;
  if (!top) {
    sub = 'No channel activity has been recorded for this period yet.';
  } else if (top.messages > 0) {
    sub = `#${top.name} leads with ${fmt(top.messages)} member ${top.messages === 1 ? 'message' : 'messages'} (${top.share}% of the total).`;
  } else {
    sub = `Activity so far is voice-only, mostly in ${top.name}.`;
  }

  return (
    <Panel
      id="channels"
      sid="05"
      title="Channels"
      right={
        <>
          <b>{fmt(data.overview.messages.current)}</b> messages · {rangeWord}
        </>
      }
    >
      <div className="sec-intro">
        <div>
          <h2>Where the conversation happens.</h2>
          <p className="sub">{sub}</p>
        </div>
      </div>

      {activeCount === 0 ? (
        <p className="empty">No channels have recorded activity in this period.</p>
      ) : (
        <div className="chans">
          {shown.map((c) => {
            const hasMsgs = c.messages > 0;
            const width = hasMsgs
              ? Math.max(3, Math.round((c.messages / maxMsg) * 100))
              : Math.max(3, Math.round((c.voiceSeconds / maxVoice) * 100));
            const icon = c.type === 'voice' ? '♪' : c.type === 'other' ? '•' : '#';
            return (
              <div className={`chan${c.type === 'voice' ? ' voice' : ''}`} key={c.id}>
                <span className="cn" title={c.category ? `${c.name} · ${c.category}` : c.name}>
                  <i>{icon}</i>
                  {c.name}
                  {c.category ? <span className="cat">{c.category}</span> : null}
                </span>
                <span className="cv">
                  {hasMsgs ? fmt(c.messages) : hm(c.voiceSeconds)}
                  <span>
                    {hasMsgs
                      ? `${c.share.toFixed(1)}%${c.voiceSeconds > 0 ? ` · ${hm(c.voiceSeconds)} voice` : ''}`
                      : 'voice time'}
                  </span>
                </span>
                <span className="cb">
                  <i style={{ width: `${width}%` }} />
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="panel-foot">
        <span>Member messages only · bots &amp; webhooks excluded</span>
        {activeCount > TOP_N ? (
          <button type="button" className="linkbtn" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
            {showAll ? `Show top ${TOP_N} ↑` : `Show all ${activeCount} channels →`}
          </button>
        ) : (
          <span>
            {activeCount} active {activeCount === 1 ? 'channel' : 'channels'}
          </span>
        )}
      </div>
    </Panel>
  );
}
