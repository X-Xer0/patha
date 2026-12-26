<div align="center">

<img src="./web/public/favicon.svg" alt="Patha logo" height="64" />

# Patha

**A self-hosted, read-only activity dashboard and bot for a Discord community.**

Counts, not conversations — message, reaction, voice, presence and membership *metadata* only, in one Node process and one SQLite database.

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D%2022.5-3c873a?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow?style=flat-square)](./LICENSE)

[Features](#features) • [Privacy](#privacy-and-counting-rules) • [Quick start](#quick-start) • [Configuration](#configuration) • [Bot commands](#bot-commands) • [API](#api) • [Deployment](#deployment)

</div>

Patha records Discord activity metadata in the background and presents it as a public, read-only web dashboard. The same bot answers slash commands for every dashboard section, replies to configured chat triggers, can optionally answer `@mentions` with an AI responder (off by default), and can play a voice clip on demand.

## Features

Nine dashboard sections over rolling **7d / 30d / 90d / all** ranges (default 30 days), all bucketed in the configured reporting timezone (`REPORT_TZ`):

| Section | Shows |
| --- | --- |
| Overview | Headline totals, previous-period comparison, activity chart with peak marker, stat cards |
| Activity by hour | Weekday × hour heatmap, busiest day/hour, late-night share |
| Live now | Presence counts, who is online / in voice, recent message rate |
| Members | Most active members by messages, voice time, reactions received, or active days |
| Channels | Message and voice activity by text, voice, and other channels |
| Voice | Voice hours, peak concurrency, average session length, top members/channels |
| Message mix | Text, replies, attachments, stickers, embeds, links, commands, system messages; media and author-type breakdowns |
| Reactions | Most-used emoji, top givers and receivers |
| Membership | Member count, joins, leaves, net change, recent joins |

## Privacy and counting rules

> [!IMPORTANT]
> The dashboard is **public and read-only** — member display names and avatars are shown publicly, including former members who sent messages. Only deploy it for a community whose members have agreed to this.

- **Metadata only.** Patha never stores message text, URLs, attachments, embeds, stickers, or status strings. With the Message Content intent enabled, content is inspected transiently in memory to derive counts/flags and match chat triggers, then discarded.
- **No login, no cookies, no tracking, no writes.** Non-GET/HEAD API methods are rejected with `405`.
- **Presence** history is stored only as aggregate online/idle/DND/offline counts; per-member presence is shown live only, never stored.
- **Deleted messages** are soft-deleted and excluded from counts, except the "Deleted" note in Message mix.
- **Optional AI mentions are off by default.** When enabled, mention text, links and images are sent to external AI providers (see [AI mention responder](#ai-mention-responder-optional)). Enable it only if your community agrees to that processing.

Counting rules:

- Messages count human members only; bots/webhooks are excluded from counts and leaderboards (they appear in the author-type breakdown).
- Active member = sent a counted message or spent voice time in the period.
- Message buckets are mutually exclusive, in priority order: `command` → `reply` → `system` → `attachment` → `sticker` → `embed` → `link` → `text`. Media counts overlap (an image with a link counts as both).
- Reactions: live +1/−1 events; pre-bot history is backfilled as snapshots dated to the message and replaced on resync.
- Voice time is measured from voice-state sessions, clamped to day boundaries.
- Previous-period comparisons use the immediately preceding equal-length window; all-time starts at the first stored day.

## Architecture

```mermaid
flowchart LR
    D[Discord gateway + history] --> B[Patha bot]
    B --> DB[(SQLite — raw tables)]
    DB --> R[Idempotent rollups]
    R --> API[Fastify API + static frontend]
    B --> C[Slash commands / triggers / voice clip]
```

One Node process runs the bot, serves the API and the built frontend, and keeps everything in a single SQLite database (`patha.sqlite`, WAL mode).

- **Backend:** Node 24 (≥ 22.5), TypeScript, [discord.js](https://discord.js.org/) 14, [Fastify](https://fastify.dev/) 5, built-in `node:sqlite`.
- **Data model:** raw metadata tables (`messages`, `reaction_events`, `voice_sessions`, `presence_samples`, `member_events`, `members`, `channels`, `guild`) plus `daily_stats` / `hourly_stats` rollups recomputed from dirty-day markers.
- **Frontend:** React 19, Vite 8, hand-written CSS, custom SVG charts, self-hosted fonts. No analytics, third-party scripts, or CDNs at runtime.
- **Delivery:** one Docker image; a volume mounted at `/data` holds the database.

Deliberate choices: `node:sqlite` over `better-sqlite3` (no native build step), custom SVG charts over a chart library (small bundle, full design/accessibility control), and plain CSS over a framework (the visual system is small and fixed).

## Quick start

Requirements: Node **22.5+** (24 recommended) and npm. Voice playback also needs `ffmpeg` on `PATH`.

```bash
npm ci
cp .env.example .env   # optional locally — an empty bot token runs in degraded mode

npm run dev            # API/server in watch mode on :3000 (no bot token needed)
npm run dev:web        # Vite dev server in a second terminal (proxies /api to :3000)
```

Open the Vite URL to browse the dashboard. Useful commands:

```bash
npm test               # Vitest unit and API tests
npm run typecheck      # TypeScript checks (server + web)
npm run build          # Build dist/web and dist/server
npm start              # Production build on PORT (default 3000)
```

### Try it with demo data (no Discord server needed)

```bash
SEED_DIR=./data-seed npm run seed
DATA_DIR=./data-seed PORT=3000 npm start
```

> [!WARNING]
> The seed script **deletes and recreates** `patha.sqlite` inside `SEED_DIR`. Never point it at production data.

## Configuration

Copy `.env.example` to `.env` (git-ignored). The server loads `.env` from the working directory or its parent without overriding variables already set; in production, set variables in your host's dashboard instead.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | _(empty)_ | Bot token. Empty = dashboard without live tracking. |
| `DISCORD_GUILD_ID` | _(empty)_ | Server (guild) to track. Required for the bot. |
| `DISCORD_CLIENT_ID` | _(empty)_ | Application ID (informational). |
| `REPORT_TZ` | `Asia/Kolkata` | IANA timezone for all day/hour buckets. Set before first run. |
| `DATA_DIR` | `./data` | Directory for the SQLite database. |
| `DATABASE_PATH` | `$DATA_DIR/patha.sqlite` | Explicit database file path. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | HTTP listen address. |
| `NODE_ENV` | `development` | `production` enables HSTS and proxy trust by default. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |
| `BACKFILL_ENABLED` | `true` | Backfill readable channel history on first connect. |
| `BACKFILL_MAX_PAGES` | `0` | Per-channel page cap; `0` = full history. |
| `ENABLE_MEMBERS` / `ENABLE_PRESENCE` | `true` | Server Members / Presence intents. |
| `ENABLE_MESSAGE_CONTENT` | `true` | Message Content intent (media metadata, chat triggers). Requires the Developer Portal toggle. |
| `PRESENCE_SAMPLE_SEC` | `300` | Aggregate presence sampling interval. |
| `HEARTBEAT_SEC` | `15` | Bot heartbeat interval. |
| `VOICE_AUDIO_PATH` | `./assets/Standard_recording_1.mp3` | Audio played by `/playclip`. |
| `DASHBOARD_URL` | _(empty)_ | Public dashboard URL shown in bot embeds. |
| `DEFAULT_TRIGGERS_JSON` | _(empty)_ | Chat triggers seeded once per database. |

<details>
<summary>AI responder variables (all optional, off by default)</summary>

| Variable | Default | Purpose |
| --- | --- | --- |
| `AI_ENABLED` | `false` | Enable the `@mention` AI responder. Also needs a provider key. |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Google Gemini (primary provider, vision). |
| `GROQ_API_KEY` / `GROQ_MODEL` | `openai/gpt-oss-20b` | Optional Groq fallback for explicit fact-checks. |
| `SERPAPI_KEY` | _(empty)_ | Google web search + Google Lens reverse-image lookups. |
| `AI_ALLOWED_CHANNEL_IDS` | _(empty)_ | Channel allowlist; empty = all (threads inherit parent). |
| `AI_DAILY_REQUEST_LIMIT` | `400` | Global requests per local day (persisted). |
| `AI_MINUTE_REQUEST_LIMIT` | `15` | Provider calls per rolling minute (in-memory). |
| `AI_USER_DAILY_LIMIT` | `200` | Per-user requests per local day (persisted). |
| `AI_USER_COOLDOWN_SEC` / `AI_CHANNEL_COOLDOWN_SEC` | `5` | Cooldowns between accepted requests. |
| `AI_MAX_CONCURRENT` | `3` | Maximum in-flight provider calls. |
| `AI_TIMEOUT_MS` | `25000` | Per-request provider/image timeout. |
| `AI_MAX_OUTPUT_TOKENS` | `320` | Reply token cap (Discord output capped at 1,900 chars). |
| `AI_SERP_MONTHLY_LIMIT` | `200` | Shared monthly SerpApi cap; `0` disables SerpApi. |
| `AI_MAX_INPUT_CHARS` | `6000` | Request text sent to providers. |
| `AI_MAX_IMAGE_BYTES` | `8000000` | Max bytes per Discord image download. |
| `AI_CONTEXT_MESSAGES` | `10` | In-memory context messages per user + channel; `0` disables. |
| `AI_CONTEXT_TTL_MIN` | `15` | Minutes remembered context stays usable. |
| `AI_CONTEXT_MAX_CHARS` | `8000` | Character budget for remembered context. |

</details>

## Bot commands

Slash commands are registered automatically for `DISCORD_GUILD_ID` on startup and mirror the dashboard. Range commands accept `range: 7d | 30d | 90d | all` (default `30d`).

| Command | Description |
| --- | --- |
| `/overview [range]` | Headline totals, previous-period comparisons, peak day, averages |
| `/live` | Online/idle/DND counts, online members, voice channels, recent message rate |
| `/activity [range]` | Busiest weekday/hour, late-night share, top slots |
| `/members [range] [sort] [limit]` | Leaderboard by messages, voice time, reactions, or active days |
| `/channels [range] [sort] [limit]` | Channel activity by messages or voice time |
| `/voice [range]` | Voice totals, sessions, peak concurrency, top members/channels |
| `/messages [range]` | Message mix: types, media, author types, flags |
| `/reactions [range]` | Top emojis, top givers and receivers |
| `/membership [range]` | Member count, joins, leaves, net change, recent joins |
| `/status` | Bot connection, Message Content mode, backfill progress, stored counts |
| `/trigger add\|remove\|list` | Manage automatic chat triggers (add/remove need **Manage Server**) |
| `/playclip` | Play the configured clip in the caller's voice channel |
| `/help` | List all commands |

### Automatic chat triggers

When a human member sends a configured phrase, the bot replies in the same channel. Matching is whole-message, case-insensitive, whitespace-collapsed, with an optional trailing `?`. Manage them in Discord with `/trigger add <trigger> <response>`, `/trigger remove`, `/trigger list`. Triggers live in the `triggers` table; preseed defaults on a fresh deployment with `DEFAULT_TRIGGERS_JSON` (inserted once, so deleted triggers don't return). Trigger replies require the Message Content intent.

### AI mention responder (optional)

Off by default. When enabled (`AI_ENABLED=true` plus `GEMINI_API_KEY` or `GROQ_API_KEY`), mentioning the bot gets a short reply:

- **Normal chat** — casual messages and images get a direct answer, with no forced format and no web search.
- **Explicit fact-checks** (“is this true?”, “prove it”, …) — open with `TRUE`/`FALSE` or `PROVEN`/`UNPROVEN`, followed by sources from SerpApi Google search (Gemini answers with `UNPROVEN` when search is unavailable). Groq `browser_search` is an optional fallback for these only.
- **Context** — replied-to messages, links (up to 3) and images are passed as context. A short-lived in-memory buffer (10 messages / 15 min per user + channel, never written to SQLite) lets follow-ups refer to earlier exchanges; `@bot forget` / `/reset` clears it.
- **Reverse image search** — “where is this from?” uses Gemini vision plus SerpApi Google Lens when available, otherwise a direct Lens fallback link.
- **Safety & cost** — only direct mentions by humans are considered; per-user/channel cooldowns, per-minute and daily caps (persisted), a shared monthly SerpApi cap, concurrency limits, timeouts and output caps bound abuse and spend. Message/web/image content is treated as untrusted.

> [!WARNING]
> Check current provider limits, tiers and data policies before enabling — free tiers may use submitted content to improve their products, and app caps are a safety net, not a billing guarantee. Set spend limits in the provider dashboards too.

### Voice clip command

`/playclip` joins the caller's voice channel, plays `VOICE_AUDIO_PATH`, and leaves when finished (starting it again stops the previous clip). The bot needs **Connect** and **Speak** in the channel; Docker bundles `ffmpeg`, local runs need it on `PATH`.

## Discord bot setup

- Create an application and bot in the [Discord Developer Portal](https://discord.com/developers/applications).
- Enable the privileged intents **Server Members**, **Presence**, and **Message Content** (or disable them via the `ENABLE_*` variables). Message Content is required for attachment/embed/link/sticker metadata and chat triggers; after enabling it, the first backfill re-scans history once so older messages get media counts.
- Permissions: **View Channels**, **Read Message History**, **Send Messages**, **Connect**, **Speak** (Administrator not required). Invite with both `bot` and `applications.commands` scopes.
- Channels the bot cannot view are reported as blocked in the backfill status.

## API

All endpoints are read-only (`GET`/`HEAD`); responses send `Cache-Control: no-store`, errors use `{ "error": { "code", "message" } }`.

| Endpoint | Description |
| --- | --- |
| `GET /api/dashboard?range=7d\|30d\|90d\|all` | Complete dashboard payload. Defaults to `30d`; invalid values return `400`. |
| `GET /api/live` | Live presence, voice state and recent message rate (polled every 20s). |
| `GET /api/health` | `200` / `503` database + bot/backfill status, for health checks. |

Security: strict CSP and security headers, HSTS in production, an in-memory per-IP rate limit on `/api/*`, and a 16 kB body limit. Hashed assets are served immutable; client routes fall back to the SPA shell.

## Deployment

### Railway (free tier, no card)

1. Create a Railway project from this repository — the root contains `Dockerfile` / `railway.toml`, and Railway builds the Docker image.
2. Add a **Volume** mounted at `/data`.
3. Set variables: `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, `DISCORD_CLIENT_ID`, `REPORT_TZ`, `DATA_DIR=/data`, `NODE_ENV=production`, plus optional `DASHBOARD_URL` / `DEFAULT_TRIGGERS_JSON`.
4. Deploy, generate a public domain under **Settings → Networking**, then check `/api/health`: `bot.ready` should become `true` and backfill should advance.

> [!NOTE]
> Run **one replica only** — the rate limiter and bot connection are single-instance. Free-plan resources (0.5 GB RAM / 1 vCPU / 0.5 GB volume) are sufficient; the Discord gateway WebSocket helps keep the service from idling.

### Self-hosting with Docker

```bash
docker build -t patha .
docker run -d --name patha \
  -p 3000:3000 \
  -v patha-data:/data \
  --env-file .env \
  patha
```

## Project structure

```
server/src/        API, bot, slash commands, triggers, voice clip, queries, rollups, migrations, time helpers
web/src/           React dashboard (components, sections, charts, styles)
web/public/        Favicon and static assets
assets/            Bundled audio clip for /playclip
scripts/seed.ts    Deterministic demo data generator
tests/             Vitest unit and API tests
Dockerfile         Multi-stage production image
railway.toml       Railway build/deploy settings
.env.example       Configuration template
```
