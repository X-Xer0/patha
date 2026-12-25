import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMANDS,
  activityEmbed,
  channelsEmbed,
  commandData,
  fmt,
  handleChatCommand,
  hm,
  liveEmbed,
  membersEmbed,
  membershipEmbed,
  messagesEmbed,
  overviewEmbed,
  pct,
  reactionsEmbed,
  statusEmbed,
  triggerListEmbed,
  voiceEmbed,
  type CommandContext,
} from '../server/src/commands.js';
import type { AppConfig } from '../server/src/config.js';
import { openDb, type DB } from '../server/src/db.js';
import { buildDashboard } from '../server/src/queries.js';
import { createTime } from '../server/src/time.js';
import { listTriggers } from '../server/src/triggers.js';
import type { BotInfo, LiveInfo } from '../server/src/types.js';

const time = createTime('Asia/Kolkata');

const botInfo: BotInfo = {
  configured: true,
  connected: true,
  ready: true,
  status: 'ready',
  tag: 'Patha#0001',
  pingMs: 42,
  lastEventAt: null,
  inGuild: true,
  error: null,
  messageContent: true,
  backfill: {
    running: false,
    done: true,
    channelsTotal: 3,
    channelsDone: 3,
    pages: 5,
    messages: 120,
    currentChannel: null,
    startedAt: null,
    finishedAt: null,
    blocked: 0,
  },
};

const live: LiveInfo = {
  ts: Date.UTC(2026, 11, 21, 10, 0, 0),
  bot: botInfo,
  online: { online: 2, idle: 1, dnd: 0, offline: 9, total: 12 },
  membersOnline: [{ id: '1', name: 'Alice', avatarUrl: null, status: 'online' }],
  voiceChannels: [{ id: 'v1', name: 'Voice', count: 1, members: [{ id: '1', name: 'Alice', avatarUrl: null }] }],
  inVoice: 1,
  messagesLast5m: 5,
  messagesPerMinute5: 1,
  messagesLastHour: 20,
  lastMessageAt: Date.UTC(2026, 11, 21, 9, 59, 0),
  hasLive: true,
};

const config = {
  guildId: '100000000000000001',
  tz: 'Asia/Kolkata',
  dashboardUrl: '',
  defaultTriggers: [],
  voiceAudioPath: 'assets/Standard_recording_1.mp3',
} as AppConfig;

let db: DB | null = null;

function setupCtx(): CommandContext {
  db = openDb(':memory:');
  return {
    db,
    time,
    config,
    getLiveInfo: () => live,
    getBotInfo: () => botInfo,
    playClip: async () => {},
    resetAiContext: async () => {},
  };
}

afterEach(() => {
  db?.close();
  db = null;
});

function dashboard(ctx: CommandContext) {
  const now = Date.UTC(2026, 11, 21, 10, 0, 0);
  return buildDashboard(ctx.db, time, '30d', live, now);
}

describe('slash command metadata', () => {
  it('exposes every dashboard section plus trigger, voice and help commands', () => {
    const names = commandData().map((c) => c.name);
    expect(names).toEqual([
      'overview',
      'live',
      'activity',
      'members',
      'channels',
      'voice',
      'messages',
      'reactions',
      'membership',
      'status',
      'trigger',
      'playclip',
      'reset',
      'help',
    ]);
    expect(COMMANDS).toHaveLength(14);
    const trigger = commandData().find((c) => c.name === 'trigger');
    expect(trigger?.options?.map((o) => o.name)).toEqual(['add', 'remove', 'list']);
  });
});

describe('slash command handlers', () => {
  it('routes /reset to the AI context reset handler', async () => {
    const ctx = setupCtx();
    let calls = 0;
    ctx.resetAiContext = async () => {
      calls++;
    };
    await handleChatCommand({ commandName: 'reset' } as never, ctx);
    expect(calls).toBe(1);
  });
});

describe('embed builders', () => {
  it('renders every dashboard section without exceeding Discord limits', () => {
    const ctx = setupCtx();
    const dash = dashboard(ctx);
    const embeds = [
      overviewEmbed(dash),
      overviewEmbed(dash, 'https://dashboard.example.com'),
      liveEmbed(dash),
      activityEmbed(dash),
      membersEmbed(dash),
      membersEmbed(dash, 'voice', 5),
      membersEmbed(dash, 'reactions', 5),
      membersEmbed(dash, 'active_days', 5),
      channelsEmbed(dash),
      channelsEmbed(dash, 'voice', 5),
      voiceEmbed(dash),
      messagesEmbed(dash),
      reactionsEmbed(dash),
      membershipEmbed(dash),
      statusEmbed(ctx),
      triggerListEmbed(listTriggers(ctx.db)),
    ];
    for (const embed of embeds) {
      const json = embed.toJSON();
      expect((json.title ?? '').length).toBeLessThanOrEqual(256);
      expect((json.description ?? '').length).toBeLessThanOrEqual(4096);
      expect((json.fields ?? []).length).toBeLessThanOrEqual(25);
      for (const field of json.fields ?? []) {
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.value.length).toBeLessThanOrEqual(1024);
      }
    }
  });

  it('formats helpers consistently', () => {
    expect(fmt(1234.4)).toBe('1,234');
    expect(hm(0)).toBe('0m');
    expect(hm(42 * 60)).toBe('42m');
    expect(hm(18 * 3600 + 30 * 60)).toBe('18h 30m');
    expect(pct(1, 4)).toBe('25%');
    expect(pct(0, 0)).toBe('0%');
  });
});
