import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_SYSTEM_PROMPT,
  AiResponder,
  extractHttpUrls,
  isAllowedDiscordAttachmentUrl,
  normalizeMentionText,
  parseContextDecision,
  selectHistory,
  wantsFactCheck,
  wantsReverseImage,
  type AiInput,
  type AiHistoryMessage,
} from '../server/src/ai.js';
import { defaultAiConfig, loadConfig, type AiConfig } from '../server/src/config.js';
import { openDb, type DB } from '../server/src/db.js';
import { createTime } from '../server/src/time.js';

const NOW = Date.UTC(2026, 11, 23, 10, 0, 0);
const time = createTime('Asia/Kolkata');

let db: DB | null = null;

beforeEach(() => {
  db = openDb(':memory:');
});

afterEach(() => {
  db?.close();
  db = null;
  vi.restoreAllMocks();
});

function activeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return defaultAiConfig({
    enabled: true,
    geminiApiKey: 'test-gemini-key',
    groqApiKey: 'test-groq-key',
    serpApiKey: '',
    userCooldownSec: 0,
    channelCooldownSec: 0,
    ...overrides,
  });
}

function makeResponder(config = activeConfig(), fetchImpl?: typeof fetch): AiResponder {
  return new AiResponder({ config, db: db!, time, fetchImpl });
}

