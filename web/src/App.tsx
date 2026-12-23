import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { DashboardResponse, LiveInfo, RangeKey } from '../../server/src/types';
import { RANGE_KEYS } from '../../server/src/types';
import { ApiError, fetchDashboard, fetchLive } from './lib/api';
import { dateTimeIST, fmt, timeAgo } from './lib/format';
import { RANGE_WORD } from './lib/derive';
import { Overview } from './sections/Overview';
import { Rhythm } from './sections/Rhythm';
import { LiveNow } from './sections/LiveNow';
import { Members } from './sections/Members';
import { Channels } from './sections/Channels';
import { Voice } from './sections/Voice';
import { MessageMix } from './sections/MessageMix';
import { Reactions } from './sections/Reactions';
import { Membership } from './sections/Membership';

const RANGE_POLL_MS = 60_000;
const LIVE_POLL_MS = 20_000;
const NAV = [
  { href: '#activity', label: 'Overview' },
  { href: '#rhythm', label: 'Activity by hour' },
  { href: '#live', label: 'Live' },
  { href: '#members', label: 'Members' },
  { href: '#channels', label: 'Channels' },
  { href: '#voice', label: 'Voice' },
  { href: '#message-mix', label: 'Message mix' },
  { href: '#reactions', label: 'Reactions' },
  { href: '#membership', label: 'Membership' },
];

function initialRange(): RangeKey {
  try {
    const p = new URLSearchParams(window.location.search).get('range');
    if (p && (RANGE_KEYS as string[]).includes(p)) return p as RangeKey;
  } catch {
    /* ignore */
  }
  return '30d';
}

