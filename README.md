# Patha Zone — Activity Dashboard

A free, public, read-only statistics dashboard for the private Discord server **Patha Zone**.
A small bot named **Patha** records message, reaction, voice, presence and membership metadata, and a single self-hosted web app presents it as a dashboard.

Live dashboard: **https://patha-production.up.railway.app**

## What the dashboard shows

The dashboard covers nine sections, with rolling **7, 30, 90 day** and **all-time** ranges (default 30 days). All day and hour buckets use **IST (Asia/Kolkata)**.

1. **Overview** — headline totals, previous-period comparison, activity chart with a peak marker, four stat cards, and an optional data table.
2. **Activity by hour** — Monday-first weekday × hour heatmap with busiest day/hour and late-night share.
3. **Live now** — presence counts, who is online, who is in voice, and recent message rate (only when the bot is connected).
4. **Members** — most active members by messages, voice time, reactions received, or active days.
5. **Channels** — message and voice activity by text, voice, and other channels.
6. **Voice** — hours in voice per day/week, peak concurrency, average session length, top members and channels.
7. **Message mix** — text, replies, attachments, stickers, embeds, links, commands and system messages; a media breakdown for images, videos, GIFs, audio, files, stickers, embeds and links; messages by author type (members, bots, webhooks).
8. **Reactions** — most-used emoji, top givers and receivers.
9. **Membership** — current member count, joins, leaves, net change, recent joins and server history.

## Privacy and data policy

- **Metadata only.** Patha never stores message text, URLs, attachments, embeds, stickers, or user status strings. With Discord's Message Content intent enabled it inspects `content`, attachments, embeds and stickers transiently in memory to derive counts and flags (attachment/embed/link presence and image/video/GIF/audio/file/sticker/embed/link counts), then discards them. Stored fields are Discord IDs, channel names, timestamps, message type and media counts/flags, emoji identifiers, voice session timings, presence counts, and join/leave events.
- **Public by design.** The dashboard is public and read-only. Member display names and avatars are shown publicly, including for former members who sent messages. Do not deploy it for a community whose members have not agreed to this.
- **Presence** is only sampled as aggregate online/idle/DND/offline counts (for trends) and shown per member **live only**; per-member presence history is never stored.
- **No login, no cookies, no tracking.** There are no write endpoints. The API and assets are read-only; non-GET/HEAD methods are rejected with `405`.
- **Deleted messages** are soft-deleted (`deleted_at`) and excluded from all counts except the "Deleted" note in Message mix.
- The bot requests only the gateway intents it needs: Guilds, Guild Messages, Message Reactions, Voice States, plus **Server Members**, **Presence**, and **Message Content**. Message Content is privileged and must be enabled in the Discord Developer Portal; it is requested by default and can be turned off with `ENABLE_MESSAGE_CONTENT=false` (which keeps the bot running but disables rich media/link classification). If the portal toggle is missing, the bot logs an error and reconnects without Message Content instead of staying offline, and the dashboard shows a notice that rich metadata is inactive.

### Counting rules

- **Messages** count human member messages only (bots, webhooks, and deleted messages are excluded). Bots and webhooks appear only in the author-type breakdown and are excluded from leaderboards.
- **Active member** = sent at least one counted message or spent voice time in the period.
- **Message buckets** are mutually exclusive: `command` (slash/context-menu) → `reply` (native reply or referenced) → `system` (other non-default types) → `attachment` → `sticker` → `embed` → `link` → `text`. A message with a reply and an image is counted as a reply in the bucket donut, while the media breakdown still counts its image.
- **Media counts** count messages containing each kind and may overlap: an image attachment with a link preview counts in both images and embeds/links. `attachments` = uploaded files of any kind; `files` = non-media uploads; `images`/`videos`/`gifs`/`audio` include attachments, media embeds and direct media links. Messages with only text (and replies/commands/system notices) are not counted in media.
- **History rescan**: after upgrading to a version with Message Content detection, the first backfill pass re-fetches completed channel history once to add media counts to existing rows, then marks it done. Existing metadata is preserved if Message Content is unavailable.
- **Reactions** use +1/−1 events from live tracking; history before the bot joined is backfilled as snapshot rows dated to the message's creation time and replaced on resync.
- **Voice time** is measured from voice state sessions and clamped to day boundaries; sessions left open by a crash are closed at the last heartbeat.
- **Previous period** comparisons use the immediately preceding window of equal length.
- **All-time** starts at the first stored day. History is backfilled from every channel the bot can read; channels hidden from the bot show as blocked in the backfill status.

