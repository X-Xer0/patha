import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  escapeMarkdown,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  type SlashCommandOptionsOnlyBuilder,
  type SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import type { AppConfig } from './config.js';
import { get, type DB } from './db.js';
import { buildDashboard, parseRangeKey } from './queries.js';
import { dayNameShortLong, pad2 } from './time.js';
import type { TimeHelpers } from './time.js';
import {
  RESPONSE_MAX_LENGTH,
  TRIGGER_MAX_LENGTH,
  listTriggers,
  normalizeTriggerText,
  removeTrigger,
  saveTrigger,
  type TriggerRow,
} from './triggers.js';
import type { BotInfo, DashboardResponse, LiveInfo, RangeKey, StatDelta } from './types.js';

const COLOR_PRIMARY = 0x8b7cf6;
const COLOR_OK = 0x6ee7b7;
const COLOR_WARN = 0xfbbf24;

const RANGE_CHOICES: { name: string; value: string }[] = [
  { name: 'Last 7 days', value: '7d' },
  { name: 'Last 30 days', value: '30d' },
  { name: 'Last 90 days', value: '90d' },
  { name: 'All time', value: 'all' },
];

const MEMBER_SORT_CHOICES: { name: string; value: string }[] = [
  { name: 'Messages', value: 'messages' },
  { name: 'Voice time', value: 'voice' },
  { name: 'Reactions received', value: 'reactions' },
  { name: 'Active days', value: 'active_days' },
];

const CHANNEL_SORT_CHOICES: { name: string; value: string }[] = [
  { name: 'Messages', value: 'messages' },
  { name: 'Voice time', value: 'voice' },
];

function withRange<T extends SlashCommandBuilder | SlashCommandOptionsOnlyBuilder>(
  cmd: T,
): SlashCommandOptionsOnlyBuilder {
  return cmd.addStringOption((o) =>
    o
      .setName('range')
      .setDescription('Time range (default: 30d, calendar days in reporting timezone)')
      .addChoices(...RANGE_CHOICES),
  );
}

const overviewCommand = withRange(
  new SlashCommandBuilder().setName('overview').setDescription('Headline server stats for a time range'),
);
const liveCommand = new SlashCommandBuilder()
  .setName('live')
  .setDescription('Who is online, who is in voice, and recent message rate');
const activityCommand = withRange(
  new SlashCommandBuilder().setName('activity').setDescription('Busiest weekday/hour heatmap summary'),
);
const membersCommand = withRange(
  new SlashCommandBuilder().setName('members').setDescription('Top members leaderboard'),
)
  .addStringOption((o) =>
    o.setName('sort').setDescription('Metric to sort by (default: messages)').addChoices(...MEMBER_SORT_CHOICES),
  )
  .addIntegerOption((o) =>
    o.setName('limit').setDescription('How many members to show (1-15, default 10)').setMinValue(1).setMaxValue(15),
  );
const channelsCommand = withRange(
  new SlashCommandBuilder().setName('channels').setDescription('Most active text and voice channels'),
)
  .addStringOption((o) =>
    o.setName('sort').setDescription('Metric to sort by (default: messages)').addChoices(...CHANNEL_SORT_CHOICES),
  )
  .addIntegerOption((o) =>
    o.setName('limit').setDescription('How many channels to show (1-15, default 10)').setMinValue(1).setMaxValue(15),
  );
const voiceCommand = withRange(
  new SlashCommandBuilder().setName('voice').setDescription('Voice chat totals, peak concurrency and top users'),
);
const messagesCommand = withRange(
  new SlashCommandBuilder()
    .setName('messages')
    .setDescription('Message mix: types, media, author types and flags'),
);
const reactionsCommand = withRange(
  new SlashCommandBuilder().setName('reactions').setDescription('Top emojis and reaction givers/receivers'),
);
const membershipCommand = withRange(
  new SlashCommandBuilder().setName('membership').setDescription('Member count, joins, leaves and recent joins'),
);
const statusCommand = new SlashCommandBuilder()
  .setName('status')
  .setDescription('Bot connection, backfill progress and stored data counts');
