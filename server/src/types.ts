/** Shared API contract types (imported type-only by the web app). */

export type RangeKey = '7d' | '30d' | '90d' | 'all';
export const RANGE_KEYS: RangeKey[] = ['7d', '30d', '90d', 'all'];

export interface RangeInfo {
  key: RangeKey;
  from: string; // YYYY-MM-DD (reporting timezone)
  to: string;
  days: number;
  prevFrom: string | null;
  prevTo: string | null;
  label: string;
  prevLabel: string | null;
  granularity: 'day' | 'week';
}

export interface StatDelta {
  current: number;
  previous: number | null;
  diff: number | null;
  pct: number | null;
}

export interface SeriesPoint {
  day: string;
  endDay: string;
  label: string;
  messages: number;
  voiceSeconds: number;
  reactions: number;
  activeMembers: number;
  joins: number;
  leaves: number;
  members: number;
}

export interface OverviewStats {
  messages: StatDelta;
  activeMembers: StatDelta;
  membersTotal: number;
  voiceSeconds: StatDelta;
  reactions: StatDelta;
  peak: { day: string; label: string; messages: number } | null;
  avgMessagesPerDay: number;
  trackingSince: string | null;
  firstDayWithData: string | null;
  lastMessageAt: number | null;
}

export interface BackfillInfo {
  running: boolean;
  done: boolean;
  channelsTotal: number;
  channelsDone: number;
  pages: number;
  messages: number;
  currentChannel: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  blocked: number;
}

export type PresenceStatus = 'online' | 'idle' | 'dnd';

export interface LiveMember {
  id: string;
  name: string;
  avatarUrl: string | null;
  status: PresenceStatus;
}

export interface LiveVoiceChannel {
  id: string;
  name: string;
  count: number;
  members: { id: string; name: string; avatarUrl: string | null }[];
}

export interface BotInfo {
  configured: boolean;
  connected: boolean;
  ready: boolean;
  status: string;
  tag: string | null;
  pingMs: number | null;
  lastEventAt: number | null;
  inGuild: boolean;
  error: string | null;
  /** True when the bot requested Discord's Message Content intent, so rich media/link detection is active. */
  messageContent: boolean;
  backfill: BackfillInfo;
}

export interface LiveInfo {
  ts: number;
  bot: BotInfo;
  online: { online: number; idle: number; dnd: number; offline: number; total: number };
  membersOnline: LiveMember[];
  voiceChannels: LiveVoiceChannel[];
  inVoice: number;
  messagesLast5m: number;
  messagesPerMinute5: number;
  messagesLastHour: number;
  lastMessageAt: number | null;
  hasLive: boolean;
}

export interface HeatmapInfo {
  grid: number[][]; // [7][24], index 0 = Monday, hour 0..23 in reporting timezone
  max: number;
  total: number;
  top: { dow: number; hour: number; value: number }[];
  nightShare: number; // share of messages between 21:00 and 00:59
  busiestDay: number | null;
  busiestHour: number | null;
}

export interface MemberRef {
  id: string;
  name: string;
  username: string;
  avatarUrl: string | null;
}

export interface LeaderRow {
  member: MemberRef;
  messages: number;
  voiceSeconds: number;
  reactionsReceived: number;
  activeDays: number;
  lastActiveDay: string | null;
}

export interface MembersInfo {
  totalActive: number;
  totalMembers: number;
  rows: LeaderRow[];
}

export interface ChannelRow {
  id: string;
  name: string;
  type: 'text' | 'voice' | 'other';
  category: string | null;
  messages: number;
  share: number;
  activeMembers: number;
  voiceSeconds: number;
  reactions: number;
}

export interface VoiceInfo {
  totalSeconds: number;
  sessions: number;
  peakConcurrent: number;
  activeMembers: number;
  topMembers: { member: MemberRef; seconds: number }[];
  topChannels: { id: string; name: string; seconds: number }[];
}

export type MessageBucket = 'text' | 'reply' | 'attachment' | 'sticker' | 'embed' | 'link' | 'command' | 'system';

export type MediaKind = 'image' | 'video' | 'gif' | 'audio' | 'file' | 'sticker' | 'embed' | 'link';

export interface MessageTypesInfo {
  totalHuman: number;
  totalAll: number;
  buckets: { key: MessageBucket; label: string; count: number; share: number }[];
  media: { key: MediaKind; label: string; count: number; share: number }[];
  authors: { key: 'members' | 'bots' | 'webhooks'; label: string; count: number; share: number }[];
  flags: {
    replies: number;
    attachments: number;
    embeds: number;
    commands: number;
    edited: number;
    deleted: number;
    images: number;
    videos: number;
    gifs: number;
    audio: number;
    files: number;
    links: number;
    stickers: number;
  };
}

export interface ReactionsInfo {
  total: number;
  uniqueEmojis: number;
  top: { key: string; name: string; emojiId: string | null; url: string | null; count: number; share: number }[];
  topGivers: { member: MemberRef; count: number }[];
  topReceivers: { member: MemberRef; count: number }[];
}

export interface MembershipInfo {
  current: number;
  joined: number;
  left: number;
  net: number;
  bots: number;
  recent: { id: string; name: string; avatarUrl: string | null; joinedAt: number; isBot: boolean }[];
  series: { day: string; label: string; members: number; joined: number; left: number }[];
  trackingSince: number | null;
}

export interface GuildInfo {
  id: string;
  name: string;
  iconUrl: string | null;
  createdAt: number | null;
  description: string | null;
}

export interface DashboardResponse {
  generatedAt: number;
  range: RangeInfo;
  guild: GuildInfo;
  timezone: string;
  hasData: boolean;
  overview: OverviewStats;
  series: SeriesPoint[];
  heatmap: HeatmapInfo;
  live: LiveInfo;
  members: MembersInfo;
  channels: ChannelRow[];
  voice: VoiceInfo;
  messageTypes: MessageTypesInfo;
  reactions: ReactionsInfo;
  membership: MembershipInfo;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  uptimeSec: number;
  db: 'ok' | 'error';
  time: number;
  version: string;
  bot: BotInfo;
  data: { messages: number; members: number; lastMessageAt: number | null };
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