function syncRangeToUrl(r: RangeKey) {
  try {
    const url = new URL(window.location.href);
    if (r === '30d') url.searchParams.delete('range');
    else url.searchParams.set('range', r);
    window.history.replaceState(null, '', url.toString());
  } catch {
    /* ignore */
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function Logo({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span
        aria-hidden="true"
        style={{
          width: 32,
          height: 32,
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          background: 'linear-gradient(135deg, var(--blurple), var(--lilac))',
          fontFamily: 'var(--display)',
          fontWeight: 700,
          fontSize: 15,
          flex: 'none',
        }}
      >
        P
      </span>
    );
  }
  return <img src={src} alt="" onError={() => setFailed(true)} />;
}

export function App() {
  const [range, setRange] = useState<RangeKey>(initialRange);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [live, setLive] = useState<LiveInfo | null>(null);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [liveStale, setLiveStale] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [nonce, setNonce] = useState(0);
  const hasDataRef = useRef(false);
  const dataRef = useRef<DashboardResponse | null>(null);
  dataRef.current = data;

  // Clock for "Updated X ago" labels.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  // Dashboard fetch on range change + silent refresh every 60s.
  useEffect(() => {
    let cancelled = false;
    let ctrl: AbortController | null = null;

    const load = (background: boolean) => {
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      if (!background) {
        setUpdating(true);
        setRangeError(null);
      }
      fetchDashboard(range, mine.signal)
        .then((res) => {
          if (cancelled) return;
          hasDataRef.current = true;
          setData(res);
          setInitialError(null);
          setRangeError(null);
          setLive(res.live);
          setUpdating(false);
        })
        .catch((err: unknown) => {
          if (cancelled || isAbort(err)) return;
          setUpdating(false);
          const msg =
            err instanceof ApiError
              ? err.message
              : 'The dashboard could not be loaded. Please try again.';
          if (hasDataRef.current) {
            setRangeError(msg);
            // Restore the range selector to whatever data is actually displayed.
            if (dataRef.current) setRange(dataRef.current.range.key);
          } else {
            setInitialError(msg);
          }
        });
    };

    load(false);
    const t = window.setInterval(() => load(true), RANGE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(t);
      ctrl?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, nonce]);

  // Live poll every 20s.
  useEffect(() => {
    let cancelled = false;
    let ctrl: AbortController | null = null;
    const load = () => {
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      fetchLive(mine.signal)
        .then((res) => {
          if (cancelled) return;
          setLive(res);
          setLiveStale(false);
        })
        .catch((err: unknown) => {
          if (cancelled || isAbort(err)) return;
          setLiveStale(true);
        });
    };
    const t = window.setInterval(load, LIVE_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
      ctrl?.abort();
    };
  }, []);

  const onRangeChange = useCallback((r: RangeKey) => {
    syncRangeToUrl(r);
    setRange(r);
  }, []);

  const retry = useCallback(() => {
    setInitialError(null);
    setNonce((n) => n + 1);
  }, []);

  // ----- Boot: loading / fatal error -----
  if (!data) {
    return (
      <div className="boot">
        <div className="boot-card">
          <img src="/guild-icon.webp" alt="" />
          {initialError ? (
            <>
              <h1>Could not load the dashboard</h1>
              <p>{initialError}</p>
              <button type="button" onClick={retry}>
                Try again
              </button>
            </>
          ) : (
            <>
              <h1>Loading Patha Zone</h1>
              <p>Fetching the latest server statistics.</p>
              <div className="spin" role="status" aria-label="Loading" />
            </>
          )}
        </div>
      </div>
    );
  }

  const currentLive = live ?? data.live;
  const onlineNow = currentLive.online.online + currentLive.online.idle + currentLive.online.dnd;
  const iconSrc = data.guild.iconUrl ?? '/guild-icon.webp';
  const serverName = data.guild.name || 'Patha Zone';
  const backfill = currentLive.bot.backfill;

  const topLiveClass = currentLive.hasLive ? '' : currentLive.bot.error ? ' err' : ' off';
  const topLiveText = currentLive.hasLive
    ? `${onlineNow} online`
    : updating
      ? 'Updating…'
      : currentLive.bot.configured
        ? 'Reconnecting'
        : 'Live offline';

  const notices: { kind: 'info' | 'warn'; label: string; text: ReactNode }[] = [];
  if (rangeError) {
    notices.push({
      kind: 'warn',
      label: 'Notice',
      text: (
        <>
          <b>Could not update the dashboard.</b> {rangeError} Showing the last loaded statistics.
        </>
      ),
    });
  }
  if (liveStale && currentLive.hasLive) {
    notices.push({
      kind: 'warn',
      label: 'Live',
      text: (
        <>
          <b>Live updates are paused.</b> Reconnecting to the server — stored statistics are still up to date.
        </>
      ),
    });
  }
  if (backfill.running) {
    notices.push({
      kind: 'info',
      label: 'Import',
      text: (
        <>
          <b>Importing message history.</b> Scanning channel {Math.max(1, backfill.channelsDone + (backfill.currentChannel ? 1 : 0))} of{' '}
          {backfill.channelsTotal || '—'} — {fmt(backfill.messages)} messages so far. Totals will settle once the import finishes.
        </>
      ),
    });
  } else if (backfill.blocked > 0) {
    notices.push({
      kind: 'warn',
      label: 'Access',
      text: (
        <>
          <b>{backfill.blocked} {backfill.blocked === 1 ? 'channel could' : 'channels could'} not be read during the history import.</b>{' '}
          The bot needs View Channel and Read Message History in those channels; their older messages are not counted.
        </>
      ),
    });
  }
  if (!currentLive.bot.configured && !currentLive.hasLive) {
    notices.push({
      kind: 'info',
      label: 'Setup',
      text: (
        <>
          <b>Live tracking is not connected yet.</b> Message history can be imported and live presence, voice and reactions are recorded once the Patha bot token is configured and the bot is in the server.
        </>
      ),
    });
  } else if (currentLive.bot.configured && currentLive.bot.error && !currentLive.hasLive) {
    notices.push({
      kind: 'warn',
      label: 'Connection',
      text: (
        <>
          <b>The bot is not connected to Discord.</b> Showing stored statistics. Live presence and new activity will resume automatically when it reconnects.
        </>
      ),
    });
  }
  if (currentLive.bot.ready && currentLive.bot.messageContent === false) {
    notices.push({
      kind: 'info',
      label: 'Media',
      text: (
        <>
          <b>Rich message metadata is not active.</b> Enable the Message Content intent in the Discord Developer Portal (and keep{' '}
          <code>ENABLE_MESSAGE_CONTENT</code> on) so attachments, embeds, links and stickers are classified.
        </>
      ),
    });
  }

  return (
    <>
      <a className="sr-only" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <div className="wrap">
          <a className="brand" href="#top" aria-label={`${serverName} dashboard, back to top`}>
            <Logo src={iconSrc} />
            <span className="bw">{serverName}</span>
            <span className="bs">Activity dashboard</span>
          </a>
          <nav className="topnav" aria-label="Sections">
            {NAV.map((n) => (
              <a key={n.href} href={n.href}>
                {n.label}
              </a>
            ))}
          </nav>
          <span
            className="top-live"
            title={
              currentLive.hasLive
                ? `${onlineNow} members online · ${currentLive.inVoice} in voice · updated ${timeAgo(currentLive.ts, now)}`
                : 'Live tracking is not connected'
            }
          >
            <i className={`led${topLiveClass}`} aria-hidden="true" />
            {currentLive.hasLive ? (
              <>
                <b>Live</b> · {topLiveText}
              </>
            ) : (
              topLiveText
            )}
            {currentLive.hasLive && currentLive.inVoice > 0 ? <> · {currentLive.inVoice} in voice</> : null}
          </span>
        </div>
      </header>

      <div id="top" />
      <main>
        <div className="wrap">
          {notices.length > 0 ? (
            <div className="notices" role="status">
              {notices.map((n, i) => (
                <div className={`notice ${n.kind}`} key={i}>
                  <span className="nk">{n.label}</span>
                  <span>{n.text}</span>
                </div>
              ))}
            </div>
          ) : null}

          <div
            aria-busy={updating}
            style={updating ? { opacity: 0.6, transition: 'opacity 0.15s ease' } : undefined}
          >
            <Overview data={data} live={currentLive} now={now} onRangeChange={onRangeChange} />

            <div className="grid g-2" style={{ marginTop: 16 }}>
              <Rhythm data={data} />
              <LiveNow data={data} live={currentLive} now={now} />
            </div>

            <div className="grid g-2b">
              <Members data={data} />
              <Channels data={data} />
            </div>

            <div className="grid g-2c">
              <Voice data={data} />
              <MessageMix data={data} />
            </div>

            <div className="grid g-even">
              <Reactions data={data} />
              <Membership data={data} now={now} />
            </div>
          </div>
        </div>
      </main>

      <footer>
        <div className="wrap">
          <div>
            <div className="k">About this dashboard</div>
            <h3>Metadata only, no message content.</h3>
            <p>
              {serverName} is a private Discord server. This public, read-only dashboard shows activity statistics only: message
              counts, voice time, active members, reactions and membership changes. The Patha bot never stores message text,
              URLs, attachments, embeds, stickers or status messages; only derived counts and flags are kept, and presence is shown
              live only and never archived per person.
            </p>
          </div>
          <div>
            <div className="k">How to read it</div>
            <p>
              Ranges are rolling windows ending today in IST (Asia/Kolkata, UTC+5:30) and are compared with the
              previous window of equal length. Messages count human members; bots and webhooks appear only in the
              message mix. An active day means at least one message or voice time that day. Message history and
              reaction counts are backfilled from Discord; voice, joins, leaves, reaction authors and presence are
              tracked live from launch. Member display names and avatars are public on this dashboard.
            </p>
          </div>
          <div>
            <div className="k">Data and privacy</div>
            <p className="fmono">
              {serverName.toUpperCase()} · SERVER {data.guild.id || '—'}
              <br />
              PUBLIC READ-ONLY · NO LOGIN · NO TRACKING COOKIES
              <br />
              NO MESSAGE CONTENT, ATTACHMENTS OR EMBEDS STORED
              <br />
              TIMEZONE: IST (ASIA/KOLKATA) · METADATA ONLY
              <br />
              OPEN SOURCE (MIT) · GITHUB.COM/X-XER0/PATHA
            </p>
          </div>
          <div className="foot-end">
            <span>
              © {new Date(now).getFullYear()} {serverName} · Independent community dashboard
            </span>
            <span>
              Updated {dateTimeIST(data.generatedAt)} · {RANGE_WORD[data.range.key]} · <a href="#top">Back to top ↑</a>
            </span>
          </div>
        </div>
      </footer>
    </>
  );
}
