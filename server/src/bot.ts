import fs from 'node:fs';
import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  PermissionFlagsBits,
  ChannelType,
  type ChatInputCommandInteraction,
  type Collection,
  type Guild,
  type GuildChannel,
  type GuildMember,
  type Message,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type Presence,
  type Snowflake,
  type TextChannel,
  type User,
  type VoiceState,
} from 'discord.js';
import { AiResponder, normalizeMentionText, type AiImageInput } from './ai.js';
import {
  AI_CONTEXT_CLEARED_TEXT,
  AiContextStore,
  isForgetCommand,
} from './ai-context.js';
import { classifyMessageMedia, messageBucket, emojiKey, type EmbedLike } from './classify.js';
import {
  commandData,
  handleAutocomplete,
  handleChatCommand,
  type CommandContext,
} from './commands.js';
import type { AppConfig } from './config.js';
import {
  all,
  avatarUrl,
  get,
  getMeta,
  memberDisplayName,
  run,
  setMeta,
  tx,
  upsertChannel,
  upsertMember,
  type DB,
  type MemberRow,
} from './db.js';
import { log } from './log.js';
import { closeOpenVoiceSessions, flushDirty, markDirty } from './rollups.js';
import type { TimeHelpers } from './time.js';
import { findTriggerMatch, seedDefaultTriggers } from './triggers.js';
import type { BackfillInfo, BotInfo, LiveInfo, LiveMember, LiveVoiceChannel, PresenceStatus } from './types.js';
import { VoiceClipPlayer } from './voice.js';

interface BotDeps {
  db: DB;
  time: TimeHelpers;
  config: AppConfig;
  onChange?: () => void;
  /** Optional fetch override for tests. */
  fetchImpl?: typeof fetch;
}

interface BotState {
  configured: boolean;
  connected: boolean;
  ready: boolean;
  status: string;
  tag: string | null;
  pingMs: number | null;
  lastEventAt: number | null;
  inGuild: boolean;
  error: string | null;
}

interface MessageMeta {
  id: string;
  channelId: string | null;
  authorId: string;
  authorIsBot: boolean;
  isWebhook: boolean;
  type: number;
  hasReply: boolean;
  replyToId: string | null;
  hasAttachment: boolean;
  hasEmbed: boolean;
  hasLink: boolean;
  attachmentCount: number;
  imageCount: number;
  videoCount: number;
  gifCount: number;
  audioCount: number;
  fileCount: number;
  stickerCount: number;
  embedCount: number;
  linkCount: number;
  /** False when Discord withheld message content (no Message Content intent), so media must not clobber stored rows. */
  mediaAvailable: boolean;
  createdTimestamp: number;
}

interface ExistingMessageMeta {
  type: number;
  bucket: string;
  has_reply: number;
  reply_to_id: string | null;
  has_attachment: number;
  has_embed: number;
  has_link: number;
  attachment_count: number;
  image_count: number;
  video_count: number;
  gif_count: number;
  audio_count: number;
  file_count: number;
  sticker_count: number;
  embed_count: number;
  link_count: number;
}

const MEDIA_RESCAN_META = 'media_rescan_v1';

/** Gateway intents requested for the bot, based on configuration. */
export function buildGatewayIntents(
  config: Pick<AppConfig, 'enableMembers' | 'enablePresence' | 'enableMessageContent'>,
): GatewayIntentBits[] {
  const intents: GatewayIntentBits[] = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
  ];
  if (config.enableMembers) intents.push(GatewayIntentBits.GuildMembers);
  if (config.enablePresence) intents.push(GatewayIntentBits.GuildPresences);
  if (config.enableMessageContent) intents.push(GatewayIntentBits.MessageContent);
  return intents;
}

function isBotMentioned(message: Message, content: string, botId: string): boolean {
  const users = (message.mentions as unknown as { users?: { has?: (id: string) => boolean } } | undefined)?.users;
  if (users && typeof users.has === 'function' && users.has(botId)) return true;
  const escaped = botId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`<@!?${escaped}>`).test(content);
}

function channelParentId(channel: unknown): string | null {
  if (!channel || typeof channel !== 'object') return null;
  const c = channel as { parentId?: unknown; parent?: { id?: unknown } | null };
  if (typeof c.parentId === 'string' && c.parentId) return c.parentId;
  if (c.parent && typeof c.parent.id === 'string' && c.parent.id) return c.parent.id;
  return null;
}

function collectImageAttachments(message: Message): AiImageInput[] {
  const attachments = message.attachments as unknown as { values?: () => Iterable<unknown> } | null | undefined;
  if (!attachments || typeof attachments.values !== 'function') return [];
  const out: AiImageInput[] = [];
  for (const item of attachments.values()) {
    if (!item || typeof item !== 'object') continue;
    const a = item as { url?: unknown; contentType?: unknown; size?: unknown; name?: unknown; filename?: unknown };
    if (typeof a.url !== 'string' || !a.url) continue;
    const contentType = typeof a.contentType === 'string' ? a.contentType : null;
    const name = typeof a.name === 'string' ? a.name : typeof a.filename === 'string' ? a.filename : '';
    const looksImage = contentType
      ? /^image\//i.test(contentType)
      : /\.(png|jpe?g|webp|gif)(\?|$)/i.test(a.url) || /\.(png|jpe?g|webp|gif)$/i.test(name);
    if (!looksImage) continue;
    out.push({
      url: a.url,
      contentType,
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : null,
      filename: name || null,
    });
    if (out.length >= 4) break;
  }
  return out;
}

interface ProgressRow {
  channel_id: string;
  before_id: string | null;
  pages: number;
  done: number;
  blocked: number;
  messages: number;
  updated_at: number | null;
}

type FetchableTextChannel = TextChannel & {
  messages: { fetch(opts?: { limit?: number; before?: string }): Promise<Collection<Snowflake, Message>> };
};