const triggerCommand = new SlashCommandBuilder()
  .setName('trigger')
  .setDescription('Manage automatic chat triggers')
  .addSubcommand((sc) =>
    sc
      .setName('add')
      .setDescription('Create a trigger, or update the response of an existing one')
      .addStringOption((o) =>
        o
          .setName('trigger')
          .setDescription('Exact phrase to match (case-insensitive; trailing ? optional)')
          .setRequired(true)
          .setMaxLength(TRIGGER_MAX_LENGTH),
      )
      .addStringOption((o) =>
        o
          .setName('response')
          .setDescription('What the bot replies with')
          .setRequired(true)
          .setMaxLength(RESPONSE_MAX_LENGTH),
      ),
  )
  .addSubcommand((sc) =>
    sc
      .setName('remove')
      .setDescription('Delete an automatic trigger')
      .addStringOption((o) =>
        o
          .setName('trigger')
          .setDescription('Trigger phrase')
          .setRequired(true)
          .setMaxLength(TRIGGER_MAX_LENGTH)
          .setAutocomplete(true),
      ),
  )
  .addSubcommand((sc) => sc.setName('list').setDescription('List all automatic triggers'));
const playclipCommand = new SlashCommandBuilder()
  .setName('playclip')
  .setDescription('Join your voice channel, play the Patha clip, then leave');
const resetCommand = new SlashCommandBuilder()
  .setName('reset')
  .setDescription('Forget your recent AI conversation context in this channel');
const helpCommand = new SlashCommandBuilder().setName('help').setDescription('List Patha bot commands');

export const COMMANDS: (
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder
)[] = [
  overviewCommand,
  liveCommand,
  activityCommand,
  membersCommand,
  channelsCommand,
  voiceCommand,
  messagesCommand,
  reactionsCommand,
  membershipCommand,
  statusCommand,
  triggerCommand,
  playclipCommand,
  resetCommand,
  helpCommand,
];

export function commandData(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return COMMANDS.map((c) => c.toJSON());
}

