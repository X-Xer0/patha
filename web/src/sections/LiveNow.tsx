import type { CSSProperties } from 'react';
import type { DashboardResponse, LiveInfo, PresenceStatus } from '../../../server/src/types';
import { Avatar } from '../components/Avatar';
import { Panel } from '../components/Panel';
import { hmIST } from '../lib/format';

const STATUS_COLOR: Record<PresenceStatus, string> = {
  online: 'var(--online)',
  idle: 'var(--idle)',
  dnd: 'var(--dnd)',
};

const STATUS_LABEL: Record<PresenceStatus, string> = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do Not Disturb',
};

function nameList(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

interface LiveNowProps {
  data: DashboardResponse;
  live: LiveInfo;
  now: number;
}

export function LiveNow({ live, now }: LiveNowProps) {
  const onlineNow = live.online.online + live.online.idle + live.online.dnd;
  const shown = live.membersOnline.slice(0, 12);
  const extraOnline = Math.max(0, onlineNow - shown.length);
  const voiceChannels = live.voiceChannels;
  const maxVoice = Math.max(1, ...voiceChannels.map((c) => c.count));
  const voiceMembers = voiceChannels.flatMap((c) => c.members);
  const voiceNames = voiceMembers.map((m) => m.name);

  const ledClass = live.hasLive ? '' : live.bot.error ? ' err' : ' off';
  const statusLabel = live.hasLive ? 'LIVE' : live.bot.configured ? 'OFFLINE' : 'OFFLINE';

  let note: string;
  if (live.hasLive) {
    note = 'Presence and voice are shown as a live snapshot only and are never stored per person. Updates automatically every 20 seconds.';
  } else if (!live.bot.configured) {
    note = 'Live presence and voice are unavailable until the bot is configured on the server.';
  } else if (live.bot.error) {
    note = 'Live presence and voice will return when the bot reconnects.';
  } else {
    note = 'Connecting to Discord — live presence and voice will appear here shortly.';
  }

  const showDash = !live.hasLive;

  return (
    <Panel
      id="live"
      sid="03"
      title="Live now"
      ariaLabel="Live presence"
      right={
        <>
          <i className={`led${ledClass}`} style={{ width: 6, height: 6 }} aria-hidden="true" /> <b>{statusLabel}</b>
        </>
      }
    >
      <div className="live-body">
        <div className="live-count">
          <b>{showDash ? '—' : onlineNow}</b>
          <span>
            online right now
            <br />
            {hmIST(now)} IST
          </span>
        </div>
        <div className="status-grid">
          <div className="st-cell">
            <i className="st online" />
            Online <b>{showDash ? '—' : live.online.online}</b>
          </div>
          <div className="st-cell">
            <i className="st idle" />
            Idle <b>{showDash ? '—' : live.online.idle}</b>
          </div>
          <div className="st-cell">
            <i className="st dnd" />
            DND <b>{showDash ? '—' : live.online.dnd}</b>
          </div>
          <div className="st-cell">
            <i className="st offline" />
            Offline <b>{showDash ? '—' : live.online.offline}</b>
          </div>
        </div>

        {live.hasLive ? (
          shown.length > 0 ? (
            <div className="cluster" aria-hidden="true">
              {shown.map((m) => (
                <span
                  key={m.id}
                  className="ring"
                  style={{ '--stc': STATUS_COLOR[m.status] } as CSSProperties}
                  title={`${m.name} · ${STATUS_LABEL[m.status]}`}
                >
                  <Avatar name={m.name} url={m.avatarUrl} size={34} />
                </span>
              ))}
              {extraOnline > 0 ? <span className="more">+{extraOnline}</span> : null}
            </div>
          ) : (
            <p className="voice-empty">No one is online right now.</p>
          )
        ) : null}

        <div className="voice-now">
          <div className="mini-h">In voice · {live.hasLive ? live.inVoice : 0}</div>
          {live.hasLive && voiceChannels.length > 0 ? (
            <>
              {voiceChannels.slice(0, 5).map((c) => (
                <div className="vn-row" key={c.id}>
                  <span className="vn">{c.name}</span>
                  <span className="vb">
                    <i style={{ width: `${Math.max(8, Math.round((c.count / maxVoice) * 100))}%` }} />
                  </span>
                  <span className="vv">{c.count}</span>
                </div>
              ))}
              <div className="voice-people">
                <span className="avatars" aria-hidden="true">
                  {voiceMembers.slice(0, 7).map((m) => (
                    <Avatar key={m.id} name={m.name} url={m.avatarUrl} size={24} />
                  ))}
                </span>
                <span className="txt">{nameList(voiceNames)} in voice right now.</span>
              </div>
            </>
          ) : (
            <p className="voice-empty">
              {live.hasLive ? 'No one is in voice right now.' : 'Voice status is shown when the bot is connected.'}
            </p>
          )}
        </div>
        <p className="presence-note">{note}</p>
      </div>
    </Panel>
  );
}