const FETCHABLE_TYPES = new Set<number>([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
const STATUS_ORDER: Record<PresenceStatus, number> = { online: 0, idle: 1, dnd: 2 };

export class PathaBot {
  private readonly db: DB;
  private readonly time: TimeHelpers;
  private readonly config: AppConfig;
  private readonly onChange?: () => void;

  private client: Client | null = null;
  private st: BotState = {
    configured: false,
    connected: false,
    ready: false,
    status: 'starting',
    tag: null,
    pingMs: null,
    lastEventAt: null,
    inGuild: false,
    error: null,
  };
  private bf: BackfillInfo = {
    running: false,
    done: false,
    channelsTotal: 0,
    channelsDone: 0,
    pages: 0,
    messages: 0,
    currentChannel: null,
    startedAt: null,
    finishedAt: null,
    blocked: 0,
  };

  private stopping = false;
  private fatal = false;
  private syncRunning = false;
  private backfillRunning = false;
  private catchUpRunning = false;
  private mediaRescanPrepared = false;
  private messageContentActive = false;
  private contentFallbackTried = false;
  private commandsRegistered = false;
  private readonly clipPlayer = new VoiceClipPlayer();
  private readonly ai: AiResponder;
  private readonly aiContext: AiContextStore;

  private botIds = new Set<string>();
  private knownMembers = new Set<string>();
  private knownChannels = new Set<string>();

  private timers: NodeJS.Timeout[] = [];

  constructor(deps: BotDeps) {
    this.db = deps.db;
    this.time = deps.time;
    this.config = deps.config;
    this.onChange = deps.onChange;
    this.ai = new AiResponder({
      config: this.config.ai,
      db: this.db,
      time: this.time,
      fetchImpl: deps.fetchImpl,
    });
    this.aiContext = new AiContextStore({
      maxMessages: this.config.ai.contextMessages,
      ttlMs: this.config.ai.contextTtlMin * 60_000,
    });
    this.botIds = new Set(
      all<{ id: string }>(this.db, 'SELECT id FROM members WHERE is_bot = 1').map((r) => r.id),
    );
    this.knownMembers = new Set(all<{ id: string }>(this.db, 'SELECT id FROM members').map((r) => r.id));
    this.knownChannels = new Set(all<{ id: string }>(this.db, 'SELECT id FROM channels').map((r) => r.id));
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  start(): void {
    this.stopping = false;
    this.fatal = false;
    this.startTimers();
    setMeta(this.db, 'last_heartbeat_at', String(Date.now()));
    markDirty(this.db, [this.time.localDay(Date.now())]);
    try {
      const seeded = seedDefaultTriggers(this.db, this.config.defaultTriggers);
      if (seeded > 0) log.info('Seeded default triggers', { count: seeded });
    } catch (err) {
      log.warn('Failed to seed default triggers', { error: err });
    }

    if (!this.config.token) {
      this.st.configured = false;
      this.st.status = 'unconfigured';
      log.warn('DISCORD_BOT_TOKEN is not set; running in API-only mode (no live collection)');
      return;
    }
    this.st.configured = true;
    this.st.status = 'connecting';
    this.contentFallbackTried = false;
    this.connectClient(this.config.enableMessageContent);
  }

  private connectClient(withMessageContent: boolean): void {
    if (this.stopping) return;
    this.messageContentActive = withMessageContent;
    const client = new Client({
      intents: buildGatewayIntents({
        enableMembers: this.config.enableMembers,
        enablePresence: this.config.enablePresence,
        enableMessageContent: withMessageContent,
      }),
      partials: [Partials.Message, Partials.Channel, Partials.Reaction],
    });
    this.client = client;
    this.registerHandlers(client);
    client.login(this.config.token).catch((err: unknown) => {
      if (this.fatal || this.stopping || this.client !== client) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.st.connected = false;
      this.st.ready = false;
      this.st.status = 'error';
      this.st.error = 'Discord login failed. Check that DISCORD_BOT_TOKEN is valid.';
      log.error('Discord login failed', { error: msg });
    });
  }

  /** Graceful shutdown: stop timers, flush rollups, close open voice sessions, destroy client. */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    try {
      this.clipPlayer.stop();
    } catch {
      /* ignore */
    }
    try {
      this.samplePresence();
      closeOpenVoiceSessions(this.db, this.time, 'shutdown');
      setMeta(this.db, 'last_heartbeat_at', String(Date.now()));
      flushDirty(this.db, this.time, 1000);
    } catch (err) {
      log.warn('shutdown bookkeeping failed', { error: err });
    }
    try {
      if (this.client) await this.client.destroy();
    } catch {
      /* ignore */
    }
    this.st.connected = false;
    this.st.ready = false;
    this.st.status = 'offline';
  }

  private startTimers(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];

    // Persist a heartbeat so a crash never counts downtime as voice time.
    this.timers.push(
      setInterval(() => {
        try {
          setMeta(this.db, 'last_heartbeat_at', String(Date.now()));
        } catch (err) {
          log.warn('heartbeat failed', { error: err });
        }
      }, this.config.heartbeatSec * 1000),
    );

    // Keep today's partition dirty so open voice sessions and late data are reflected.
    this.timers.push(
      setInterval(() => {
        try {
          markDirty(this.db, [this.time.localDay(Date.now())]);
        } catch {
          /* ignore */
        }
      }, 15_000),
    );

    // Rollup worker: recompute dirty day partitions from raw facts.
    this.timers.push(
      setInterval(() => {
        try {
          const n = flushDirty(this.db, this.time, 80);
          if (n > 0) this.changed();
        } catch (err) {
          log.error('rollup flush failed', { error: err });
        }
      }, 1200),
    );

    // Presence snapshot sampler (status counts only, no per-user history, no activity names).
    this.timers.push(
      setInterval(() => {
        try {
          this.samplePresence();
        } catch (err) {
          log.debug('presence sample failed', { error: err });
        }
      }, this.config.presenceSampleSec * 1000),
    );

    // Refresh gateway ping for the health/live payloads.
    this.timers.push(
      setInterval(() => {
        if (this.client?.isReady()) {
          this.st.pingMs = Math.round(this.client.ws.ping);
        }
      }, 30_000),
    );
  }

  private changed(): void {
    try {
      this.onChange?.();
    } catch {
      /* ignore */
    }
  }

  private touch(): void {
    this.st.lastEventAt = Date.now();
  }

  // -------------------------------------------------------------------------
  // Public state accessors
  // -------------------------------------------------------------------------

  backfillActive(): boolean {
    return this.bf.running;
  }

  getBotInfo(): BotInfo {
    const ping = this.client?.isReady() ? Math.round(this.client.ws.ping) : null;
    return {
      configured: this.st.configured,
      connected: this.st.connected,
      ready: this.st.ready,
      status: this.st.status,
      tag: this.st.tag,
      pingMs: ping ?? this.st.pingMs,
      lastEventAt: this.st.lastEventAt,
      inGuild: this.st.inGuild,
      error: this.st.error,
      messageContent: this.messageContentActive,
      backfill: { ...this.bf },
    };
  }

  getLiveInfo(now = Date.now()): LiveInfo {
    const bot = this.getBotInfo();
    const directory = new Map<string, MemberRow>(all<MemberRow>(this.db, 'SELECT * FROM members').map((m) => [m.id, m]));
    let totalHuman = 0;
    for (const m of directory.values()) if (m.is_bot === 0 && m.is_current === 1) totalHuman++;

    let online = 0;
    let idle = 0;
    let dnd = 0;
    const membersOnline: LiveMember[] = [];
    const voiceMap = new Map<string, LiveVoiceChannel>();

    const client = this.client;
    let guild: Guild | undefined;
    if (client && client.isReady()) guild = client.guilds.cache.get(this.config.guildId);

    if (guild && this.st.ready) {
      try {
        const memberName = (id: string): { name: string; avatarUrl: string | null } => {
          const cached = guild.members.cache.get(id);
          const row = directory.get(id);
          return {
            name: cached?.displayName ?? memberDisplayName(row ?? { id }),
            avatarUrl: avatarUrl(id, cached ? cached.user.avatar : row?.avatar),
          };
        };
        for (const p of guild.presences.cache.values()) {
          if (this.isBotUser(p.userId, guild)) continue;
          const status = p.status;
          if (status !== 'online' && status !== 'idle' && status !== 'dnd') continue;
          if (status === 'online') online++;
          else if (status === 'idle') idle++;
          else dnd++;
          const info = memberName(p.userId);
          membersOnline.push({ id: p.userId, name: info.name, avatarUrl: info.avatarUrl, status });
        }
        membersOnline.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name));

        for (const vs of guild.voiceStates.cache.values()) {
          if (!vs.channelId || this.isBotUser(vs.id, guild)) continue;
          let entry = voiceMap.get(vs.channelId);
          if (!entry) {
            const ch = vs.channel ?? guild.channels.cache.get(vs.channelId);
            entry = { id: vs.channelId, name: ch?.name ?? 'voice', count: 0, members: [] };
            voiceMap.set(vs.channelId, entry);
          }
          const info = memberName(vs.id);
          entry.members.push({ id: vs.id, name: info.name, avatarUrl: info.avatarUrl });
          entry.count++;
        }
      } catch (err) {
        log.debug('live snapshot failed', { error: err });
      }
    }

    const voiceChannels = [...voiceMap.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const inVoice = voiceChannels.reduce((a, c) => a + c.count, 0);
    const offline = Math.max(0, totalHuman - (online + idle + dnd));

    const fiveMinAgo = now - 5 * 60_000;
    const hourAgo = now - 60 * 60_000;
    const last5m = Number(
      get<{ c: number }>(
        this.db,
        'SELECT COUNT(*) AS c FROM messages WHERE created_at >= ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL',
        fiveMinAgo,
      )?.c ?? 0,
    );
    const lastHour = Number(
      get<{ c: number }>(
        this.db,
        'SELECT COUNT(*) AS c FROM messages WHERE created_at >= ? AND author_is_bot = 0 AND is_webhook = 0 AND deleted_at IS NULL',
        hourAgo,
      )?.c ?? 0,
    );
    const lastMessageAt =
      get<{ ts: number | null }>(this.db, 'SELECT MAX(created_at) AS ts FROM messages WHERE deleted_at IS NULL')?.ts ?? null;

    return {
      ts: now,
      bot,
      online: { online, idle, dnd, offline, total: totalHuman },
      membersOnline: membersOnline.slice(0, 24),
      voiceChannels,
      inVoice,
      messagesLast5m: last5m,
      messagesPerMinute5: Math.round((last5m / 5) * 10) / 10,
      messagesLastHour: lastHour,
      lastMessageAt,
      hasLive: bot.ready && bot.inGuild,
    };
  }

  private isBotUser(userId: string, guild?: Guild): boolean {
    if (this.botIds.has(userId)) return true;
    const g = guild ?? (this.client?.isReady() ? this.client.guilds.cache.get(this.config.guildId) : undefined);
    const m = g?.members.cache.get(userId);
    if (m) return m.user.bot;
    return false;
  }

  private samplePresence(): void {
    const live = this.getLiveInfo();
    let totalHuman = 0;
    for (const m of all<MemberRow>(this.db, 'SELECT * FROM members WHERE is_bot = 0 AND is_current = 1')) totalHuman++;
    if (!live.hasLive || totalHuman === 0) return;
    // Presence data is only meaningful once at least one presence has been observed.
    if (live.online.online + live.online.idle + live.online.dnd === 0 && totalHuman > 1) return;
    const ts = Date.now();
    run(
      this.db,
      `INSERT INTO presence_samples (ts, online, idle, dnd, offline, total) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(ts) DO UPDATE SET online = excluded.online, idle = excluded.idle, dnd = excluded.dnd, offline = excluded.offline, total = excluded.total`,
      ts,
      live.online.online,
      live.online.idle,
      live.online.dnd,
      live.online.offline,
      live.online.total,
    );
  }

  // -------------------------------------------------------------------------
  // Discord event wiring
  // -------------------------------------------------------------------------

  private registerHandlers(client: Client): void {
    client.once(Events.ClientReady, (c) => {
      if (this.stopping) return;
      this.st.connected = true;
      this.st.ready = true;
      this.st.status = 'ready';
      this.st.tag = c.user?.tag ?? null;
      this.st.pingMs = Math.round(c.ws.ping);
      this.st.lastEventAt = Date.now();
      log.info('Discord client ready', { tag: this.st.tag });
      void this.syncGuild();
    });

    client.on(Events.GuildCreate, (guild) => {
      if (guild.id !== this.config.guildId) return;
      this.touch();
      if (client.isReady()) void this.syncGuild();
    });

    client.on(Events.ShardDisconnect, (event, _shardId) => {
      if (this.client !== client || this.fatal) return;
      this.st.connected = false;
      this.st.ready = false;
      const code = event?.code ?? 0;
      if (code === 4014 && this.messageContentActive && !this.contentFallbackTried) {
        this.contentFallbackTried = true;
        this.st.status = 'connecting';
        log.warn(
          'Message Content intent is not enabled in the Discord Developer Portal; reconnecting without rich message metadata detection',
          { code },
        );
        // The rescan only makes sense while Message Content metadata is flowing; let a
        // future run with the intent enabled restart it if this fallback cut it short.
        this.clearMediaRescanPrepared();
        this.connectClient(false);
        void client.destroy().catch(() => {});
        return;
      }
      if (code === 4004 || code === 4013 || code === 4014) {
        this.fatal = true;
        this.st.status = 'error';
        if (code === 4004) {
          this.st.error = 'Discord rejected the bot token (close code 4004). Reset the token and update DISCORD_BOT_TOKEN.';
        } else if (code === 4014) {
          const missing = [
            this.config.enableMembers ? 'Server Members' : null,
            this.config.enablePresence ? 'Presence' : null,
          ].filter((x): x is string => Boolean(x));
          this.st.error = `A privileged gateway intent is not enabled in the Discord Developer Portal (close code 4014).${
            missing.length > 0 ? ` Enable the ${missing.join(' and ')} ${missing.length > 1 ? 'intents' : 'intent'}.` : ''
          }`;
        } else {
          this.st.error = `Discord closed the gateway with code ${code}.`;
        }
        log.error('Fatal gateway close; not reconnecting', { code });
        void client.destroy();
        return;
      }
      this.st.status = 'reconnecting';
      log.warn('Gateway disconnected; discord.js will reconnect', { code });
    });

    client.on(Events.ShardResume, (_shardId, _replayed) => {
      if (this.stopping || this.fatal) return;
      this.st.connected = true;
      this.st.ready = true;
      this.st.status = 'ready';
      this.st.error = null;
      log.info('Gateway resumed');
      void this.runCatchUp();
    });

    client.on(Events.ShardReady, () => {
      if (this.stopping || this.fatal) return;
      this.st.connected = true;
      this.st.ready = true;
      this.st.status = 'ready';
    });

    client.on(Events.ShardError, (err) => {
      log.warn('Gateway shard error', { error: err });
    });

    client.on(Events.Error, (err) => {
      log.warn('Discord client error', { error: err });
    });

    client.on(Events.Warn, (msg) => {
      log.debug('Discord client warning', { message: msg });
    });

    client.on(Events.GuildUpdate, (_oldGuild, newGuild) => {
      if (newGuild.id !== this.config.guildId) return;
      this.touch();
      this.upsertGuildRow(newGuild);
    });

    client.on(Events.ChannelCreate, (channel) => this.onChannelUpsert(channel));
    client.on(Events.ChannelUpdate, (_oldCh, newCh) => this.onChannelUpsert(newCh));
    client.on(Events.ChannelDelete, (channel) => this.onChannelDelete(channel.id));
    client.on(Events.ThreadCreate, (thread) => this.onChannelUpsert(thread));
    client.on(Events.ThreadUpdate, (_oldT, newT) => this.onChannelUpsert(newT));
    client.on(Events.ThreadDelete, (thread) => this.onChannelDelete(thread.id));

    client.on(Events.MessageCreate, (message) => this.onMessageCreate(message));
    client.on(Events.MessageUpdate, (_oldMessage, newMessage) => this.onMessageUpdate(newMessage));
    client.on(Events.MessageDelete, (message) => this.onMessageDelete(message.id));
    client.on(Events.MessageBulkDelete, (messages) => this.onBulkDelete(messages));

    client.on(Events.MessageReactionAdd, (reaction, user) => void this.onReaction(reaction, user, 1));
    client.on(Events.MessageReactionRemove, (reaction, user) => void this.onReaction(reaction, user, -1));

    client.on(Events.GuildMemberAdd, (member) => this.onMemberAdd(member));
    client.on(Events.GuildMemberRemove, (member) => this.onMemberRemove(member));
    client.on(Events.GuildMemberUpdate, (_oldMember, newMember) => this.onMemberUpdate(newMember));

    client.on(Events.VoiceStateUpdate, (oldState, newState) => this.onVoiceStateUpdate(oldState, newState));

    client.on(Events.InteractionCreate, (interaction) => {
      if (interaction.isAutocomplete()) {
        void handleAutocomplete(interaction, { db: this.db });
        return;
      }
      if (!interaction.isChatInputCommand()) return;
      this.touch();
      void this.onChatCommand(interaction);
    });

    client.on(Events.PresenceUpdate, (_oldPresence, newPresence) => {
      if (newPresence.guild?.id !== this.config.guildId) return;
      this.touch();
    });
  }

  // -------------------------------------------------------------------------
  // Slash commands + voice clip
  // -------------------------------------------------------------------------

  private async registerSlashCommands(guild: Guild): Promise<void> {
    if (this.commandsRegistered) return;
    try {
      const data = commandData();
      await guild.commands.set(data);
      this.commandsRegistered = true;
      log.info('Registered slash commands', { count: data.length, guildId: guild.id });
    } catch (err) {
      log.warn('Failed to register slash commands', { error: err });
    }
  }

  private async onChatCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const ctx: CommandContext = {
      db: this.db,
      time: this.time,
      config: this.config,
      getLiveInfo: (now?: number) => this.getLiveInfo(now),
      getBotInfo: () => this.getBotInfo(),
      playClip: (i) => this.playClipCommand(i),
      resetAiContext: (i) => this.resetAiContextCommand(i),
    };
    try {
      await handleChatCommand(interaction, ctx);
    } catch (err) {
      log.warn('slash command failed', { command: interaction.commandName, error: err });
      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply({ content: 'Something went wrong while running that command.' });
        } else {
          await interaction.reply({
            content: 'Something went wrong while running that command.',
            flags: MessageFlags.Ephemeral,
          });
        }
      } catch {
        /* ignore */
      }
    }
  }

  private aiChannelAllowed(channelId: string, parentChannelId: string | null): boolean {
    const allowed = this.config.ai.allowedChannelIds;
    if (allowed.length === 0) return true;
    return allowed.includes(channelId) || (Boolean(parentChannelId) && allowed.includes(String(parentChannelId)));
  }

  private async resetAiContextCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    this.aiContext.clear(interaction.channelId ?? '', interaction.user.id);
    await interaction.reply({
      content: AI_CONTEXT_CLEARED_TEXT,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  }

  private async playClipCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const guild = interaction.guild;
    const member = interaction.member as GuildMember | null;
    const channel = member?.voice?.channel ?? null;
    if (!guild || guild.id !== this.config.guildId) {
      await interaction.reply({
        content: 'This command only works inside the configured server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!channel) {
      await interaction.reply({
        content: 'Join a voice channel first, then run `/playclip` again.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!channel.isVoiceBased()) {
      await interaction.reply({
        content: 'That channel is not a voice channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const audioPath = this.config.voiceAudioPath;
    if (!fs.existsSync(audioPath)) {
      log.warn('voice audio file missing', { audioPath });
      await interaction.reply({
        content: 'The voice clip file is missing on the bot host. Set `VOICE_AUDIO_PATH` to a valid audio file.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const me = guild.members.me;
    const perms = me ? channel.permissionsFor(me) : null;
    if (
      perms &&
      (!perms.has(PermissionFlagsBits.Connect) || !perms.has(PermissionFlagsBits.Speak))
    ) {
      await interaction.reply({
        content: `I need **Connect** and **Speak** permissions in <#${channel.id}> to play the clip.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await this.clipPlayer.play(channel, audioPath);
      await interaction.editReply({
        content: `Joining <#${channel.id}> and playing the clip. I'll leave as soon as it finishes.`,
      });
    } catch (err) {
      log.warn('playclip failed', { error: err, channelId: channel.id });
      await interaction.editReply({
        content: `Couldn't play the clip. Make sure I have Connect and Speak permissions in <#${channel.id}>.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Guild sync
  // -------------------------------------------------------------------------

  private upsertGuildRow(guild: Guild): void {
    const now = Date.now();
    run(
      this.db,
      `INSERT INTO guild (id, name, icon, description, created_at, member_count, boost_tier, boost_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name, icon = excluded.icon, description = excluded.description,
         created_at = COALESCE(guild.created_at, excluded.created_at),
         member_count = excluded.member_count, boost_tier = excluded.boost_tier,
         boost_count = excluded.boost_count, updated_at = excluded.updated_at`,
      guild.id,
      guild.name,
      guild.icon ?? null,
      guild.description ?? null,
      guild.createdTimestamp ?? null,
      guild.memberCount ?? null,
      guild.premiumTier ?? 0,
      guild.premiumSubscriptionCount ?? 0,
      now,
    );
  }

  private onChannelUpsert(channel: { id: string; guildId?: string | null; type?: number; name?: string | null; parentId?: string | null; rawPosition?: number; position?: number }): void {
    if (channel.guildId && channel.guildId !== this.config.guildId) return;
    this.touch();
    try {
      upsertChannel(this.db, {
        id: channel.id,
        type: Number(channel.type ?? 0),
        name: channel.name ?? `channel-${channel.id.slice(-4)}`,
        parentId: channel.parentId ?? null,
        position: channel.rawPosition ?? channel.position ?? null,
      });
      this.knownChannels.add(channel.id);
    } catch (err) {
      log.warn('channel upsert failed', { error: err });
    }
  }

  private onChannelDelete(channelId: string): void {
    try {
      const row = get<{ id: string }>(this.db, 'SELECT id FROM channels WHERE id = ?', channelId);
      if (!row) return;
      run(this.db, 'UPDATE channels SET deleted_at = ?, updated_at = ? WHERE id = ?', Date.now(), Date.now(), channelId);
    } catch (err) {
      log.warn('channel delete failed', { error: err });
    }
  }

  private async syncGuild(): Promise<void> {
    if (this.syncRunning || this.stopping) return;
    this.syncRunning = true;
    try {
      const client = this.client;
      if (!client) return;
      let guild: Guild | undefined = client.guilds.cache.get(this.config.guildId);
      if (!guild) {
        try {
          guild = await client.guilds.fetch(this.config.guildId);
        } catch {
          guild = undefined;
        }
      }
      if (!guild) {
        this.st.inGuild = false;
        this.st.status = 'waiting';
        this.st.error = 'The bot is not in the configured Discord server yet. Invite it to start collecting data.';
        log.warn('Configured guild not available to the bot', { guildId: this.config.guildId });
        return;
      }
      this.st.inGuild = true;
      this.st.error = null;
      this.st.status = 'ready';
      if (!getMeta(this.db, 'tracking_since')) setMeta(this.db, 'tracking_since', String(Date.now()));
      this.upsertGuildRow(guild);
      await this.registerSlashCommands(guild);

      // Channels
      try {
        await guild.channels.fetch();
      } catch (err) {
        log.warn('guild.channels.fetch failed', { error: err });
      }
      const seen = new Set<string>();
      const now = Date.now();
      tx(this.db, () => {
        for (const ch of guild!.channels.cache.values()) {
          upsertChannel(
            this.db,
            {
              id: ch.id,
              type: Number(ch.type),
              name: ch.name ?? `channel-${ch.id.slice(-4)}`,
              parentId: ch.parentId ?? null,
              position: 'rawPosition' in ch ? (ch.rawPosition ?? null) : null,
            },
            now,
          );
          seen.add(ch.id);
        }
      });
      this.knownChannels = new Set(seen);

      // Members
      await this.syncMembers(guild);

      // Resume voice sessions for members already connected when the bot starts.
      this.openInitialVoiceSessions(guild);

      this.samplePresence();
      this.touch();

      if (this.config.backfillEnabled) {
        this.prepareMediaRescan();
        void this.runBackfill(guild);
      } else {
        this.bf = { ...this.bf, running: false, done: true };
      }
    } catch (err) {
      log.error('guild sync failed', { error: err });
    } finally {
      this.syncRunning = false;
    }
  }

  private async syncMembers(guild: Guild): Promise<void> {
    let fetched: Collection<Snowflake, GuildMember>;
    try {
      fetched = await guild.members.fetch();
    } catch (err) {
      log.warn('guild.members.fetch failed', { error: err });
      return;
    }
    const now = Date.now();
    const fetchedIds = new Set<string>();
    tx(this.db, () => {
      for (const m of fetched.values()) {
        fetchedIds.add(m.id);
        upsertMember(
          this.db,
          {
            id: m.id,
            username: m.user.username,
            globalName: m.user.globalName ?? null,
            displayName: m.displayName ?? null,
            avatar: m.user.avatar ?? null,
            isBot: m.user.bot,
            joinedAt: m.joinedTimestamp ?? null,
            isCurrent: true,
          },
          now,
        );
        if (m.user.bot) this.botIds.add(m.id);
      }
      const current = all<{ id: string }>(this.db, 'SELECT id FROM members WHERE is_current = 1 AND is_bot = 0');
      for (const row of current) {
        if (!fetchedIds.has(row.id)) {
          run(
            this.db,
            'UPDATE members SET is_current = 0, left_at = COALESCE(left_at, ?), updated_at = ? WHERE id = ?',
            now,
            now,
            row.id,
          );
        }
      }
    });
    this.knownMembers = fetchedIds;
  }

  /** Resolve public profiles for former members who authored backfilled messages. */
  private async resolveMissingAuthors(max = 500): Promise<void> {
    if (!this.client) return;
    const rows = all<{ id: string }>(
      this.db,
      `SELECT DISTINCT m.author_id AS id
       FROM messages m
       LEFT JOIN members u ON u.id = m.author_id
       WHERE u.id IS NULL AND m.author_id <> '' AND m.author_is_bot = 0 AND m.is_webhook = 0
       LIMIT ?`,
      max,
    );
    if (rows.length === 0) return;
    let resolved = 0;
    for (const row of rows) {
      if (this.stopping || this.fatal) break;
      try {
        const user = await this.client.users.fetch(row.id);
        upsertMember(
          this.db,
          {
            id: user.id,
            username: user.username ?? null,
            globalName: user.globalName ?? null,
            displayName: user.displayName ?? null,
            avatar: user.avatar ?? null,
            isBot: Boolean(user.bot),
            joinedAt: null,
            isCurrent: false,
          },
          Date.now(),
        );
        this.knownMembers.add(user.id);
        resolved++;
      } catch (err) {
        log.debug('Former author lookup failed', { id: row.id, error: err });
      }
    }
    log.info('Resolved former message authors', { candidates: rows.length, resolved });
    if (resolved > 0) this.changed();
  }

  private openInitialVoiceSessions(guild: Guild): void {
    const now = Date.now();
    tx(this.db, () => {
      for (const vs of guild.voiceStates.cache.values()) {
        if (!vs.channelId) continue;
        if (this.isBotUser(vs.id, guild)) continue;
        const open = get<{ id: number }>(this.db, 'SELECT id FROM voice_sessions WHERE user_id = ? AND ended_at IS NULL', vs.id);
        if (open) continue;
        const ch = vs.channel ?? guild.channels.cache.get(vs.channelId);
        if (ch) {
          upsertChannel(this.db, {
            id: ch.id,
            type: Number(ch.type),
            name: ch.name ?? `channel-${ch.id.slice(-4)}`,
            parentId: 'parentId' in ch ? (ch.parentId ?? null) : null,
            position: 'rawPosition' in ch ? (ch.rawPosition ?? null) : null,
          }, now);
          this.knownChannels.add(ch.id);
        }
        run(
          this.db,
          'INSERT INTO voice_sessions (user_id, channel_id, started_at, self_stream, self_video) VALUES (?, ?, ?, ?, ?)',
          vs.id,
          vs.channelId,
          now,
          vs.streaming ? 1 : 0,
          vs.selfVideo ? 1 : 0,
        );
      }
      markDirty(this.db, [this.time.localDay(now)], now);
    });
  }

  /**
   * Once, after message-media detection ships, re-fetch channel history so older rows gain
   * attachment/embed/link counts (the old backfill ran without the Message Content intent).
   */
  private prepareMediaRescan(): void {
    if (this.mediaRescanPrepared || !this.messageContentActive) return;
    this.mediaRescanPrepared = true;
    if (getMeta(this.db, MEDIA_RESCAN_META) === '1') return;
    if (getMeta(this.db, 'media_rescan_prepared_v1') === '1') return;
    try {
      const changes = tx(this.db, () => {
        setMeta(this.db, 'media_rescan_prepared_v1', '1');
        return run(
          this.db,
          'UPDATE backfill_progress SET before_id = NULL, pages = 0, done = 0, blocked = 0, messages = 0, updated_at = ?',
          Date.now(),
        ).changes;
      });
      if (changes > 0) log.info('Queued one-time message metadata rescan for existing history', { channels: changes });
    } catch (err) {
      log.warn('Failed to queue message metadata rescan', { error: err });
    }
  }

  private clearMediaRescanPrepared(): void {
    try {
      if (getMeta(this.db, MEDIA_RESCAN_META) !== '1') {
        run(this.db, 'DELETE FROM meta WHERE key = ?', 'media_rescan_prepared_v1');
      }
    } catch {
      /* ignore */
    }
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  private messageToMeta(message: Message): MessageMeta | null {
    try {
      const author = message.author;
      if (!author) return null;
      const attachmentList = message.attachments
        ? [...message.attachments.values()].map((a) => ({
            contentType: a.contentType ?? null,
            name: a.name ?? (a as unknown as { filename?: string | null }).filename ?? null,
          }))
        : [];
      const embedList: EmbedLike[] = Array.isArray(message.embeds)
        ? message.embeds.map((embed) => {
            const raw = ((embed as unknown as { data?: EmbedLike }).data ?? embed) as EmbedLike;
            return {
              type: raw.type ?? null,
              url: raw.url ?? null,
              video: raw.video ?? null,
              image: raw.image ?? null,
              thumbnail: raw.thumbnail ?? null,
              audio: raw.audio ?? null,
            };
          })
        : [];
      const stickerCount = message.stickers && typeof message.stickers.size === 'number' ? message.stickers.size : 0;
      const media = classifyMessageMedia({
        content: typeof message.content === 'string' ? message.content : '',
        attachments: attachmentList,
        embeds: embedList,
        stickerCount,
      });
      const hasReply = message.type === 19 || Boolean(message.reference);
      return {
        id: message.id,
        channelId: message.channelId ?? null,
        authorId: author.id,
        authorIsBot: Boolean(author.bot),
        isWebhook: Boolean(message.webhookId),
        type: Number(message.type ?? 0),
        hasReply,
        replyToId: message.reference?.messageId ?? null,
        hasAttachment: media.attachmentCount > 0,
        hasEmbed: media.embedCount > 0,
        hasLink: media.linkCount > 0,
        attachmentCount: media.attachmentCount,
        imageCount: media.imageCount,
        videoCount: media.videoCount,
        gifCount: media.gifCount,
        audioCount: media.audioCount,
        fileCount: media.fileCount,
        stickerCount: media.stickerCount,
        embedCount: media.embedCount,
        linkCount: media.linkCount,
        mediaAvailable: this.messageContentActive,
        createdTimestamp: message.createdTimestamp ?? Date.now(),
      };
    } catch {
      return null;
    }
  }

  private ensureChannelForMessage(message: Message): void {
    const channel = message.channel as Partial<GuildChannel> | null | undefined;
    const id = message.channelId;
    if (!id || this.knownChannels.has(id)) return;
    try {
      upsertChannel(this.db, {
        id,
        type: Number(channel?.type ?? 0),
        name: (channel && 'name' in channel && typeof channel.name === 'string' && channel.name) || `channel-${id.slice(-4)}`,
        parentId: (channel && 'parentId' in channel && (channel.parentId as string | null)) || null,
        position: (channel && 'rawPosition' in channel && typeof channel.rawPosition === 'number' && channel.rawPosition) || null,
      });
      this.knownChannels.add(id);
    } catch (err) {
      log.debug('ensure channel failed', { error: err });
    }
  }

  private ensureAuthorForMessage(message: Message): void {
    const author = message.author;
    if (!author || this.knownMembers.has(author.id)) return;
    try {
      const member = message.member;
      upsertMember(this.db, {
        id: author.id,
        username: author.username ?? null,
        globalName: author.globalName ?? null,
        displayName: member?.displayName ?? null,
        avatar: author.avatar ?? null,
        isBot: Boolean(author.bot),
        joinedAt: member?.joinedTimestamp ?? null,
        isCurrent: true,
      });
      this.knownMembers.add(author.id);
      if (author.bot) this.botIds.add(author.id);
    } catch (err) {
      log.debug('ensure author failed', { error: err });
    }
  }

  /** Insert or refresh message metadata (counts/flags only, never content). */
  private upsertMessage(
    meta: MessageMeta,
    source: 'gateway' | 'backfill' | 'catchup',
    now: number,
  ): { inserted: boolean; updated: boolean; day: string } {
    const day = this.time.localDay(meta.createdTimestamp);
    const hour = this.time.localHour(meta.createdTimestamp);
    const dow = this.time.localDow(meta.createdTimestamp);
    const existing = get<ExistingMessageMeta>(
      this.db,
      `SELECT type, bucket, has_reply, reply_to_id, has_attachment, has_embed, has_link,
              attachment_count, image_count, video_count, gif_count, audio_count, file_count,
              sticker_count, embed_count, link_count
       FROM messages WHERE id = ?`,
      meta.id,
    );

    // Without the Message Content intent Discord sends empty content/attachments/embeds.
    // Keep already-stored media metadata instead of overwriting it with zeros.
    const keepExistingMedia = Boolean(existing) && !meta.mediaAvailable;
    const attachmentCount = keepExistingMedia ? Number(existing!.attachment_count) : meta.attachmentCount;
    const imageCount = keepExistingMedia ? Number(existing!.image_count) : meta.imageCount;
    const videoCount = keepExistingMedia ? Number(existing!.video_count) : meta.videoCount;
    const gifCount = keepExistingMedia ? Number(existing!.gif_count) : meta.gifCount;
    const audioCount = keepExistingMedia ? Number(existing!.audio_count) : meta.audioCount;
    const fileCount = keepExistingMedia ? Number(existing!.file_count) : meta.fileCount;
    const stickerCount = keepExistingMedia ? Number(existing!.sticker_count) : meta.stickerCount;
    const embedCount = keepExistingMedia ? Number(existing!.embed_count) : meta.embedCount;
    const linkCount = keepExistingMedia ? Number(existing!.link_count) : meta.linkCount;
    const hasAttachment = attachmentCount > 0 || (keepExistingMedia && Number(existing!.has_attachment) === 1);
    const hasEmbed = embedCount > 0 || (keepExistingMedia && Number(existing!.has_embed) === 1);
    const hasLink = linkCount > 0 || (keepExistingMedia && Number(existing!.has_link) === 1);
    const bucket = messageBucket(meta.type, meta.hasReply, hasAttachment, hasEmbed, hasLink, stickerCount > 0);

    if (!existing) {
      run(
        this.db,
        `INSERT INTO messages
          (id, channel_id, author_id, author_is_bot, is_webhook, type, bucket, created_at, local_day, hour, dow,
           has_reply, reply_to_id, has_attachment, has_embed, has_link,
           attachment_count, image_count, video_count, gif_count, audio_count, file_count, sticker_count, embed_count, link_count, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        meta.id,
        meta.channelId ?? '',
        meta.authorId,
        meta.authorIsBot ? 1 : 0,
        meta.isWebhook ? 1 : 0,
        meta.type,
        bucket,
        meta.createdTimestamp,
        day,
        hour,
        dow,
        meta.hasReply ? 1 : 0,
        meta.replyToId,
        hasAttachment ? 1 : 0,
        hasEmbed ? 1 : 0,
        hasLink ? 1 : 0,
        attachmentCount,
        imageCount,
        videoCount,
        gifCount,
        audioCount,
        fileCount,
        stickerCount,
        embedCount,
        linkCount,
        source,
      );
      return { inserted: true, updated: false, day };
    }

    const mediaChanged =
      Number(existing.attachment_count) !== attachmentCount ||
      Number(existing.image_count) !== imageCount ||
      Number(existing.video_count) !== videoCount ||
      Number(existing.gif_count) !== gifCount ||
      Number(existing.audio_count) !== audioCount ||
      Number(existing.file_count) !== fileCount ||
      Number(existing.sticker_count) !== stickerCount ||
      Number(existing.embed_count) !== embedCount ||
      Number(existing.link_count) !== linkCount;
    const changed =
      mediaChanged ||
      Number(existing.type) !== meta.type ||
      existing.bucket !== bucket ||
      Number(existing.has_reply) !== (meta.hasReply ? 1 : 0) ||
      (existing.reply_to_id ?? null) !== (meta.replyToId ?? null) ||
      Number(existing.has_attachment) !== (hasAttachment ? 1 : 0) ||
      Number(existing.has_embed) !== (hasEmbed ? 1 : 0) ||
      Number(existing.has_link) !== (hasLink ? 1 : 0);
    if (!changed) return { inserted: false, updated: false, day };

    run(
      this.db,
      `UPDATE messages SET
         type = ?, bucket = ?, has_reply = ?, reply_to_id = ?, has_attachment = ?, has_embed = ?, has_link = ?,
         attachment_count = ?, image_count = ?, video_count = ?, gif_count = ?, audio_count = ?, file_count = ?,
         sticker_count = ?, embed_count = ?, link_count = ?
       WHERE id = ?`,
      meta.type,
      bucket,
      meta.hasReply ? 1 : 0,
      meta.replyToId,
      hasAttachment ? 1 : 0,
      hasEmbed ? 1 : 0,
      hasLink ? 1 : 0,
      attachmentCount,
      imageCount,
      videoCount,
      gifCount,
      audioCount,
      fileCount,
      stickerCount,
      embedCount,
      linkCount,
      meta.id,
    );
    return { inserted: false, updated: true, day };
  }

  private onMessageCreate(message: Message): void {
    if (message.guildId !== this.config.guildId) return;
    this.touch();
    if (!message.author?.bot && !message.webhookId) {
      if (message.content) void this.respondToTrigger(message);
      void this.respondToMention(message);
    }
    try {
      const meta = this.messageToMeta(message);
      if (!meta) return;
      const now = Date.now();
      let changed = false;
      tx(this.db, () => {
        this.ensureChannelForMessage(message);
        this.ensureAuthorForMessage(message);
        const res = this.upsertMessage(meta, 'gateway', now);
        if (res.inserted || res.updated) {
          markDirty(this.db, [res.day], now);
          changed = true;
        }
      });
      if (changed) this.changed();
    } catch (err) {
      log.warn('messageCreate failed', { error: err });
    }
  }

  /** Auto-reply when a message exactly matches a configured trigger phrase (case-insensitive). */
  private async respondToTrigger(message: Message): Promise<void> {
    try {
      const match = findTriggerMatch(this.db, message.content ?? '');
      if (!match) return;
      const channel = message.channel as
        | { send?: (options: { content: string; allowedMentions: { parse: never[] } }) => Promise<unknown> }
        | null
        | undefined;
      if (typeof channel?.send !== 'function') return;
      await channel.send({ content: match.response, allowedMentions: { parse: [] } });
    } catch (err) {
      log.warn('automatic trigger reply failed', { error: err });
    }
  }

  /**
   * Auto-reply to an @mention of this bot when the optional AI responder is enabled.
   * Message text, replied messages, links and image attachments leave the server only
   * for messages that pass the configured guardrails; nothing is persisted here.
   */
  private async respondToMention(message: Message): Promise<void> {
    try {
      const ai = this.config.ai;
      if (!ai?.enabled) return;
      if (!message || message.author?.bot || message.webhookId) return;
      if (message.guildId !== this.config.guildId) return;
      const content = typeof message.content === 'string' ? message.content : '';
      if (!content) return;
      const botId = this.client?.user?.id ?? (this.config.clientId || '');
      if (!botId || !isBotMentioned(message, content, botId)) return;
      const text = normalizeMentionText(content, botId);
      if (!text) return;

      const channel = message.channel as
        | { send?: (options: { content: string; allowedMentions: { parse: never[] } }) => Promise<unknown> }
        | null
        | undefined;
      if (!channel || typeof channel.send !== 'function') return;

      const userId = message.author?.id ?? '';
      const channelId =
        (typeof message.channelId === 'string' && message.channelId) ||
        (typeof (message.channel as unknown as { id?: unknown }).id === 'string'
          ? ((message.channel as unknown as { id: string }).id)
          : '');
      const parentChannelId = channelParentId(message.channel);
      if (!this.aiChannelAllowed(channelId, parentChannelId)) return;

      if (isForgetCommand(text)) {
        this.aiContext.clear(channelId, userId);
        await channel.send({ content: AI_CONTEXT_CLEARED_TEXT, allowedMentions: { parse: [] } });
        return;
      }

      let replied: Message | null = null;
      const cached = (message as unknown as { referencedMessage?: Message | null }).referencedMessage;
      if (cached) {
        replied = cached;
      } else if (message.reference?.messageId && typeof message.fetchReference === 'function') {
        try {
          replied = await message.fetchReference();
        } catch {
          replied = null;
        }
      }

      const images = collectImageAttachments(message);
      if (images.length === 0 && replied) images.push(...collectImageAttachments(replied));
      const repliedText = replied && typeof replied.content === 'string' ? replied.content : null;
      const repliedAuthorName = replied?.author?.username ?? null;
      const history = this.aiContext
        .get(channelId, userId, Date.now())
        .map((m) => ({ role: m.role, text: m.text }));

      const result = await this.ai.respond({
        messageId: message.id,
        userId,
        channelId,
        parentChannelId,
        text,
        images,
        repliedText,
        repliedAuthorName,
        history,
      });
      if (result.ok) {
        await channel.send({ content: result.text, allowedMentions: { parse: [] } });
        this.aiContext.appendExchange(channelId, userId, text, result.text, Date.now());
      } else if (result.notice) {
        await channel.send({ content: result.notice, allowedMentions: { parse: [] } });
      }
    } catch (err) {
      log.warn('AI mention reply failed', { error: err instanceof Error ? err.name : 'unknown' });
    }
  }

  private onMessageUpdate(newMessage: Message | { id: string; editedTimestamp?: number | null; partial?: boolean }): void {
    try {
      if (!newMessage || ('partial' in newMessage && newMessage.partial)) return;
      const full = newMessage as Message;
      if ('guildId' in full && full.guildId && full.guildId !== this.config.guildId) return;
      const now = Date.now();
      let metadataChanged = false;
      let day: string | null = null;
      const existing = get<{ local_day: string }>(this.db, 'SELECT local_day FROM messages WHERE id = ?', newMessage.id);
      if (existing && full.author && full.createdTimestamp) {
        const meta = this.messageToMeta(full);
        if (meta) {
          const res = this.upsertMessage(meta, 'gateway', now);
          if (res.updated) {
            metadataChanged = true;
            day = res.day;
          }
        }
      }
      const edited = newMessage.editedTimestamp;
      let editedChanged = false;
      if (edited) {
        const res = run(this.db, 'UPDATE messages SET edited_ts = ? WHERE id = ?', edited, newMessage.id);
        editedChanged = res.changes > 0;
      }
      if (metadataChanged && day) markDirty(this.db, [day], now);
      if (metadataChanged || editedChanged) this.changed();
    } catch (err) {
      log.debug('messageUpdate failed', { error: err });
    }
  }

  private onMessageDelete(messageId: string): void {
    try {
      const row = get<{ local_day: string }>(this.db, 'SELECT local_day FROM messages WHERE id = ?', messageId);
      if (!row) return;
      const res = run(this.db, 'UPDATE messages SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ?', Date.now(), messageId);
      if (res.changes > 0) markDirty(this.db, [row.local_day]);
    } catch (err) {
      log.debug('messageDelete failed', { error: err });
    }
  }

  private onBulkDelete(messages: ReadonlyMap<string, { id: string }>): void {
    try {
      const now = Date.now();
      const days = new Set<string>();
      tx(this.db, () => {
        for (const [, m] of messages) {
          const row = get<{ local_day: string }>(this.db, 'SELECT local_day FROM messages WHERE id = ?', m.id);
          if (!row) continue;
          const res = run(this.db, 'UPDATE messages SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ?', now, m.id);
          if (res.changes > 0) days.add(row.local_day);
        }
        if (days.size > 0) markDirty(this.db, days, now);
      });
    } catch (err) {
      log.debug('bulk delete failed', { error: err });
    }
  }

  // -------------------------------------------------------------------------
  // Reactions
  // -------------------------------------------------------------------------

  private async onReaction(reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser, delta: 1 | -1): Promise<void> {
    try {
      const guildId = reaction.message.guildId;
      if (guildId && guildId !== this.config.guildId) return;
      if (reaction.message.channel && 'guildId' in reaction.message.channel && reaction.message.channel.guildId !== this.config.guildId) return;
      this.touch();
      if ((user as User).bot === true || this.isBotUser(user.id)) return;

      const messageId = reaction.message.id;
      const em = emojiKey({ id: reaction.emoji?.id ?? null, name: reaction.emoji?.name ?? null });
      if (!em.key) return;

      let info = get<{ channel_id: string; author_id: string; author_is_bot: number }>(
        this.db,
        'SELECT channel_id, author_id, author_is_bot FROM messages WHERE id = ?',
        messageId,
      );

      if (!info) {
        // Older message not imported yet: fetch metadata (author/channel only) from Discord.
        try {
          const fetched = (reaction.message.partial ? await reaction.message.fetch() : reaction.message) as Message;
          const meta = this.messageToMeta(fetched);
          if (meta) {
            this.ensureChannelForMessage(fetched);
            this.ensureAuthorForMessage(fetched);
            info = { channel_id: meta.channelId ?? '', author_id: meta.authorId, author_is_bot: meta.authorIsBot ? 1 : 0 };
          }
        } catch {
          /* keep going with null author */
        }
      }

      const now = Date.now();
      const day = this.time.localDay(now);
      const channelId = info?.channel_id || reaction.message.channelId || null;
      run(
        this.db,
        `INSERT INTO reaction_events
          (message_id, channel_id, author_id, author_is_bot, reactor_id, reactor_is_bot, emoji_key, emoji_name, emoji_id, delta, occurred_at, local_day, source)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'gateway')`,
        messageId,
        channelId,
        info?.author_id ?? null,
        info?.author_is_bot ?? 0,
        user.id,
        em.key,
        em.name,
        em.id,
        delta,
        now,
        day,
      );
      markDirty(this.db, [day], now);
    } catch (err) {
      log.warn('reaction handler failed', { error: err });
    }
  }

  /** Snapshot reactions on a newly backfilled message (attributed to the message's day; reactor unknown). */
  private insertBackfillReactions(message: Message, meta: MessageMeta): number {
    run(this.db, "DELETE FROM reaction_events WHERE message_id = ? AND source = 'backfill'", message.id);
    const cache = message.reactions?.cache;
    if (!cache || cache.size === 0) return 0;
    const day = this.time.localDay(meta.createdTimestamp);
    let inserted = 0;
    for (const r of cache.values()) {
      const em = emojiKey({ id: r.emoji?.id ?? null, name: r.emoji?.name ?? null });
      const count = Math.max(0, Number(r.count ?? 0));
      if (!em.key || count <= 0) continue;
      run(
        this.db,
        `INSERT INTO reaction_events
          (message_id, channel_id, author_id, author_is_bot, reactor_id, reactor_is_bot, emoji_key, emoji_name, emoji_id, delta, occurred_at, local_day, source)
         VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, 'backfill')`,
        message.id,
        meta.channelId ?? '',
        meta.authorId,
        meta.authorIsBot ? 1 : 0,
        em.key,
        em.name,
        em.id,
        count,
        meta.createdTimestamp,
        day,
      );
      inserted++;
    }
    return inserted;
  }

  // -------------------------------------------------------------------------
  // Members
  // -------------------------------------------------------------------------

  private onMemberAdd(member: GuildMember): void {
    if (member.guild?.id !== this.config.guildId) return;
    this.touch();
    try {
      const now = Date.now();
      const day = this.time.localDay(now);
      tx(this.db, () => {
        upsertMember(
          this.db,
          {
            id: member.id,
            username: member.user?.username ?? null,
            globalName: member.user?.globalName ?? null,
            displayName: member.displayName ?? null,
            avatar: member.user?.avatar ?? null,
            isBot: Boolean(member.user?.bot),
            joinedAt: member.joinedTimestamp ?? now,
            isCurrent: true,
          },
          now,
        );
        run(
          this.db,
          "INSERT OR IGNORE INTO member_events (user_id, kind, occurred_at, local_day, source) VALUES (?, 'join', ?, ?, 'gateway')",
          member.id,
          member.joinedTimestamp ?? now,
          this.time.localDay(member.joinedTimestamp ?? now),
        );
        markDirty(this.db, [day, this.time.localDay(member.joinedTimestamp ?? now)], now);
      });
      this.knownMembers.add(member.id);
      if (member.user?.bot) this.botIds.add(member.id);
    } catch (err) {
      log.warn('memberAdd failed', { error: err });
    }
  }

  private onMemberRemove(member: { id: string; guild?: { id: string } | null; user?: { bot?: boolean } | null }): void {
    if (member.guild && member.guild.id !== this.config.guildId) return;
    this.touch();
    try {
      const now = Date.now();
      const day = this.time.localDay(now);
      if (member.user?.bot) {
        // Bots leaving do not affect human membership stats.
        run(this.db, 'UPDATE members SET is_current = 0, left_at = ?, updated_at = ? WHERE id = ?', now, now, member.id);
        return;
      }
      tx(this.db, () => {
        run(
          this.db,
          'UPDATE members SET is_current = 0, left_at = ?, updated_at = ? WHERE id = ?',
          now,
          now,
          member.id,
        );
        run(
          this.db,
          "INSERT OR IGNORE INTO member_events (user_id, kind, occurred_at, local_day, source) VALUES (?, 'leave', ?, ?, 'gateway')",
          member.id,
          now,
          day,
        );
        markDirty(this.db, [day], now);
      });
    } catch (err) {
      log.warn('memberRemove failed', { error: err });
    }
  }

  private onMemberUpdate(member: GuildMember): void {
    if (member.guild?.id !== this.config.guildId) return;
    try {
      upsertMember(this.db, {
        id: member.id,
        username: member.user?.username ?? null,
        globalName: member.user?.globalName ?? null,
        displayName: member.displayName ?? null,
        avatar: member.user?.avatar ?? null,
        isBot: Boolean(member.user?.bot),
        joinedAt: member.joinedTimestamp ?? null,
        isCurrent: true,
      });
    } catch (err) {
      log.debug('memberUpdate failed', { error: err });
    }
  }

  // -------------------------------------------------------------------------
  // Voice
  // -------------------------------------------------------------------------

  private onVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): void {
    if (newState.guild?.id !== this.config.guildId) return;
    this.touch();
    const oldChannelId = oldState.channelId ?? null;
    const newChannelId = newState.channelId ?? null;
    if (oldChannelId === newChannelId) return;
    const userId = newState.id;
    const member = newState.member ?? oldState.member;
    if (this.isBotUser(userId, newState.guild ?? undefined) || member?.user?.bot) return;
    try {
      const now = Date.now();
      tx(this.db, () => {
        if (oldChannelId) this.closeOpenVoice(userId, now, newChannelId ? 'move' : 'leave');
        if (newChannelId) {
          if (member) {
            upsertMember(this.db, {
              id: member.id,
              username: member.user?.username ?? null,
              globalName: member.user?.globalName ?? null,
              displayName: member.displayName ?? null,
              avatar: member.user?.avatar ?? null,
              isBot: Boolean(member.user?.bot),
              joinedAt: member.joinedTimestamp ?? null,
              isCurrent: true,
            });
            this.knownMembers.add(member.id);
          }
          const ch = newState.channel ?? newState.guild?.channels.cache.get(newChannelId);
          if (ch && !this.knownChannels.has(newChannelId)) {
            upsertChannel(this.db, {
              id: ch.id,
              type: Number(ch.type),
              name: ch.name ?? `channel-${ch.id.slice(-4)}`,
              parentId: 'parentId' in ch ? (ch.parentId ?? null) : null,
              position: 'rawPosition' in ch ? (ch.rawPosition ?? null) : null,
            });
            this.knownChannels.add(ch.id);
          }
          this.openVoice(userId, newChannelId, now, newState.streaming ? 1 : 0, newState.selfVideo ? 1 : 0);
        }
      });
    } catch (err) {
      log.warn('voiceStateUpdate failed', { error: err });
    }
  }

  private closeOpenVoice(userId: string, now: number, reason: string): void {
    const open = all<{ id: number; started_at: number }>(
      this.db,
      'SELECT id, started_at FROM voice_sessions WHERE user_id = ? AND ended_at IS NULL',
      userId,
    );
    const days = new Set<string>();
    for (const s of open) {
      const endedAt = Math.max(s.started_at, now);
      run(
        this.db,
        'UPDATE voice_sessions SET ended_at = ?, duration_ms = ?, end_reason = ? WHERE id = ?',
        endedAt,
        endedAt - s.started_at,
        reason,
        s.id,
      );
      days.add(this.time.localDay(s.started_at));
      days.add(this.time.localDay(endedAt));
    }
    if (days.size > 0) markDirty(this.db, days, now);
  }

  private openVoice(userId: string, channelId: string, now: number, selfStream = 0, selfVideo = 0): void {
    const open = get<{ id: number }>(this.db, 'SELECT id FROM voice_sessions WHERE user_id = ? AND ended_at IS NULL', userId);
    if (open) return;
    run(
      this.db,
      'INSERT INTO voice_sessions (user_id, channel_id, started_at, self_stream, self_video) VALUES (?, ?, ?, ?, ?)',
      userId,
      channelId,
      now,
      selfStream,
      selfVideo,
    );
    markDirty(this.db, [this.time.localDay(now)], now);
  }

  // -------------------------------------------------------------------------
  // Backfill (messages + reaction snapshots, metadata only)
  // -------------------------------------------------------------------------

  private countBackfillTotals(channels: FetchableTextChannel[]): void {
    if (channels.length === 0) {
      this.bf = { ...this.bf, channelsTotal: 0, channelsDone: 0, blocked: 0 };
      return;
    }
    const placeholders = channels.map(() => '?').join(',');
    const ids = channels.map((c) => c.id);
    const row = get<{ done: number; blocked: number; pages: number; messages: number }>(
      this.db,
      `SELECT COALESCE(SUM(done), 0) AS done, COALESCE(SUM(blocked), 0) AS blocked,
              COALESCE(SUM(pages), 0) AS pages, COALESCE(SUM(messages), 0) AS messages
       FROM backfill_progress WHERE channel_id IN (${placeholders})`,
      ...ids,
    );
    this.bf = {
      ...this.bf,
      channelsTotal: channels.length,
      channelsDone: Number(row?.done ?? 0),
      blocked: Number(row?.blocked ?? 0),
      pages: Number(row?.pages ?? 0),
      messages: Number(row?.messages ?? 0),
    };
  }

  private getProgress(channelId: string): ProgressRow | undefined {
    return get<ProgressRow>(
      this.db,
      'SELECT channel_id, before_id, pages, done, blocked, messages, updated_at FROM backfill_progress WHERE channel_id = ?',
      channelId,
    );
  }

  private ensureProgress(channelId: string): void {
    run(
      this.db,
      'INSERT OR IGNORE INTO backfill_progress (channel_id, before_id, pages, done, blocked, messages, updated_at) VALUES (?, NULL, 0, 0, 0, 0, ?)',
      channelId,
      Date.now(),
    );
  }

  private async runBackfill(guild: Guild): Promise<void> {
    if (this.backfillRunning || this.stopping) return;
    this.backfillRunning = true;
    const startedAt = Date.now();
    try {
      const channels = [...guild.channels.cache.values()]
        .filter((c): c is FetchableTextChannel => FETCHABLE_TYPES.has(Number(c.type)) && 'messages' in c)
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0) || a.name.localeCompare(b.name));
      this.countBackfillTotals(channels);
      this.bf = {
        ...this.bf,
        running: true,
        done: false,
        startedAt,
        finishedAt: null,
        currentChannel: null,
      };
      log.info('Backfill started', { channels: channels.length });

      // 1) Catch up channels that were already completed in a previous run.
      for (const ch of channels) {
        if (this.stopping || this.fatal) break;
        const prog = this.getProgress(ch.id);
        if (!prog || prog.done !== 1) continue;
        await this.catchUpChannel(ch);
      }

      // 2) Backfill unfinished channels newest → oldest using a durable cursor.
      for (const ch of channels) {
        if (this.stopping || this.fatal) break;
        this.ensureProgress(ch.id);
        let prog = this.getProgress(ch.id)!;
        if (prog.done === 1 || prog.blocked === 1) continue;
        this.bf.currentChannel = ch.name;
        let pagesThisChannel = 0;
        while (!this.stopping && !this.fatal) {
          if (this.config.backfillMaxPages > 0 && pagesThisChannel >= this.config.backfillMaxPages) break;
          let fetched: Collection<Snowflake, Message>;
          try {
            fetched = await ch.messages.fetch({ limit: 100, ...(prog.before_id ? { before: prog.before_id } : {}) });
          } catch (err) {
            const status = this.httpStatus(err);
            if (status === 401) {
              await this.handleTokenFailure();
              break;
            }
            if (status === 403 || status === 404) {
              run(
                this.db,
                'UPDATE backfill_progress SET blocked = 1, updated_at = ? WHERE channel_id = ?',
                Date.now(),
                ch.id,
              );
              this.bf.blocked++;
              log.warn('Backfill blocked for channel (missing access)', { channel: ch.name, status });
              break;
            }
            log.warn('Backfill page failed; will resume later', { channel: ch.name, error: err });
            break;
          }
          if (fetched.size === 0) {
            run(this.db, 'UPDATE backfill_progress SET done = 1, updated_at = ? WHERE channel_id = ?', Date.now(), ch.id);
            if (this.bf.channelsDone < this.bf.channelsTotal) this.bf.channelsDone++;
            break;
          }

          const now = Date.now();
          let insertedMessages = 0;
          let updatedMessages = 0;
          let insertedReactions = 0;
          const days = new Set<string>();
          const list = [...fetched.values()];
          tx(this.db, () => {
            for (const message of list) {
              const meta = this.messageToMeta(message);
              if (!meta) continue;
              const res = this.upsertMessage(meta, 'backfill', now);
              if (!res.inserted && !res.updated) continue;
              if (res.inserted) {
                insertedMessages++;
                insertedReactions += this.insertBackfillReactions(message, meta);
              } else {
                updatedMessages++;
              }
              days.add(res.day);
            }
            if (days.size > 0) markDirty(this.db, days, now);
          });

          const processedMessages = insertedMessages + updatedMessages;
          const oldest = list[list.length - 1];
          prog = {
            ...prog,
            before_id: oldest ? oldest.id : prog.before_id,
            pages: prog.pages + 1,
            messages: prog.messages + processedMessages,
          };
          pagesThisChannel++;
          const isDone = fetched.size < 100;
          run(
            this.db,
            'UPDATE backfill_progress SET before_id = ?, pages = ?, done = ?, messages = ?, updated_at = ? WHERE channel_id = ?',
            prog.before_id,
            prog.pages,
            isDone ? 1 : 0,
            prog.messages,
            now,
            ch.id,
          );
          this.bf.pages++;
          this.bf.messages += processedMessages;
          if (processedMessages > 0 || insertedReactions > 0) this.changed();
          if (isDone) {
            if (this.bf.channelsDone < this.bf.channelsTotal) this.bf.channelsDone++;
            break;
          }
        }
      }

      // 3) Resolve public names/avatars for former members who authored messages.
      if (!this.stopping && !this.fatal) await this.resolveMissingAuthors();

      this.bf = {
        ...this.bf,
        running: false,
        done: !this.stopping && !this.fatal,
        currentChannel: null,
        finishedAt: this.stopping ? null : Date.now(),
      };
      if (!this.stopping && !this.fatal) {
        if (this.messageContentActive) {
          try {
            setMeta(this.db, MEDIA_RESCAN_META, '1');
          } catch {
            /* ignore */
          }
        } else {
          // The rescan ran without Message Content (intent fallback/disabled). Clear its
          // prepared marker so a later run with Message Content re-fetches history.
          this.clearMediaRescanPrepared();
        }
        log.info('Backfill finished', { pages: this.bf.pages, messages: this.bf.messages, channels: this.bf.channelsTotal });
      }
      this.changed();
    } catch (err) {
      log.error('Backfill crashed', { error: err });
      this.bf = { ...this.bf, running: false };
    } finally {
      this.backfillRunning = false;
    }
  }

  private async catchUpChannel(ch: FetchableTextChannel, maxPages = 10): Promise<void> {
    try {
      let before: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        if (this.stopping || this.fatal) return;
        const fetched = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        if (fetched.size === 0) return;
        const list = [...fetched.values()];
        const ids = list.map((m) => m.id);
        const placeholders = ids.map(() => '?').join(',');
        const known = new Set(all<{ id: string }>(this.db, `SELECT id FROM messages WHERE id IN (${placeholders})`, ...ids).map((r) => r.id));
        const now = Date.now();
        let inserted = 0;
        let updated = 0;
        let reactions = 0;
        const days = new Set<string>();
        tx(this.db, () => {
          for (const message of list) {
            const meta = this.messageToMeta(message);
            if (!meta) continue;
            const res = this.upsertMessage(meta, 'catchup', now);
            if (!res.inserted && !res.updated) continue;
            if (res.inserted) {
              inserted++;
              reactions += this.insertBackfillReactions(message, meta);
            } else {
              updated++;
            }
            days.add(res.day);
          }
          if (days.size > 0) markDirty(this.db, days, now);
        });
        const changedCount = inserted + updated;
        if (changedCount > 0) {
          run(
            this.db,
            'UPDATE backfill_progress SET messages = messages + ?, updated_at = ? WHERE channel_id = ?',
            changedCount,
            now,
            ch.id,
          );
          this.bf.messages += changedCount;
          log.info('Catch-up imported missed messages', { channel: ch.name, inserted, updated, reactions });
          this.changed();
        }
        // Stop once we reach a page containing known messages or a short page.
        if (known.size > 0 || fetched.size < 100) return;
        before = list[list.length - 1]?.id;
      }
    } catch (err) {
      const status = this.httpStatus(err);
      if (status === 401) await this.handleTokenFailure();
      else log.debug('catch-up failed', { channel: ch.name, error: err });
    }
  }

  private async runCatchUp(): Promise<void> {
    if (this.catchUpRunning || this.backfillRunning || this.stopping) return;
    this.catchUpRunning = true;
    try {
      const client = this.client;
      const guild = client?.isReady() ? client.guilds.cache.get(this.config.guildId) : undefined;
      if (!guild) return;
      const channels = [...guild.channels.cache.values()]
        .filter((c): c is FetchableTextChannel => FETCHABLE_TYPES.has(Number(c.type)) && 'messages' in c)
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
      for (const ch of channels) {
        if (this.stopping) break;
        const prog = this.getProgress(ch.id);
        if (prog?.done === 1) await this.catchUpChannel(ch);
      }
    } finally {
      this.catchUpRunning = false;
    }
  }

  private httpStatus(err: unknown): number | null {
    if (!err || typeof err !== 'object') return null;
    const e = err as { status?: number; httpStatus?: number; code?: number };
    return e.status ?? e.httpStatus ?? null;
  }

  private async handleTokenFailure(): Promise<void> {
    this.fatal = true;
    this.st.connected = false;
    this.st.ready = false;
    this.st.status = 'error';
    this.st.error = 'Discord rejected the bot token (401). Reset the token and update DISCORD_BOT_TOKEN.';
    log.error('Discord returned 401; stopping the bot client until the token is fixed');
    try {
      await this.client?.destroy();
    } catch {
      /* ignore */
    }
  }
}

export type { Presence };
