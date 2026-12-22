import type { DashboardResponse } from '../../../server/src/types';
import { Avatar } from '../components/Avatar';
import { Panel } from '../components/Panel';
import { RANGE_WORD } from '../lib/derive';
import { fmt } from '../lib/format';

type ReactionRow = DashboardResponse['reactions']['top'][number];

/** Common Unicode emoji → plain-English names. Falls back to "Emoji". */
const EMOJI_NAMES: Record<string, string> = {
  '😂': 'Face with tears of joy',
  '🤣': 'Rolling on the floor laughing',
  '🔥': 'Fire',
  '💀': 'Skull',
  '❤️': 'Red heart',
  '❤': 'Red heart',
  '🥰': 'Smiling face with hearts',
  '😍': 'Smiling face with heart-eyes',
  '👍': 'Thumbs up',
  '👎': 'Thumbs down',
  '👏': 'Clapping hands',
  '🙏': 'Folded hands',
  '😭': 'Loudly crying face',
  '😮': 'Face with open mouth',
  '😢': 'Crying face',
  '😡': 'Enraged face',
  '🤔': 'Thinking face',
  '👀': 'Eyes',
  '✅': 'Check mark',
  '❌': 'Cross mark',
  '💯': 'Hundred points',
  '🎉': 'Party popper',
  '✨': 'Sparkles',
  '😎': 'Smiling face with sunglasses',
  '🥲': 'Smiling face with tear',
  '😅': 'Grinning face with sweat',
  '😆': 'Grinning squinting face',
  '😊': 'Smiling face with smiling eyes',
  '😁': 'Beaming face with smiling eyes',
  '🤡': 'Clown face',
  '💔': 'Broken heart',
  '💜': 'Purple heart',
  '💙': 'Blue heart',
  '💚': 'Green heart',
  '💛': 'Yellow heart',
  '🤍': 'White heart',
  '🖤': 'Black heart',
  '🧠': 'Brain',
  '👌': 'OK hand',
  '🫡': 'Saluting face',
  '🫠': 'Melting face',
  '🥹': 'Face holding back tears',
  '😤': 'Face with steam from nose',
  '😴': 'Sleeping face',
  '🤯': 'Exploding head',
  '🤝': 'Handshake',
  '💪': 'Flexed biceps',
  '🙌': 'Raising hands',
  '👻': 'Ghost',
  '💩': 'Pile of poo',
  '🤓': 'Nerd face',
  '😏': 'Smirking face',
  '😬': 'Grimacing face',
  '🫣': 'Face with peeking eye',
  '🤨': 'Face with raised eyebrow',
  '😐': 'Neutral face',
  '🙃': 'Upside-down face',
  '😉': 'Winking face',
  '🥳': 'Partying face',
  '😇': 'Smiling face with halo',
  '🤩': 'Star-struck',
  '🫶': 'Heart hands',
  '👊': 'Oncoming fist',
  '🎯': 'Bullseye',
  '⭐': 'Star',
  '🌟': 'Glowing star',
  '⚡': 'High voltage',
  '💥': 'Collision',
  '🍕': 'Pizza',
  '☕': 'Hot beverage',
  '🎵': 'Musical note',
  '🎶': 'Musical notes',
};

function isUnicodeEmoji(r: ReactionRow): boolean {
  return !r.emojiId;
}

function displayGlyph(r: ReactionRow): string {
  if (r.emojiId) return '';
  return r.name || '?';
}

function displayName(r: ReactionRow): string {
  if (!isUnicodeEmoji(r)) return `:${r.name || 'custom'}:`;
  return EMOJI_NAMES[r.name] ?? 'Emoji';
}

function ReactionIcon({ r }: { r: ReactionRow }) {
  if (r.url) {
    return <img className="e-img" src={r.url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
  }
  if (r.emojiId) {
    const initial = (r.name || '?').trim().charAt(0).toUpperCase() || '?';
    return (
      <span
        aria-hidden="true"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 24,
          height: 24,
          borderRadius: 7,
          background: 'var(--elev)',
          color: 'var(--text2)',
          fontFamily: 'var(--mono)',
          fontSize: 12,
          fontWeight: 600,
        }}
      >
        {initial}
      </span>
    );
  }
  return <span aria-hidden="true">{displayGlyph(r)}</span>;
}