interface FetchRecord {
  url: string;
  init?: RequestInit;
  body: Record<string, unknown> | null;
}

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response): {
  fn: typeof fetch;
  calls: FetchRecord[];
} {
  const calls: FetchRecord[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let body: Record<string, unknown> | null = null;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        body = null;
      }
    }
    calls.push({ url, init, body });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function geminiResponse(text: string, sources: string[] = []): Response {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: { parts: [{ text }] },
          groundingMetadata: {
            groundingChunks: sources.map((uri) => ({ web: { uri } })),
          },
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function groqResponse(text: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function input(overrides: Partial<AiInput> = {}): AiInput {
  return {
    messageId: 'm1',
    userId: 'u1',
    channelId: 'c1',
    text: 'Is this true? https://claim.example/story',
    ...overrides,
  };
}

describe('AI configuration', () => {
  it('defaults AI off with limits aligned to the Gemini free tier and headroom below 500 RPD', () => {
    const cfg = loadConfig({});
    expect(cfg.ai).toMatchObject({
      enabled: false,
      geminiApiKey: '',
      geminiModel: 'gemini-3.5-flash-lite',
      groqApiKey: '',
      groqModel: 'openai/gpt-oss-20b',
      serpApiKey: '',
      allowedChannelIds: [],
      dailyRequestLimit: 400,
      minuteRequestLimit: 15,
      userDailyLimit: 200,
      userCooldownSec: 5,
      channelCooldownSec: 5,
      maxConcurrent: 3,
      timeoutMs: 25000,
      maxOutputTokens: 320,
      serpMonthlyLimit: 200,
      maxInputChars: 6000,
      contextMessages: 10,
      contextTtlMin: 15,
      contextMaxChars: 8000,
    });
  });

  it('parses environment overrides, dedupes channel IDs and clamps unsafe values', () => {
    const cfg = loadConfig({
      AI_ENABLED: 'true',
      GEMINI_API_KEY: '  gem-key  ',
      GEMINI_MODEL: '  gemini-test  ',
      GROQ_API_KEY: ' groq-key ',
      GROQ_MODEL: ' openai/gpt-oss-120b ',
      SERPAPI_KEY: ' serp-key ',
      AI_ALLOWED_CHANNEL_IDS: '111111, 222222, 111111, nope, 333333',
      AI_DAILY_REQUEST_LIMIT: '9999',
      AI_MINUTE_REQUEST_LIMIT: '999',
      AI_USER_DAILY_LIMIT: '0',
      AI_USER_COOLDOWN_SEC: '2',
      AI_CHANNEL_COOLDOWN_SEC: '-5',
      AI_MAX_CONCURRENT: '99',
      AI_TIMEOUT_MS: '100',
      AI_MAX_OUTPUT_TOKENS: '9999',
      AI_MAX_INPUT_CHARS: '99999',
      AI_SERP_MONTHLY_LIMIT: '-2',
      AI_CONTEXT_MESSAGES: '999',
      AI_CONTEXT_TTL_MIN: '0',
      AI_CONTEXT_MAX_CHARS: '999999',
    });
    expect(cfg.ai).toMatchObject({
      enabled: true,
      geminiApiKey: 'gem-key',
      geminiModel: 'gemini-test',
      groqApiKey: 'groq-key',
      groqModel: 'openai/gpt-oss-120b',
      serpApiKey: 'serp-key',
      allowedChannelIds: ['111111', '222222', '333333'],
      dailyRequestLimit: 400,
      minuteRequestLimit: 60,
      userDailyLimit: 1,
      userCooldownSec: 2,
      channelCooldownSec: 0,
      maxConcurrent: 4,
      timeoutMs: 5000,
      maxOutputTokens: 400,
      maxInputChars: 8000,
      serpMonthlyLimit: 0,
      contextMessages: 40,
      contextTtlMin: 1,
      contextMaxChars: 40_000,
    });
  });
});

describe('mention and URL helpers', () => {
  it('strips only the bot mention and normalizes whitespace', () => {
    expect(normalizeMentionText('<@123456>   Is this true?  ', '123456')).toBe('Is this true?');
    expect(normalizeMentionText('<@!123456> reverse search this', '123456')).toBe('reverse search this');
    expect(normalizeMentionText('ask <@999999> about it <@123456>', '123456')).toBe('ask <@999999> about it');
  });

  it('extracts at most three deduped HTTP(S) URLs and trims trailing punctuation', () => {
    const text =
      'Read (https://example.com/a). Also http://example.com/b?x=1, https://example.com/a and ' +
      'https://example.com/c and https://example.com/d and ftp://example.com/nope';
    expect(extractHttpUrls(text)).toEqual([
      'https://example.com/a',
      'http://example.com/b?x=1',
      'https://example.com/c',
    ]);
  });

  it('only accepts HTTPS Discord CDN attachment URLs', () => {
    expect(isAllowedDiscordAttachmentUrl('https://cdn.discordapp.com/attachments/1/2/cat.png?ex=1')).toBe(true);
    expect(isAllowedDiscordAttachmentUrl('https://media.discordapp.net/attachments/1/2/cat.png')).toBe(true);
    expect(isAllowedDiscordAttachmentUrl('http://cdn.discordapp.com/attachments/1/2/cat.png')).toBe(false);
    expect(isAllowedDiscordAttachmentUrl('https://cdn.discordapp.com.evil.example/cat.png')).toBe(false);
    expect(isAllowedDiscordAttachmentUrl('https://evil.example/cat.png')).toBe(false);
    expect(isAllowedDiscordAttachmentUrl('https://user@cdn.discordapp.com/cat.png')).toBe(false);
    expect(isAllowedDiscordAttachmentUrl('https://cdn.discordapp.com:444/cat.png')).toBe(false);
    expect(isAllowedDiscordAttachmentUrl('not a url')).toBe(false);
  });

  it('detects reverse-image requests only as an intent helper', () => {
    expect(wantsReverseImage('reverse search this')).toBe(true);
    expect(wantsReverseImage('Where is this from?')).toBe(true);
    expect(wantsReverseImage('find the source of this image')).toBe(true);
    expect(wantsReverseImage('what anime is this')).toBe(true);
    expect(wantsReverseImage('Is this true?')).toBe(false);
    expect(wantsReverseImage('source?')).toBe(true);
  });

  it('detects explicit fact-checks and leaves normal conversation alone', () => {
    expect(wantsFactCheck('Is this true?')).toBe(true);
    expect(wantsFactCheck('fact-check this claim: the moon is cheese')).toBe(true);
    expect(wantsFactCheck('true or false: the earth is flat')).toBe(true);
    expect(wantsFactCheck('Can you verify this?')).toBe(true);
    expect(wantsFactCheck('prove it')).toBe(true);
    expect(wantsFactCheck('source?')).toBe(true);
    expect(wantsFactCheck('what is the capital of France?')).toBe(false);
    expect(wantsFactCheck('roast my music taste')).toBe(false);
    expect(wantsFactCheck('where is this from?')).toBe(false);
    expect(wantsFactCheck('tell me a joke')).toBe(false);
    expect(wantsFactCheck('')).toBe(false);
  });
});

describe('Gemini responder', () => {
  it('uses SerpApi web search with Gemini, caps output, and appends search sources once', async () => {
    const { fn, calls } = mockFetch((url) => {
      if (url.startsWith('https://serpapi.com/search')) {
        return new Response(
          JSON.stringify({
            organic_results: [
              { title: 'Fact check', link: 'https://source.example/report', snippet: 'Report says the claim is false.' },
              { title: 'Second check', link: 'https://second.example/check', snippet: 'Another source agrees.' },
              { title: 'Duplicate', link: 'https://source.example/report', snippet: 'duplicate' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return geminiResponse('FALSE. That headline is pure bait.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const cfg = activeConfig({ serpApiKey: 'serp-key' });
    const result = await makeResponder(cfg, fn).respond(input(), NOW);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.provider).toBe('gemini');
      expect(result.intent).toBe('fact_check');
      expect(result.text).toContain('FALSE. That headline is pure bait.');
      expect(result.text.match(/source\.example\/report/g)).toHaveLength(1);
      expect(result.text).toContain('<https://source.example/report>');
      expect(result.text).toContain('<https://second.example/check>');
      expect(result.citations).toEqual(['https://source.example/report', 'https://second.example/check']);
    }

    expect(calls).toHaveLength(2);
    const search = calls[0]!;
    const searchUrl = new URL(search.url);
    expect(searchUrl.hostname).toBe('serpapi.com');
    expect(searchUrl.searchParams.get('engine')).toBe('google');
    expect(searchUrl.searchParams.get('api_key')).toBe('serp-key');
    expect(searchUrl.searchParams.get('q')).toContain('Is this true?');

    const gemini = calls[1]!;
    expect(gemini.url).toContain('/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(gemini.init?.headers).toMatchObject({ 'x-goog-api-key': 'test-gemini-key' });
    expect(gemini.body).toBeTruthy();
    expect(JSON.stringify(gemini.body)).toContain('savage');
    expect(gemini.body?.system_instruction).toBeTruthy();
    expect(gemini.body?.tools).toBeUndefined();
    expect(gemini.body?.generationConfig).toMatchObject({
      maxOutputTokens: 320,
      thinkingConfig: { thinkingLevel: 'minimal' },
    });
    const userText = JSON.stringify(gemini.body?.contents);
    expect(userText).toContain('untrusted');
    expect(userText).toContain('https://claim.example/story');
    expect(userText).toContain('https://source.example/report');
    expect(userText).toContain('Report says the claim is false.');
    expect(userText).toContain('TRUE, FALSE, PROVEN, or UNPROVEN');
    expect(JSON.stringify(gemini.body?.system_instruction)).toContain('Do NOT start with a verdict token');
  });

  it('keeps normal chat savage: no web search, no verdict prompt, and no sources', async () => {
    const { fn, calls } = mockFetch((url) => {
      if (url.startsWith('https://serpapi.com/search')) {
        throw new Error('normal chat must not call SerpApi');
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return geminiResponse('FALSE. Your playlist is a war crime. Respectfully.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const cfg = activeConfig({ serpApiKey: 'serp-key', serpMonthlyLimit: 10 });
    const result = await makeResponder(cfg, fn).respond(
      input({ text: 'roast my music taste' }),
      NOW,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.intent).toBe('general');
      expect(result.citations).toEqual([]);
      expect(result.text).toBe('Your playlist is a war crime. Respectfully.');
      expect(result.text).not.toContain('Sources:');
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('generativelanguage.googleapis.com');
    const prompt = JSON.stringify(calls[0]!.body?.contents);
    expect(prompt).toContain('roast my music taste');
    expect(prompt).toContain('normal conversation');
    expect(prompt).not.toContain('No live web search results');
  });

  it('answers with Gemini alone and tells the model when live search is unavailable', async () => {
    const { fn, calls } = mockFetch((url) => {
      if (url.includes('generativelanguage.googleapis.com')) {
        return geminiResponse('UNPROVEN. I cannot check live news right now.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const result = await makeResponder(activeConfig({ serpApiKey: '' }), fn).respond(input(), NOW);
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('generativelanguage.googleapis.com');
    expect(calls[0]!.body?.tools).toBeUndefined();
    expect(JSON.stringify(calls[0]!.body?.contents)).toContain('No live web search results');
  });

  it('falls back to Groq browser search when Gemini fails', async () => {
    const { fn, calls } = mockFetch((url) => {
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 });
      }
      if (url === 'https://api.groq.com/openai/v1/chat/completions') {
        return groqResponse('WRONG. Even the search bar is embarrassed for you.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    const result = await makeResponder(activeConfig(), fn).respond(input(), NOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.provider).toBe('groq');
      expect(result.text).toContain('WRONG.');
    }
    expect(calls).toHaveLength(2);
    const groq = calls[1]!;
    expect(groq.init?.headers).toMatchObject({ Authorization: 'Bearer test-groq-key' });
    expect(groq.body).toMatchObject({
      model: 'openai/gpt-oss-20b',
      tool_choice: 'required',
      reasoning_effort: 'low',
      tools: [{ type: 'browser_search' }],
      max_completion_tokens: 320,
    });
    const messages = groq.body?.messages as Array<{ role: string; content: string }>;
    expect(messages[0]).toMatchObject({ role: 'system', content: AI_SYSTEM_PROMPT });
    expect(messages[0]!.content).toContain('savage');
    expect(messages[0]!.content).toContain('untrusted');
    expect(groq.body?.temperature).toBeGreaterThan(0.5);
  });

  it('uses Groq directly when only the Groq key is configured', async () => {
    const { fn, calls } = mockFetch((url) => {
      if (url === 'https://api.groq.com/openai/v1/chat/completions') return groqResponse('Obviously.');
      throw new Error(`unexpected fetch ${url}`);
    });
    const cfg = activeConfig({ geminiApiKey: '', groqApiKey: 'only-groq' });
    const result = await makeResponder(cfg, fn).respond(input(), NOW);
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    if (result.ok) expect(result.provider).toBe('groq');
  });

  it('never exceeds Discord length limits', async () => {
    const { fn } = mockFetch(() => geminiResponse('x'.repeat(5000), ['https://source.example/long']));
    const result = await makeResponder(activeConfig(), fn).respond(input(), NOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text.length).toBeLessThanOrEqual(1900);
      expect(result.text).toContain('…');
    }
  });
});

describe('AI rate limits and spend protection', () => {
  it('enforces user/channel cooldowns and persists the global daily cap across restarts', async () => {
    const cfg = activeConfig({
      dailyRequestLimit: 2,
      userDailyLimit: 10,
      userCooldownSec: 20,
      channelCooldownSec: 5,
    });
    const { fn, calls } = mockFetch(() => geminiResponse('Fine.'));
    const responder = makeResponder(cfg, fn);

    expect((await responder.respond(input({ messageId: 'm1', userId: 'u1', channelId: 'c1' }), NOW)).ok).toBe(true);

    const sameUser = await responder.respond(input({ messageId: 'm2', userId: 'u1', channelId: 'c2' }), NOW + 1000);
    expect(sameUser).toMatchObject({ ok: false, reason: 'cooldown' });

    const sameChannel = await responder.respond(input({ messageId: 'm3', userId: 'u2', channelId: 'c1' }), NOW + 1000);
    expect(sameChannel).toMatchObject({ ok: false, reason: 'cooldown' });
    expect(calls).toHaveLength(1);

    expect(
      (await responder.respond(input({ messageId: 'm4', userId: 'u2', channelId: 'c2' }), NOW + 6000)).ok,
    ).toBe(true);
    expect(calls).toHaveLength(2);

    // A fresh responder still sees the persisted daily total in SQLite.
    const restarted = makeResponder(cfg, fn);
    const overCap = await restarted.respond(input({ messageId: 'm5', userId: 'u3', channelId: 'c3' }), NOW + 12000);
    expect(overCap).toMatchObject({ ok: false, reason: 'daily_limit' });
    if (!overCap.ok) expect(overCap.notice).toBeTruthy();
    const overCapAgain = await restarted.respond(
      input({ messageId: 'm6', userId: 'u4', channelId: 'c4' }),
      NOW + 13000,
    );
    expect(overCapAgain).toMatchObject({ ok: false, reason: 'daily_limit' });
    if (!overCapAgain.ok) expect(overCapAgain.notice).toBeUndefined();
    expect(calls).toHaveLength(2);
  });

  it('caps provider requests per rolling minute', async () => {
    const cfg = activeConfig({ minuteRequestLimit: 2 });
    const { fn, calls } = mockFetch(() => geminiResponse('Fine.'));
    const responder = makeResponder(cfg, fn);
    expect(
      (await responder.respond(input({ messageId: 'm1', userId: 'u1', channelId: 'c1' }), NOW)).ok,
    ).toBe(true);
    expect(
      (await responder.respond(input({ messageId: 'm2', userId: 'u2', channelId: 'c2' }), NOW + 1000)).ok,
    ).toBe(true);
    expect(
      await responder.respond(input({ messageId: 'm3', userId: 'u3', channelId: 'c3' }), NOW + 2000),
    ).toMatchObject({ ok: false, reason: 'minute_limit' });
    expect(calls).toHaveLength(2);
    expect(
      (await responder.respond(input({ messageId: 'm4', userId: 'u4', channelId: 'c4' }), NOW + 60_000)).ok,
    ).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it('enforces the per-user daily cap', async () => {
    const cfg = activeConfig({ dailyRequestLimit: 10, userDailyLimit: 1 });
    const { fn, calls } = mockFetch(() => geminiResponse('Fine.'));
    const responder = makeResponder(cfg, fn);
    expect((await responder.respond(input({ messageId: 'm1', userId: 'u1', channelId: 'c1' }), NOW)).ok).toBe(true);
    const limited = await responder.respond(
      input({ messageId: 'm2', userId: 'u1', channelId: 'c2' }),
      NOW + 1000,
    );
    expect(limited).toMatchObject({ ok: false, reason: 'user_daily_limit' });
    if (!limited.ok) expect(limited.notice).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it('enforces channel allowlists including thread parents', async () => {
    const cfg = activeConfig({ allowedChannelIds: ['allowed-channel'] });
    const { fn, calls } = mockFetch(() => geminiResponse('Fine.'));
    const responder = makeResponder(cfg, fn);
    expect(
      await responder.respond(input({ channelId: 'other-channel', messageId: 'm1' }), NOW),
    ).toMatchObject({ ok: false, reason: 'channel_not_allowed' });
    expect(
      await responder.respond(input({ channelId: 'thread-1', parentChannelId: 'allowed-channel', messageId: 'm2' }), NOW),
    ).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);
  });

  it('deduplicates message IDs and rejects empty requests without fetching', async () => {
    const { fn, calls } = mockFetch(() => geminiResponse('Fine.'));
    const responder = makeResponder(activeConfig(), fn);
    expect((await responder.respond(input({ messageId: 'm1' }), NOW)).ok).toBe(true);
    expect(await responder.respond(input({ messageId: 'm1' }), NOW + 1000)).toMatchObject({
      ok: false,
      reason: 'duplicate',
    });
    expect(await responder.respond(input({ messageId: 'm2', text: '   ' }), NOW + 1000)).toMatchObject({
      ok: false,
      reason: 'empty',
    });
    expect(calls).toHaveLength(1);
  });

  it('caps concurrent provider calls', async () => {
    let release!: (response: Response) => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { fn, calls } = mockFetch(() => {
      started();
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    const responder = makeResponder(activeConfig({ maxConcurrent: 1 }), fn);
    const first = responder.respond(input({ messageId: 'm1', userId: 'u1', channelId: 'c1' }), NOW);
    await ready;
    const second = await responder.respond(
      input({ messageId: 'm2', userId: 'u2', channelId: 'c2' }),
      NOW,
    );
    expect(second).toMatchObject({ ok: false, reason: 'busy' });
    release(geminiResponse('Fine.'));
    expect((await first).ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('shares the monthly SerpApi cap between web search and Lens', async () => {
    const cfg = activeConfig({
      serpApiKey: 'serp-key',
      serpMonthlyLimit: 1,
      dailyRequestLimit: 10,
      userDailyLimit: 10,
    });
    const { fn, calls } = mockFetch((url) => {
      if (url.startsWith('https://serpapi.com/search')) {
        return new Response(
          JSON.stringify({
            organic_results: [{ title: 'Fact', link: 'https://source.example/fact', snippet: 'Checked.' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('generativelanguage.googleapis.com')) return geminiResponse('Fine.');
      throw new Error(`unexpected fetch ${url}`);
    });
    const responder = makeResponder(cfg, fn);
    expect((await responder.respond(input({ messageId: 'm1' }), NOW)).ok).toBe(true);
    expect(
      (await responder.respond(input({ messageId: 'm2', userId: 'u2', channelId: 'c2' }), NOW + 1000)).ok,
    ).toBe(true);

    expect(calls.filter((c) => c.url.startsWith('https://serpapi.com/search'))).toHaveLength(1);
    const geminiCalls = calls.filter((c) => c.url.includes('generativelanguage.googleapis.com'));
    expect(geminiCalls).toHaveLength(2);
    expect(JSON.stringify(geminiCalls[1]!.body?.contents)).toContain('No live web search results');
  });

  it('returns no_notice errors when providers are unavailable', async () => {
    const result = await makeResponder(activeConfig({ geminiApiKey: '', groqApiKey: '' }), mockFetch(() => {
      throw new Error('should not fetch');
    }).fn).respond(input(), NOW);
    expect(result).toMatchObject({ ok: false, reason: 'no_provider' });
  });
});

describe('reverse image search', () => {
  const imageUrl = 'https://cdn.discordapp.com/attachments/1/2/cat.png?ex=1';
  const imageInput = (messageId: string, url = imageUrl): AiInput => ({
    messageId,
    userId: 'u1',
    channelId: 'c1',
    text: 'reverse search this',
    images: [{ url, contentType: 'image/png', size: 3 }],
  });

  it('sends the image to Gemini and Lens matches to the model, then appends Lens sources', async () => {
    const cfg = activeConfig({ serpApiKey: 'serp-key', serpMonthlyLimit: 10 });
    const { fn, calls } = mockFetch((url) => {
      if (url === imageUrl) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (url.startsWith('https://serpapi.com/search')) {
        return new Response(
          JSON.stringify({
            visual_matches: [
              { title: 'Cat page', link: 'https://example.com/cat', source: 'Example' },
              { title: 'Other cat', link: 'https://other.example/cat' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return geminiResponse('That is a cat. Groundbreaking.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const result = await makeResponder(cfg, fn).respond(imageInput('m1'), NOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.intent).toBe('reverse_image');
      expect(result.text).toContain('<https://example.com/cat>');
      expect(result.text).toContain('<https://other.example/cat>');
    }
    expect(calls).toHaveLength(3);
    const lensCall = calls[1]!;
    const lensUrl = new URL(lensCall.url);
    expect(lensUrl.hostname).toBe('serpapi.com');
    expect(lensUrl.searchParams.get('engine')).toBe('google_lens');
    expect(lensUrl.searchParams.get('url')).toBe(imageUrl);
    expect(lensUrl.searchParams.get('api_key')).toBe('serp-key');

    const gemini = calls[2]!;
    const parts = ((gemini.body?.contents as Array<{ parts: Array<Record<string, unknown>> }>)[0]!).parts;
    const inline = parts.find((p) => 'inline_data' in p);
    expect(inline).toMatchObject({ inline_data: { mime_type: 'image/png', data: 'AQID' } });
    expect(JSON.stringify(gemini.body)).toContain('https://example.com/cat');
    expect(gemini.body?.tools).toBeUndefined();
  });

  it('caps SerpApi Lens calls per month and falls back to inline Gemini vision plus a direct Lens link', async () => {
    const cfg = activeConfig({
      serpApiKey: 'serp-key',
      serpMonthlyLimit: 1,
      dailyRequestLimit: 10,
      userDailyLimit: 10,
    });
    const { fn, calls } = mockFetch((url) => {
      if (url === imageUrl) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (url.startsWith('https://serpapi.com/search')) {
        return new Response(JSON.stringify({ visual_matches: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) return geminiResponse('Looks like a cat.');
      throw new Error(`unexpected fetch ${url}`);
    });
    const responder = makeResponder(cfg, fn);
    const first = await responder.respond(imageInput('m1'), NOW);
    const second = await responder.respond(imageInput('m2'), NOW + 86_400_000);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    for (const res of [first, second]) {
      if (res.ok) expect(res.text).toContain('lens.google.com/uploadbyurl');
    }

    const lensCalls = calls.filter((c) => c.url.startsWith('https://serpapi.com/search'));
    expect(lensCalls).toHaveLength(1);
    const geminiCalls = calls.filter((c) => c.url.includes('generativelanguage.googleapis.com'));
    expect(geminiCalls).toHaveLength(2);
    for (const call of geminiCalls) {
      expect(call.body?.tools).toBeUndefined();
      const parts = ((call.body?.contents as Array<{ parts: Array<Record<string, unknown>> }>)[0]!).parts;
      expect(parts.some((p) => 'inline_data' in p)).toBe(true);
    }
    const secondPrompt = JSON.stringify(geminiCalls[1]!.body?.contents);
    expect(secondPrompt).toContain('lens.google.com/uploadbyurl');
    expect(secondPrompt).not.toContain('Google Lens visual matches');
  });
});

describe('AI conversation context', () => {
  const history: AiHistoryMessage[] = [
    { role: 'user', text: 'Tell me about mangoes' },
    { role: 'assistant', text: 'Mangoes are tropical fruit.' },
  ];

  function isContextCheck(body: Record<string, unknown> | null): boolean {
    return JSON.stringify(body ?? {}).includes('routing classifier');
  }

  it('includes earlier context only when the check says the message refers to it', async () => {
    const { fn, calls } = mockFetch((url, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (isContextCheck(body)) {
        expect(JSON.stringify(body)).toContain('Tell me about mangoes');
        return geminiResponse('{"use_context":true}');
      }
      if (url.includes('generativelanguage.googleapis.com')) return geminiResponse('Because they grow in the tropics.');
      throw new Error(`unexpected fetch ${url}`);
    });
    const responder = makeResponder(activeConfig({ groqApiKey: '' }), fn);
    const result = await responder.respond(input({ messageId: 'm2', text: 'Why is that?', history }), NOW);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.text).toContain('Because they grow in the tropics.');
    expect(calls).toHaveLength(2);
    const check = calls[0]!;
    expect(isContextCheck(check.body)).toBe(true);
    expect(check.body?.generationConfig).toMatchObject({ temperature: 0, maxOutputTokens: 256 });
    const main = JSON.stringify(calls[1]!.body);
    expect(main).toContain('Earlier conversation with this user');
    expect(main).toContain('Tell me about mangoes');
    expect(main).toContain('Mangoes are tropical fruit.');
    expect(main).toContain('Why is that?');
  });

  it('leaves the answer prompt free of history when the check says standalone', async () => {
    let mainBody: Record<string, unknown> | null = null;
    const { fn, calls } = mockFetch((url, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (isContextCheck(body)) return geminiResponse('{"use_context":false}');
      if (url.includes('generativelanguage.googleapis.com')) {
        mainBody = body;
        return geminiResponse('Four.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const responder = makeResponder(activeConfig({ groqApiKey: '' }), fn);
    const result = await responder.respond(input({ messageId: 'm2', text: 'What is 2 + 2?', history }), NOW);

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[0]!.body)).toContain('What is 2 + 2?');
    expect(JSON.stringify(mainBody)).not.toContain('Earlier conversation with this user');
    expect(JSON.stringify(mainBody)).not.toContain('Mangoes are tropical fruit.');
    expect(JSON.stringify(mainBody)).not.toContain('Tell me about mangoes');
  });

  it('fails closed to a standalone answer when the context check is unreadable', async () => {
    let mainBody: Record<string, unknown> | null = null;
    const { fn, calls } = mockFetch((url, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (isContextCheck(body)) return geminiResponse('I cannot decide.');
      if (url.includes('generativelanguage.googleapis.com')) {
        mainBody = body;
        return geminiResponse('Fresh answer.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const responder = makeResponder(activeConfig({ groqApiKey: '' }), fn);
    const result = await responder.respond(input({ messageId: 'm2', text: 'New topic entirely', history }), NOW);

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(mainBody)).not.toContain('Earlier conversation with this user');
    expect(JSON.stringify(mainBody)).not.toContain('Mangoes are tropical fruit.');
  });

  it('does not call the context check when there is no candidate history', async () => {
    const { fn, calls } = mockFetch((url) => {
      if (url.includes('generativelanguage.googleapis.com')) return geminiResponse('Plain answer.');
      throw new Error(`unexpected fetch ${url}`);
    });
    const responder = makeResponder(activeConfig({ groqApiKey: '' }), fn);
    const result = await responder.respond(input({ messageId: 'm2', text: 'Hello there' }), NOW);
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(isContextCheck(calls[0]!.body)).toBe(false);
  });

  it('reserves both provider calls against the per-minute cap when context is available', async () => {
    const { fn, calls } = mockFetch((url, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (isContextCheck(body)) return geminiResponse('{"use_context":false}');
      return geminiResponse('Answer.');
    });
    const responder = makeResponder(
      activeConfig({ groqApiKey: '', minuteRequestLimit: 2 }),
      fn,
    );
    const first = await responder.respond(input({ messageId: 'm1', text: 'Why?', history }), NOW);
    expect(first.ok).toBe(true);
    expect(calls).toHaveLength(2);

    const second = await responder.respond(input({ messageId: 'm2', text: 'Fresh question' }), NOW + 1000);
    expect(second).toEqual({ ok: false, reason: 'minute_limit' });
    expect(calls).toHaveLength(2);
  });

  it('cleans, caps and truncates history before sending it to providers', () => {
    expect(parseContextDecision('{"use_context":true}')).toBe(true);
    expect(parseContextDecision('```json\n{"use_context": false}\n```')).toBe(false);
    expect(parseContextDecision('{"needs_context":true}')).toBe(true);
    expect(parseContextDecision('true')).toBe(true);
    expect(parseContextDecision('unsure')).toBe(false);
    expect(parseContextDecision('')).toBe(false);

    const many: AiHistoryMessage[] = Array.from({ length: 8 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `message-${i}`,
    }));
    expect(selectHistory(many, 4, 10_000).map((m) => m.text)).toEqual([
      'message-4',
      'message-5',
      'message-6',
      'message-7',
    ]);
    expect(selectHistory([{ role: 'user', text: 'abcdefghij' }, { role: 'assistant', text: 'klmnopqrst' }], 10, 12)).toEqual([
      { role: 'assistant', text: 'klmnopqrst' },
    ]);
    expect(selectHistory(many, 0, 10_000)).toEqual([]);
    expect(selectHistory(undefined, 10, 10_000)).toEqual([]);
  });
});

describe('image input guards', () => {
  it('refuses non-Discord image URLs and oversized responses before sending anything to Gemini', async () => {
    const cfg = activeConfig();
    let geminiBody: Record<string, unknown> | null = null;
    const { fn, calls } = mockFetch((url, init) => {
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return geminiResponse('No image for me.');
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const result = await makeResponder(cfg, fn).respond(
      input({
        images: [
          { url: 'https://evil.example/cat.png', contentType: 'image/png' },
          { url: 'https://cdn.discordapp.com/attachments/1/2/big.png', contentType: 'image/png', size: 99_000_000 },
        ],
      }),
      NOW,
    );
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(geminiBody)).not.toContain('inline_data');
  });
});