export interface CommandContext {
  db: DB;
  time: TimeHelpers;
  config: AppConfig;
  getLiveInfo(now?: number): LiveInfo;
  getBotInfo(): BotInfo;
  playClip(interaction: ChatInputCommandInteraction): Promise<void>;
  resetAiContext(interaction: ChatInputCommandInteraction): Promise<void>;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function pct(part: number, total: number): string {
  if (!total) return '0%';
  const v = (part / total) * 100;
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10}%`;
}

/** Seconds → "18h 30m" (or "42m", "0m"). */
export function hm(totalSeconds: number): string {
  const totalMinutes = Math.max(0, Math.round(totalSeconds / 60));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}m`;
  return `${h}h${m ? ` ${pad2(m)}m` : ''}`;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

function addField(embed: EmbedBuilder, name: string, value: string, inline = false): void {
  embed.addFields({ name: truncate(name, 256), value: truncate(value || '—', 1024), inline });
}

function signed(n: number, format: (n: number) => string = fmt): string {
  return `${n >= 0 ? '+' : '-'}${format(Math.abs(n))}`;
}

function deltaText(d: StatDelta, format: (n: number) => string = fmt): string {
  const cur = format(d.current);
  if (d.previous === null || d.diff === null) return cur;
  const pctText = d.pct !== null ? `, ${signed(d.pct)}%` : '';
  return `${cur} (${signed(d.diff, format)}${pctText} vs previous)`;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dateTime(ts: number | null | undefined, tz: string): string {
  if (!ts) return '—';
  let f = dtfCache.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      f = new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    }
    dtfCache.set(tz, f);
  }
  try {
    return `${f.format(new Date(ts))} ${tz === 'Asia/Kolkata' ? 'IST' : tz}`;
  } catch {
    return new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

const dateOnlyCache = new Map<string, Intl.DateTimeFormat>();
function dateOnly(ts: number | null | undefined, tz: string): string {
  if (!ts) return '—';
  let f = dateOnlyCache.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' });
    } catch {
      f = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    }
    dateOnlyCache.set(tz, f);
  }
  try {
    return f.format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function timeAgo(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return '—';
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

function rangeLine(dash: DashboardResponse): string {
  return `**${dash.range.label}** · ${dash.range.days} day${dash.range.days === 1 ? '' : 's'} · times in ${dash.timezone}`;
}

function nameOf(m: { name: string }): string {
  return escapeMarkdown(m.name || 'Unknown');
}

// ---------------------------------------------------------------------------
// Embeds
// ---------------------------------------------------------------------------

export function overviewEmbed(dash: DashboardResponse, dashboardUrl = ''): EmbedBuilder {
  const o = dash.overview;
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Overview`)
    .setDescription(rangeLine(dash));
  addField(embed, 'Messages', deltaText(o.messages), true);
  addField(embed, 'Active members', deltaText(o.activeMembers), true);
  addField(embed, 'Voice time', deltaText(o.voiceSeconds, hm), true);
  addField(embed, 'Reactions', deltaText(o.reactions), true);
  addField(embed, 'Current members', fmt(o.membersTotal), true);
  addField(embed, 'Avg messages/day', fmt(o.avgMessagesPerDay), true);
  addField(
    embed,
    'Peak day',
    o.peak ? `${o.peak.label} — ${fmt(o.peak.messages)} msgs` : '—',
    true,
  );
  addField(
    embed,
    'Last message',
    o.lastMessageAt ? `${dateTime(o.lastMessageAt, dash.timezone)} (${timeAgo(o.lastMessageAt)})` : '—',
  );
  addField(embed, 'Tracking since', o.trackingSince ?? '—', true);
  if (dashboardUrl) embed.setFooter({ text: `More at ${dashboardUrl}` });
  return embed;
}

export function liveEmbed(dash: DashboardResponse): EmbedBuilder {
  const live = dash.live;
  const embed = new EmbedBuilder()
    .setColor(live.hasLive ? COLOR_OK : COLOR_WARN)
    .setTitle(`${dash.guild.name} — Live now`)
    .setTimestamp(live.ts);
  if (!live.hasLive) {
    embed.setDescription('Live presence data is unavailable right now (bot is not connected to the server).');
  }
  addField(
    embed,
    'Presence',
    [
      `Online: ${fmt(live.online.online)}`,
      `Idle: ${fmt(live.online.idle)}`,
      `Do not disturb: ${fmt(live.online.dnd)}`,
      `Offline: ${fmt(live.online.offline)}`,
      `Total members: ${fmt(live.online.total)}`,
    ].join('\n'),
    true,
  );
  addField(
    embed,
    'Recent messages',
    [
      `Last 5 min: ${fmt(live.messagesLast5m)} (${live.messagesPerMinute5}/min)`,
      `Last hour: ${fmt(live.messagesLastHour)}`,
      `Last message: ${live.lastMessageAt ? `${dateTime(live.lastMessageAt, dash.timezone)} (${timeAgo(live.lastMessageAt, live.ts)})` : '—'}`,
    ].join('\n'),
    true,
  );
  addField(embed, 'In voice', fmt(live.inVoice), true);
  const onlineText =
    live.membersOnline.length > 0
      ? live.membersOnline.map((m) => `${nameOf(m)} (${m.status})`).join(', ')
      : 'No one is online.';
  addField(embed, `Online members (${live.membersOnline.length})`, onlineText);
  const voiceText =
    live.voiceChannels.length > 0
      ? live.voiceChannels
          .map((ch) => `**${escapeMarkdown(ch.name)}** (${ch.count}): ${ch.members.map(nameOf).join(', ')}`)
          .join('\n')
      : 'No one is in voice.';
  addField(embed, 'Voice channels', voiceText);
  return embed;
}

export function activityEmbed(dash: DashboardResponse): EmbedBuilder {
  const h = dash.heatmap;
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Activity by hour`)
    .setDescription(rangeLine(dash));
  addField(embed, 'Total messages', fmt(h.total), true);
  addField(embed, 'Busiest day', h.busiestDay !== null ? dayNameShortLong(h.busiestDay) : '—', true);
  addField(
    embed,
    'Busiest hour',
    h.busiestHour !== null
      ? `${pad2(h.busiestHour)}:00–${pad2((h.busiestHour + 1) % 24)}:00 (${dash.timezone})`
      : '—',
    true,
  );
  addField(embed, 'Late-night share (21:00–00:59)', `${h.nightShare}%`, true);
  const topText =
    h.top.length > 0
      ? h.top
          .map(
            (t, i) =>
              `${i + 1}. ${dayNameShortLong(t.dow)} ${pad2(t.hour)}:00–${pad2((t.hour + 1) % 24)}:00 — ${fmt(t.value)} msgs (${pct(t.value, h.total)})`,
          )
          .join('\n')
      : 'No messages in this range.';
  addField(embed, 'Top weekday × hour slots', topText);
  return embed;
}

function sortedMemberRows(dash: DashboardResponse, sort: string): DashboardResponse['members']['rows'] {
  const rows = [...dash.members.rows];
  if (sort === 'voice') rows.sort((a, b) => b.voiceSeconds - a.voiceSeconds || b.messages - a.messages);
  else if (sort === 'reactions') rows.sort((a, b) => b.reactionsReceived - a.reactionsReceived || b.messages - a.messages);
  else if (sort === 'active_days') rows.sort((a, b) => b.activeDays - a.activeDays || b.messages - a.messages);
  else rows.sort((a, b) => b.messages - a.messages || b.voiceSeconds - a.voiceSeconds);
  return rows;
}

export function membersEmbed(dash: DashboardResponse, sort = 'messages', limit = 10): EmbedBuilder {
  const rows = sortedMemberRows(dash, sort).slice(0, Math.max(1, Math.min(limit, 15)));
  const sortLabel = MEMBER_SORT_CHOICES.find((c) => c.value === sort)?.name ?? 'Messages';
  const lines = rows.map(
    (r, i) =>
      `${i + 1}. **${nameOf(r.member)}** — ${fmt(r.messages)} msgs · ${hm(r.voiceSeconds)} voice · ${fmt(r.reactionsReceived)} reactions · ${r.activeDays} active days`,
  );
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Top members`)
    .setDescription(truncate(`${rangeLine(dash)}\n${fmt(dash.members.totalActive)} active of ${fmt(dash.members.totalMembers)} members\n\n${lines.join('\n') || 'No activity in this range.'}`, 4096))
    .setFooter({ text: `Sorted by: ${sortLabel}` });
  return embed;
}

export function channelsEmbed(dash: DashboardResponse, sort = 'messages', limit = 10): EmbedBuilder {
  const rows = [...dash.channels];
  if (sort === 'voice') rows.sort((a, b) => b.voiceSeconds - a.voiceSeconds || b.messages - a.messages);
  else rows.sort((a, b) => b.messages - a.messages || b.voiceSeconds - a.voiceSeconds);
  const picked = rows.slice(0, Math.max(1, Math.min(limit, 15)));
  const sortLabel = CHANNEL_SORT_CHOICES.find((c) => c.value === sort)?.name ?? 'Messages';
  const lines = picked.map((c, i) => {
    const meta = [c.type, c.category].filter(Boolean).join(' · ');
    const prefix = c.type === 'text' ? '#' : '';
    return `${i + 1}. **${prefix}${escapeMarkdown(c.name)}** (${escapeMarkdown(meta)}) — ${fmt(c.messages)} msgs (${c.share}%) · ${fmt(c.activeMembers)} active members · ${hm(c.voiceSeconds)} voice · ${fmt(c.reactions)} reactions`;
  });
  return new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Channels`)
    .setDescription(truncate(`${rangeLine(dash)}\n\n${lines.join('\n') || 'No channel activity in this range.'}`, 4096))
    .setFooter({ text: `Sorted by: ${sortLabel}` });
}

export function voiceEmbed(dash: DashboardResponse): EmbedBuilder {
  const v = dash.voice;
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Voice`)
    .setDescription(rangeLine(dash));
  addField(embed, 'Total voice time', hm(v.totalSeconds), true);
  addField(embed, 'Sessions', fmt(v.sessions), true);
  addField(embed, 'Active members', fmt(v.activeMembers), true);
  addField(embed, 'Peak concurrent', fmt(v.peakConcurrent), true);
  addField(embed, 'Avg session length', v.sessions > 0 ? hm(v.totalSeconds / v.sessions) : '—', true);
  addField(
    embed,
    'Top members',
    v.topMembers.length > 0
      ? v.topMembers.map((m, i) => `${i + 1}. ${nameOf(m.member)} — ${hm(m.seconds)}`).join('\n')
      : '—',
  );
  addField(
    embed,
    'Top channels',
    v.topChannels.length > 0
      ? v.topChannels.map((c, i) => `${i + 1}. ${escapeMarkdown(c.name)} — ${hm(c.seconds)}`).join('\n')
      : '—',
  );
  return embed;
}

export function messagesEmbed(dash: DashboardResponse): EmbedBuilder {
  const m = dash.messageTypes;
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Message mix`)
    .setDescription(rangeLine(dash));
  addField(embed, 'Human messages', fmt(m.totalHuman), true);
  addField(embed, 'All messages', fmt(m.totalAll), true);
  addField(
    embed,
    'Message types',
    m.buckets.map((b) => `${b.label}: ${fmt(b.count)} (${b.share}%)`).join('\n'),
    true,
  );
  addField(
    embed,
    'Media',
    m.media.map((x) => `${x.label}: ${fmt(x.count)} (${x.share}%)`).join('\n'),
    true,
  );
  addField(
    embed,
    'Author types',
    m.authors.map((a) => `${a.label}: ${fmt(a.count)} (${a.share}%)`).join('\n'),
    true,
  );
  const f = m.flags;
  addField(
    embed,
    'Flags',
    [
      `Replies: ${fmt(f.replies)} · Attachments: ${fmt(f.attachments)} · Embeds: ${fmt(f.embeds)}`,
      `Commands: ${fmt(f.commands)} · Edited: ${fmt(f.edited)} · Deleted: ${fmt(f.deleted)}`,
      `Images: ${fmt(f.images)} · Videos: ${fmt(f.videos)} · GIFs: ${fmt(f.gifs)}`,
      `Audio: ${fmt(f.audio)} · Files: ${fmt(f.files)} · Links: ${fmt(f.links)} · Stickers: ${fmt(f.stickers)}`,
    ].join('\n'),
  );
  return embed;
}