interface ReactionsProps {
  data: DashboardResponse;
}

export function Reactions({ data }: ReactionsProps) {
  const { reactions: rx, messageTypes: mt, range } = data;
  const hasRx = rx.total > 0 && rx.top.length > 0;
  const top = rx.top.slice(0, 8);
  const max = top.length > 0 ? top[0].count : 1;
  const perMessage = mt.totalHuman > 0 ? rx.total / mt.totalHuman : 0;

  let sub: string;
  if (!hasRx) {
    sub = 'Reactions added by members in this period will be counted here.';
  } else {
    const [first, second, third] = top;
    const lead = isUnicodeEmoji(first) ? displayGlyph(first) : `:${first.name}:`;
    let text = `${lead} is the most used reaction (${fmt(first.count)}, ${first.share.toFixed(1)}% of ${fmt(rx.total)})`;
    if (second && third) {
      const secondTxt = isUnicodeEmoji(second) ? displayGlyph(second) : `:${second.name}:`;
      const thirdTxt = isUnicodeEmoji(third) ? displayGlyph(third) : `:${third.name}:`;
      text += `, followed by ${secondTxt} (${fmt(second.count)}) and ${thirdTxt} (${fmt(third.count)}).`;
    } else if (second) {
      text += `, followed by ${fmt(second.count)} for the next most used.`;
    } else {
      text += '.';
    }
    sub = text;
  }

  return (
    <Panel
      id="reactions"
      sid="08"
      title="Reactions"
      right={
        <>
          <b>{fmt(rx.total)}</b> added · {RANGE_WORD[range.key]}
        </>
      }
    >
      <div className="sec-intro">
        <div>
          <h2>How members react.</h2>
          <p className="sub">{sub}</p>
        </div>
      </div>

      {hasRx ? (
        <div className="emoji-grid">
          {top.map((r) => (
            <div className="emoji" key={r.key}>
              <span className="e">
                <ReactionIcon r={r} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="en" title={displayName(r)}>
                  {displayName(r)}
                </div>
                <div className="eb">
                  <i style={{ width: `${Math.max(3, Math.round((r.count / max) * 100))}%` }} />
                </div>
              </div>
              <span className="ev">{fmt(r.count)}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="empty">No member reactions recorded in this period yet.</p>
      )}

      <div className="mini-cols react-cols">
        <div>
          <div className="mini-h">Most reactions received</div>
          {rx.topReceivers.length > 0 ? (
            <ul className="mini-list">
              {rx.topReceivers.map((r) => (
                <li key={r.member.id}>
                  <Avatar name={r.member.name} url={r.member.avatarUrl} size={22} />
                  <span className="nm" title={r.member.name}>
                    {r.member.name}
                  </span>
                  <span className="vv">{fmt(r.count)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mini-empty">No reactions recorded yet.</p>
          )}
        </div>
        <div>
          <div className="mini-h">Most reactions given</div>
          {rx.topGivers.length > 0 ? (
            <ul className="mini-list">
              {rx.topGivers.map((r) => (
                <li key={r.member.id}>
                  <Avatar name={r.member.name} url={r.member.avatarUrl} size={22} />
                  <span className="nm" title={r.member.name}>
                    {r.member.name}
                  </span>
                  <span className="vv">{fmt(r.count)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mini-empty">Reaction givers are counted from live activity.</p>
          )}
        </div>
      </div>

      <div className="subblock" style={{ marginTop: 14 }}>
        <div className="kpis" style={{ marginTop: 0 }}>
          <span>
            Unique emojis used <b>{fmt(rx.uniqueEmojis)}</b>
          </span>
          <span>
            Reactions per message <b>{mt.totalHuman > 0 ? perMessage.toFixed(2) : '—'}</b>
          </span>
          <span>
            Reactions per 100 messages <b>{mt.totalHuman > 0 ? fmt(perMessage * 100) : '—'}</b>
          </span>
        </div>
      </div>
    </Panel>
  );
}