## Architecture

One Node process serves both the API and the built frontend, runs the Discord bot in the same process, and keeps everything in one SQLite database:

- **Backend:** Node 24 (>= 22.5), TypeScript, [discord.js](https://discord.js.org/) 14, [Fastify](https://fastify.dev/) 5, built-in `node:sqlite` (`DatabaseSync`) in WAL mode.
- **Data model:** raw metadata tables (`messages`, `reaction_events`, `voice_sessions`, `presence_samples`, `member_events`, `members`, `channels`, `guild`) plus idempotent rollups (`daily_stats`, `hourly_stats`) recomputed from dirty-day markers.
- **Frontend:** React 19, Vite 8, hand-written CSS, custom SVG charts, self-hosted variable fonts. No analytics, no third-party scripts, no external CDNs at runtime.
- **Delivery:** one Docker image; a mounted volume at `/data` holds `patha.sqlite`.

### Deliberate choices

- **`node:sqlite` instead of better-sqlite3** — no native build step, works out of the box on Node 24 in Docker.
- **Custom SVG charts instead of a charting library** — keeps the JS bundle small (about 86 kB gzipped) and gives full control over the design and accessibility.
- **Plain CSS instead of a CSS framework** — the visual system is small and fixed (dark theme with periwinkle, lilac, peach, mint and rose accents).

## Repository layout

```
server/src/        API, bot, queries, rollups, migrations, time helpers
web/src/           React dashboard (components, sections, charts, styles)
scripts/seed.ts    Deterministic demo data generator
tests/             Vitest unit and API tests
Dockerfile         Multi-stage production image
railway.toml       Railway build/deploy settings
.env.example       Configuration template
```

## Local development

Requirements: Node **22.5+** (24 recommended) and npm.

```bash
npm ci

# Run the API/server in watch mode (no bot token needed; degraded mode)
npm run dev

# In another terminal, run the Vite dev server (proxies /api to :3000)
npm run dev:web
```

Useful commands:

```bash
npm test            # 58 unit + API tests (Vitest)
npm run typecheck   # TypeScript checks for server and web
npm run build       # Builds dist/web and dist/server
npm start           # Runs the production build on PORT (default 3000)

# Demo data: writes realistic fixture data to ./data-seed and rolls it up
SEED_DIR=./data-seed npm run seed
DATA_DIR=./data-seed PORT=3000 npm start
```

The seed script deletes and recreates `patha.sqlite` inside `SEED_DIR`. Never point it at production data.

## Configuration

Copy `.env.example` to `.env` (it is git-ignored) and set values as needed. The server loads `.env` from the working directory (or its parent) without overriding variables that are already set. In production, set the variables in the Railway dashboard instead.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | _(empty)_ | Bot token. Empty runs the dashboard without live tracking. |
| `DISCORD_GUILD_ID` | `804937561101172766` | Server to track. |
| `DISCORD_CLIENT_ID` | _(empty)_ | Application ID (informational). |
| `REPORT_TZ` | `Asia/Kolkata` | IANA timezone for all day/hour buckets. Set before first run. |
| `DATA_DIR` | `./data` | Directory for the SQLite database. |
| `DATABASE_PATH` | `$DATA_DIR/patha.sqlite` | Explicit database file path. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | HTTP listen address. |
| `NODE_ENV` | `development` | `production` enables HSTS and proxy trust by default. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |
| `TRUST_PROXY` | `true` in production | Use the forwarded client IP for rate limiting. |
| `BACKFILL_ENABLED` | `true` | Backfill readable channel history on first connect. |
| `BACKFILL_MAX_PAGES` | `0` | Per-channel page cap; `0` = full history. |
| `ENABLE_MEMBERS` | `true` | Request Server Members intent (roster, joins/leaves). |
| `ENABLE_PRESENCE` | `true` | Request Presence intent (live online counts). |
| `ENABLE_MESSAGE_CONTENT` | `true` | Request Message Content intent for attachment/embed/link/sticker metadata detection. Requires the portal toggle. |
| `PRESENCE_SAMPLE_SEC` | `300` | Aggregate presence sample interval (min 30). |
| `HEARTBEAT_SEC` | `15` | Bot heartbeat interval (min 5). |
| `WEB_DIST_DIR` | `./dist/web` | Built frontend directory. |

## API

All endpoints are read-only (`GET`/`HEAD` only). API responses send `Cache-Control: no-store`; errors use `{ "error": { "code", "message" } }`.

| Endpoint | Description |
| --- | --- |
| `GET /api/dashboard?range=7d\|30d\|90d\|all` | Complete dashboard payload. Defaults to `30d`; invalid values return `400`. Core data is cached in memory for 8 seconds; live state is always fresh. |
| `GET /api/live` | Live presence, voice state and recent message rate. Polled by the frontend every 20 seconds. |
| `GET /api/health` | `200` with `status: "ok"` when the database responds, `503` otherwise. Includes bot state and backfill progress. |

Security: strict Content-Security-Policy, `X-Content-Type-Options`, `X-Frame-Options: DENY`, Referrer-Policy, Permissions-Policy, COOP/CORP, HSTS in production, an in-memory token-bucket rate limit on `/api/*` (120 burst, 2 req/s refill per IP), and a 16 kB body limit. Hashed assets under `/assets` are served immutable; `index.html` is `no-cache`; client-side routes fall back to the SPA shell.

## Deploying on Railway (free tier, no card)

1. Create a Railway project from this repository (root directory contains `Dockerfile` / `railway.toml`). Railway builds the Docker image with `railway.toml`.
2. Add a **Volume** mounted at `/data` to the service.
3. Set service variables: `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, `DISCORD_CLIENT_ID`, `REPORT_TZ=Asia/Kolkata`, `DATA_DIR=/data`, `NODE_ENV=production`.
4. Deploy, then generate a public domain under **Settings → Networking → Generate Domain**.
5. Open the domain and check `/api/health`: `bot.ready` should become `true` and backfill progress should advance.

Notes for the free plan: 0.5 GB RAM / 1 vCPU / 0.5 GB volume. The dashboard uses WebSockets (Discord gateway) which also helps keep the service from idling, and the SQLite database needs little memory. Use **one replica only** — the rate limiter and bot connection are single-instance.

### Self-hosting with Docker

```bash
docker build -t patha .
docker run -d --name patha \
  -p 3000:3000 \
  -v patha-data:/data \
  --env-file .env \
  patha
```

## Discord bot setup

- Application: **Patha** (`1584475019248009238`).
- Bot settings: **Public Bot** on (optional), **Requires OAuth2 Code Grant** off, privileged intents **Server Members**, **Presence** and **Message Content** enabled.
- Message Content is required for attachments, embeds, links and stickers to appear in Discord events and history fetches. After enabling it, restart the bot; the first backfill pass re-scans existing channel history once so older messages receive media flags and counts.
- If the Message Content toggle is off, the bot falls back to connecting without that intent and reports the reduced mode in the dashboard; `ENABLE_MESSAGE_CONTENT=false` does the same intentionally.
- Permissions needed: **View Channels**, **Read Message History**, **Connect** (Administrator is not required).
- The bot only needs to be invited to the Patha Zone server (`804937561101172766`). Private channels it cannot view will be reported as blocked in the backfill status.

## License

[MIT](./LICENSE)