export function reactionsEmbed(dash: DashboardResponse): EmbedBuilder {
  const r = dash.reactions;
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Reactions`)
    .setDescription(rangeLine(dash));
  addField(embed, 'Total reactions', fmt(r.total), true);
  addField(embed, 'Unique emojis', fmt(r.uniqueEmojis), true);
  addField(
    embed,
    'Top emojis',
    r.top.length > 0
      ? r.top.map((e, i) => `${i + 1}. ${escapeMarkdown(e.name)} — ${fmt(e.count)} (${e.share}%)`).join('\n')
      : '—',
  );
  addField(
    embed,
    'Top givers',
    r.topGivers.length > 0
      ? r.topGivers.map((g, i) => `${i + 1}. ${nameOf(g.member)} — ${fmt(g.count)}`).join('\n')
      : '—',
    true,
  );
  addField(
    embed,
    'Top receivers',
    r.topReceivers.length > 0
      ? r.topReceivers.map((g, i) => `${i + 1}. ${nameOf(g.member)} — ${fmt(g.count)}`).join('\n')
      : '—',
    true,
  );
  return embed;
}

export function membershipEmbed(dash: DashboardResponse): EmbedBuilder {
  const m = dash.membership;
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle(`${dash.guild.name} — Membership`)
    .setDescription(rangeLine(dash));
  addField(embed, 'Current members', fmt(m.current), true);
  addField(embed, 'Bots', fmt(m.bots), true);
  addField(embed, 'Net change in range', `${m.net >= 0 ? '+' : ''}${fmt(m.net)}`, true);
  addField(embed, 'Joined in range', fmt(m.joined), true);
  addField(embed, 'Left in range', fmt(m.left), true);
  addField(embed, 'Tracking since', m.trackingSince ? dateOnly(m.trackingSince, dash.timezone) : '—', true);
  addField(
    embed,
    'Recent joins',
    m.recent.length > 0
      ? m.recent.map((r, i) => `${i + 1}. ${escapeMarkdown(r.name)} — ${dateOnly(r.joinedAt, dash.timezone)}`).join('\n')
      : '—',
  );
  return embed;
}

export function statusEmbed(ctx: CommandContext): EmbedBuilder {
  const info = ctx.getBotInfo();
  const totalMessages = Number(
    get<{ c: number }>(ctx.db, 'SELECT COUNT(*) AS c FROM messages WHERE deleted_at IS NULL')?.c ?? 0,
  );
  const humanMembers = Number(
    get<{ c: number }>(ctx.db, 'SELECT COUNT(*) AS c FROM members WHERE is_bot = 0 AND is_current = 1')?.c ?? 0,
  );
  const lastMessageAt =
    get<{ ts: number | null }>(ctx.db, 'SELECT MAX(created_at) AS ts FROM messages WHERE deleted_at IS NULL')?.ts ?? null;
  const bf = info.backfill;
  const backfillState = bf.running ? 'running' : bf.done ? 'done' : 'not started';
  const embed = new EmbedBuilder()
    .setColor(info.ready && info.inGuild ? COLOR_OK : COLOR_WARN)
    .setTitle('Patha — Bot status');
  addField(
    embed,
    'Bot',
    [
      `Status: ${info.status}${info.ready ? ' ✅' : ''}`,
      `Connected: ${info.connected ? 'yes' : 'no'} · In server: ${info.inGuild ? 'yes' : 'no'}`,
      `Tag: ${info.tag ?? '—'} · Ping: ${info.pingMs !== null ? `${info.pingMs} ms` : '—'}`,
      `Message Content: ${info.messageContent ? 'active' : 'inactive'}`,
    ].join('\n'),
  );
  addField(
    embed,
    'Backfill',
    [
      `State: ${backfillState}`,
      `Channels: ${fmt(bf.channelsDone)}/${fmt(bf.channelsTotal)} · Pages: ${fmt(bf.pages)} · Messages: ${fmt(bf.messages)}`,
      `Blocked channels: ${fmt(bf.blocked)}${bf.currentChannel ? ` · Currently: ${escapeMarkdown(bf.currentChannel)}` : ''}`,
    ].join('\n'),
  );
  addField(
    embed,
    'Stored data',
    [
      `Messages: ${fmt(totalMessages)} (non-deleted)`,
      `Current human members: ${fmt(humanMembers)}`,
      `Last message: ${lastMessageAt ? `${dateTime(lastMessageAt, ctx.time.tz)} (${timeAgo(lastMessageAt)})` : '—'}`,
    ].join('\n'),
  );
  if (info.error) addField(embed, 'Last error', info.error);
  if (ctx.config.dashboardUrl) embed.setFooter({ text: `Dashboard: ${ctx.config.dashboardUrl}` });
  return embed;
}

export function helpEmbed(dashboardUrl = ''): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle('Patha bot commands')
    .setDescription(
      [
        'All dashboard data is available through slash commands. Range options: `7d`, `30d` (default), `90d`, `all`.',
        '',
        '**Server stats**',
        '`/overview [range]` — headline totals, comparisons, peak day',
        '`/live` — online members, voice channels, recent message rate',
        '`/activity [range]` — busiest weekday/hour and late-night share',
        '`/members [range] [sort] [limit]` — leaderboard (messages, voice, reactions, active days)',
        '`/channels [range] [sort] [limit]` — channel activity',
        '`/voice [range]` — voice time, sessions, peak concurrency, top users/channels',
        '`/messages [range]` — message mix: types, media, authors, flags',
        '`/reactions [range]` — top emojis, givers and receivers',
        '`/membership [range]` — joins, leaves, net change, recent joins',
        '`/status` — bot connection, backfill progress and stored counts',
        '',
        '**Triggers & voice**',
        '`/trigger add <trigger> <response>` — create/update an automatic text trigger (Manage Server permission)',
        '`/trigger remove <trigger>` — delete a trigger (Manage Server permission)',
        '`/trigger list` — list automatic triggers',
        '`/playclip` — join your voice channel, play the configured clip, then leave',
        '`/reset` — forget your recent AI conversation context in this channel',
        '',
        'Automatic triggers reply whenever someone sends the exact phrase anywhere in the server (case-insensitive, extra spaces ignored, trailing `?` optional).',
      ].join('\n'),
    );
  if (dashboardUrl) embed.setFooter({ text: `Dashboard: ${dashboardUrl}` });
  return embed;
}

export function triggerListEmbed(triggers: TriggerRow[]): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLOR_PRIMARY)
    .setTitle('Automatic triggers')
    .setFooter({
      text: `${triggers.length} trigger${triggers.length === 1 ? '' : 's'} · exact match, case-insensitive, trailing ? optional`,
    });
  if (triggers.length === 0) {
    embed.setDescription('No triggers configured. Add one with `/trigger add`.');
    return embed;
  }
  const lines: string[] = [];
  let used = 0;
  let shown = 0;
  for (const t of triggers) {
    const line = `${shown + 1}. **${escapeMarkdown(t.trigger_text)}** → ${t.response}`;
    if (used + line.length + 1 > 3900) break;
    lines.push(line);
    used += line.length + 1;
    shown++;
  }
  const remaining = triggers.length - shown;
  if (remaining > 0) lines.push(`…and ${remaining} more`);
  embed.setDescription(lines.join('\n'));
  return embed;
}

// ---------------------------------------------------------------------------
// Interaction handlers
// ---------------------------------------------------------------------------

function getRange(interaction: ChatInputCommandInteraction): RangeKey {
  return parseRangeKey(interaction.options.getString('range') ?? '30d') ?? '30d';
}

function getDashboard(ctx: CommandContext, interaction: ChatInputCommandInteraction): DashboardResponse {
  const now = Date.now();
  return buildDashboard(ctx.db, ctx.time, getRange(interaction), ctx.getLiveInfo(now), now);
}

async function withDashboard(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
  build: (dash: DashboardResponse) => EmbedBuilder,
  ephemeral = false,
): Promise<void> {
  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
  const dash = getDashboard(ctx, interaction);
  await interaction.editReply({ embeds: [build(dash)], allowedMentions: { parse: [] } });
}

function hasManageServer(interaction: ChatInputCommandInteraction): boolean {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

const SAVE_ERROR_TEXT: Record<string, string> = {
  empty_trigger: 'The trigger phrase cannot be empty.',
  trigger_too_long: `The trigger phrase must be at most ${TRIGGER_MAX_LENGTH} characters.`,
  empty_response: 'The response cannot be empty.',
  response_too_long: `The response must be at most ${RESPONSE_MAX_LENGTH} characters.`,
};

async function handleTrigger(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const sub = interaction.options.getSubcommand();
  if (sub === 'list') {
    await interaction.deferReply();
    await interaction.editReply({ embeds: [triggerListEmbed(listTriggers(ctx.db))], allowedMentions: { parse: [] } });
    return;
  }

  if (!hasManageServer(interaction)) {
    await interaction.reply({
      content: 'You need the **Manage Server** permission to add or remove triggers.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (sub === 'add') {
    const trigger = interaction.options.getString('trigger', true);
    const response = interaction.options.getString('response', true);
    const result = saveTrigger(ctx.db, trigger, response, interaction.user.id);
    if (!result.ok) {
      await interaction.editReply({ content: SAVE_ERROR_TEXT[result.error] ?? 'Invalid trigger.' });
      return;
    }
    const t = result.trigger;
    await interaction.editReply({
      content: result.updated
        ? `Updated trigger: **${escapeMarkdown(t.trigger_text)}** → ${t.response}`
        : `Created trigger: **${escapeMarkdown(t.trigger_text)}** → ${t.response}`,
      allowedMentions: { parse: [] },
    });
    return;
  }
  if (sub === 'remove') {
    const trigger = interaction.options.getString('trigger', true);
    const removed = removeTrigger(ctx.db, trigger);
    await interaction.editReply({
      content: removed ? `Removed trigger: **${escapeMarkdown(trigger.trim())}**` : 'No trigger matched that phrase.',
      allowedMentions: { parse: [] },
    });
    return;
  }
  await interaction.editReply({ content: 'Unknown trigger subcommand.' });
}

export async function handleChatCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  switch (interaction.commandName) {
    case 'overview':
      await withDashboard(interaction, ctx, (d) => overviewEmbed(d, ctx.config.dashboardUrl));
      return;
    case 'live':
      await withDashboard(interaction, ctx, (d) => liveEmbed(d));
      return;
    case 'activity':
      await withDashboard(interaction, ctx, (d) => activityEmbed(d));
      return;
    case 'members': {
      const sort = interaction.options.getString('sort') ?? 'messages';
      const limit = interaction.options.getInteger('limit') ?? 10;
      await withDashboard(interaction, ctx, (d) => membersEmbed(d, sort, limit));
      return;
    }
    case 'channels': {
      const sort = interaction.options.getString('sort') ?? 'messages';
      const limit = interaction.options.getInteger('limit') ?? 10;
      await withDashboard(interaction, ctx, (d) => channelsEmbed(d, sort, limit));
      return;
    }
    case 'voice':
      await withDashboard(interaction, ctx, (d) => voiceEmbed(d));
      return;
    case 'messages':
      await withDashboard(interaction, ctx, (d) => messagesEmbed(d));
      return;
    case 'reactions':
      await withDashboard(interaction, ctx, (d) => reactionsEmbed(d));
      return;
    case 'membership':
      await withDashboard(interaction, ctx, (d) => membershipEmbed(d));
      return;
    case 'status':
      await interaction.deferReply();
      await interaction.editReply({ embeds: [statusEmbed(ctx)], allowedMentions: { parse: [] } });
      return;
    case 'trigger':
      await handleTrigger(interaction, ctx);
      return;
    case 'playclip':
      await ctx.playClip(interaction);
      return;
    case 'reset':
      await ctx.resetAiContext(interaction);
      return;
    case 'help':
      await interaction.reply({ embeds: [helpEmbed(ctx.config.dashboardUrl)], allowedMentions: { parse: [] } });
      return;
    default:
      await interaction.reply({ content: 'Unknown command.', flags: MessageFlags.Ephemeral });
  }
}

export async function handleAutocomplete(
  interaction: AutocompleteInteraction,
  ctx: Pick<CommandContext, 'db'>,
): Promise<void> {
  try {
    if (interaction.commandName === 'trigger' && interaction.options.getSubcommand(false) === 'remove') {
      const focused = interaction.options.getFocused() ?? '';
      const raw = focused.toLowerCase();
      const norm = normalizeTriggerText(focused);
      const choices = listTriggers(ctx.db)
        .filter(
          (t) =>
            !focused ||
            (norm && t.trigger_norm.includes(norm)) ||
            t.trigger_text.toLowerCase().includes(raw),
        )
        .slice(0, 25)
        .map((t) => ({
          name: truncate(t.trigger_text, 100),
          value: truncate(t.trigger_text, 100),
        }));
      await interaction.respond(choices);
      return;
    }
    await interaction.respond([]);
  } catch {
    try {
      await interaction.respond([]);
    } catch {
      /* ignore */
    }
  }
}
