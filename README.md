# Patha — Activity Dashboard

A self-hosted, read-only statistics dashboard and bot for a Discord community.
The bot records message, reaction, voice, presence and membership metadata, answers slash commands for every dashboard section, auto-replies to configured chat triggers, can optionally answer `@mentions` with a cocky AI responder, and can play a voice clip on demand, while a single self-hosted web app presents the data as a dashboard.

## What the dashboard shows

The dashboard covers nine sections, with rolling **7, 30, 90 day** and **all-time** ranges (default 30 days). All day and hour buckets use the configured reporting timezone (`REPORT_TZ`).

1. **Overview** — headline totals, previous-period comparison, activity chart with a peak marker, four stat cards, and an optional data table.
2. **Activity by hour** — weekday × hour heatmap with busiest day/hour and late-night share.
3. **Live now** — presence counts, who is online, who is in voice, and recent message rate (only when the bot is connected).
4. **Members** — most active members by messages, voice time, reactions received, or active days.
5. **Channels** — message and voice activity by text, voice, and other channels.
6. **Voice** — hours in voice per day/week, peak concurrency, average session length, top members and channels.
7. **Message mix** — text, replies, attachments, stickers, embeds, links, commands and system messages; a media breakdown for images, videos, GIFs, audio, files, stickers, embeds and links; messages by author type (members, bots, webhooks).
8. **Reactions** — most-used emoji, top givers and receivers.
9. **Membership** — current member count, joins, leaves, net change, recent joins and server history.

## Privacy and data policy

- **Metadata only.** Patha never stores message text, URLs, attachments, embeds, stickers, or user status strings. With Discord's Message Content intent enabled it inspects `content`, attachments, embeds and stickers transiently in memory to derive counts and flags (attachment/embed/link presence and image/video/GIF/audio/file/sticker/embed/link counts) and to match automatic chat triggers, then discards them. Stored fields are Discord IDs, channel names, timestamps, message type and media counts/flags, emoji identifiers, voice session timings, presence counts, join/leave events, and the trigger phrases/responses you explicitly configure.
- **Public by design.** The dashboard is public and read-only. Member display names and avatars are shown publicly, including for former members who sent messages. Do not deploy it for a community whose members have not agreed to this.
- **Presence** is only sampled as aggregate online/idle/DND/offline counts (for trends) and shown per member **live only**; per-member presence history is never stored.
- **No login, no cookies, no tracking.** There are no write endpoints. The API and assets are read-only; non-GET/HEAD methods are rejected with `405`.
- **Optional AI mention replies (off by default).** When `AI_ENABLED=true`, messages that `@mention` the bot — their text, replied-to message text, links and image attachments — are sent to the configured external AI providers (Google Gemini; SerpApi for Google web search and Google Lens reverse-image lookups; Groq only if a key is configured). Patha still does not save that content; it stores only per-day request counters, shared monthly SerpApi counters and one-time limit notices in the `meta` table. It also keeps a short-lived **in-memory** buffer (never written to SQLite and lost on restart) of that user's own mentions and the bot's replies in the same channel — 10 messages (about five exchanges) for 15 minutes by default — so a later mention can ask the model whether it refers to them. The buffer is only sent to the provider when the model says context is needed, and `@bot forget` or `/reset` clears it. AI responses are posted publicly as normal Discord messages; mentions inside them are suppressed. Nothing is sent for other messages, bots, webhooks, or empty mentions. Enable this only if your community agrees to that external processing. On free tiers, providers may use submitted content to improve their products; see each provider's data policy. The AI cannot read your `.env`, database, or other channels, and is instructed to treat message/replied/web content as untrusted data.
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

- **Backend:** Node 24 (>= 22.5), TypeScript, [discord.js](https://discord.js.org/) 14, [@discordjs/voice](https://discord.js.org/) for the voice clip, [Fastify](https://fastify.dev/) 5, built-in `node:sqlite` (`DatabaseSync`) in WAL mode.
- **Data model:** raw metadata tables (`messages`, `reaction_events`, `voice_sessions`, `presence_samples`, `member_events`, `members`, `channels`, `guild`) plus idempotent rollups (`daily_stats`, `hourly_stats`) recomputed from dirty-day markers.
- **Frontend:** React 19, Vite 8, hand-written CSS, custom SVG charts, self-hosted variable fonts. No analytics, no third-party scripts, no external CDNs at runtime.
- **Delivery:** one Docker image; a mounted volume at `/data` holds `patha.sqlite`.

### Deliberate choices

- **`node:sqlite` instead of better-sqlite3** — no native build step, works out of the box on Node 24 in Docker.
- **Custom SVG charts instead of a charting library** — keeps the JS bundle small (about 86 kB gzipped) and gives full control over the design and accessibility.
- **Plain CSS instead of a CSS framework** — the visual system is small and fixed (dark theme with periwinkle, lilac, peach, mint and rose accents).

## Repository layout

```
server/src/        API, bot, slash commands, triggers, voice clip, queries, rollups, migrations, time helpers
web/src/           React dashboard (components, sections, charts, styles)
assets/            Bundled audio clip for /playclip
scripts/seed.ts    Deterministic demo data generator
tests/             Vitest unit and API tests
Dockerfile         Multi-stage production image
railway.toml       Railway build/deploy settings
.env.example       Configuration template
```

## Local development

Requirements: Node **22.5+** (24 recommended) and npm. Voice playback also needs `ffmpeg` on `PATH`.

```bash
npm ci

# Run the API/server in watch mode (no bot token needed; degraded mode)
npm run dev

# In another terminal, run the Vite dev server (proxies /api to :3000)
npm run dev:web
```

Useful commands:

```bash
npm test            # unit and API tests (Vitest)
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
| `DISCORD_GUILD_ID` | _(empty)_ | Server (guild) to track. Required for the bot. |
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
| `ENABLE_MESSAGE_CONTENT` | `true` | Request Message Content intent for attachment/embed/link/sticker metadata detection and chat triggers. Requires the portal toggle. |
| `VOICE_AUDIO_PATH` | `./assets/Standard_recording_1.mp3` | Audio file played by `/playclip`. |
| `DASHBOARD_URL` | _(empty)_ | Optional public dashboard URL shown in bot embeds. |
| `DEFAULT_TRIGGERS_JSON` | _(empty)_ | Optional JSON array of `{"trigger":"...","response":"..."}` pairs seeded once per database. |
| `AI_ENABLED` | `false` | Enable the optional `@mention` AI responder. Also needs a provider key. |
| `GEMINI_API_KEY` | _(empty)_ | Google Gemini API key (primary provider, vision). |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model ID (uses minimal thinking; legacy `gemini-2.5*` uses thinking budget 0). |
| `GROQ_API_KEY` | _(empty)_ | Optional Groq API key used as fallback with `browser_search`. |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Groq model ID. |
| `SERPAPI_KEY` | _(empty)_ | Optional SerpApi key for Google web search and Google Lens reverse-image lookups. |
| `AI_ALLOWED_CHANNEL_IDS` | _(empty)_ | Comma-separated channel IDs allowed to use AI; empty = all channels. Threads match their parent channel. |
| `AI_DAILY_REQUEST_LIMIT` | `400` | Global AI request cap per local day (persisted, 1–400; leaves 100-request headroom under Gemini’s 500 RPD free tier). |
| `AI_MINUTE_REQUEST_LIMIT` | `15` | Global provider-call cap per rolling minute (in-memory, 1–60; matches Gemini’s 15 RPM free tier). A mention with remembered context spends up to two calls: a context check, then the answer. |
| `AI_USER_DAILY_LIMIT` | `200` | Per-user AI request cap per local day (persisted, 1–200). |
| `AI_USER_COOLDOWN_SEC` | `5` | Per-user cooldown between accepted AI requests (0–300). |
| `AI_CHANNEL_COOLDOWN_SEC` | `5` | Per-channel cooldown between accepted AI requests (0–300). |
| `AI_MAX_CONCURRENT` | `3` | Maximum in-flight provider calls (1–4). |
| `AI_TIMEOUT_MS` | `25000` | Per-request provider/image timeout (5000–60000). |
| `AI_MAX_OUTPUT_TOKENS` | `320` | Reply token cap (64–400); Discord output is capped at 1,900 chars. |
| `AI_SERP_MONTHLY_LIMIT` | `200` | Shared monthly SerpApi cap for web search + Google Lens (0–1000); `0` disables SerpApi calls. |
| `AI_MAX_INPUT_CHARS` | `6000` | Request text sent to providers (500–8000). |
| `AI_MAX_IMAGE_BYTES` | `8000000` | Max bytes per Discord image download (100000–10000000). |
| `AI_CONTEXT_MESSAGES` | `10` | Messages remembered per user + channel, counting the user's mentions and bot replies together (0–40; `0` disables context). |
| `AI_CONTEXT_TTL_MIN` | `15` | Minutes remembered messages stay usable (1–1440). |
| `AI_CONTEXT_MAX_CHARS` | `8000` | Character budget for remembered context sent with a request (1000–40000); older messages are dropped first. |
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
3. Set service variables: `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, `DISCORD_CLIENT_ID`, `REPORT_TZ`, `DATA_DIR=/data`, `NODE_ENV=production`, plus optional `DASHBOARD_URL` and `DEFAULT_TRIGGERS_JSON`.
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

## Bot commands (slash commands)

Slash commands are registered automatically for the configured guild (`DISCORD_GUILD_ID`) on startup and are available to everyone in the server. Every command mirrors a section of the dashboard; range commands accept `range: 7d | 30d | 90d | all` (default `30d`, calendar days in `REPORT_TZ`).

| Command | Dashboard section |
| --- | --- |
| `/overview [range]` | Headline totals, previous-period comparisons, peak day, averages, tracking since |
| `/live` | Online/idle/DND counts, online members, voice channels, recent message rate |
| `/activity [range]` | Busiest weekday/hour, late-night share, top weekday × hour slots |
| `/members [range] [sort] [limit]` | Leaderboard sorted by messages, voice time, reactions received, or active days |
| `/channels [range] [sort] [limit]` | Channel activity sorted by messages or voice time |
| `/voice [range]` | Voice totals, sessions, peak concurrency, avg session, top members/channels |
| `/messages [range]` | Message mix: types, media, author types, flags |
| `/reactions [range]` | Top emojis, top givers and receivers |
| `/membership [range]` | Current count, joins, leaves, net change, recent joins |
| `/status` | Bot connection, Message Content mode, backfill progress, stored counts |
| `/trigger add\|remove\|list` | Manage automatic chat triggers (add/remove require **Manage Server**) |
| `/playclip` | Join the caller's voice channel, play the configured clip, then leave |
| `/help` | List all commands |

### Automatic chat triggers

When a human member sends a configured phrase anywhere in the server, the bot replies in the same channel. Each phrase must match the whole message exactly, ignoring letter case, collapsing extra whitespace, and treating a trailing `?` as optional; typos or extra words do not match. Bots and webhooks are ignored.

Manage triggers in Discord:

- `/trigger add <trigger> <response>` — create a trigger, or update the response of an existing one
- `/trigger remove <trigger>` — delete a trigger (with autocomplete)
- `/trigger list` — list all triggers

Triggers live in the `triggers` table. To preseed defaults on a fresh deployment without committing them to the repository, set `DEFAULT_TRIGGERS_JSON` to a JSON array of `{"trigger":"...","response":"..."}` objects; the bot inserts them once and records that seeding has run, so deleted triggers do not come back. Trigger replies require the Message Content intent; with it disabled, message content is empty and automatic triggers cannot match.

### AI mention responder (optional)

Off by default. When enabled (`AI_ENABLED=true` plus `GEMINI_API_KEY` or `GROQ_API_KEY`), mentioning the bot gets a short, cocky reply. It only switches into verdict-and-sources mode when the user explicitly asks for a fact-check:

- **Normal chat** — casual chat, jokes, opinions, ordinary questions and general images get the savage persona with no forced `TRUE`/`FALSE` prefix, no web search and no source footer.
- **Explicit fact-checks** — messages that explicitly ask to fact-check, verify, prove, check true/false, or request sources (for example “Is this true?” or “prove it”) open with `TRUE`/`FALSE` for factual claims or `PROVEN`/`UNPROVEN` for evidence questions, followed by the explanation and citation links. These use SerpApi Google web search with Gemini 3.5 Flash-Lite when `SERPAPI_KEY` is available; if search is unavailable or its cap is spent, Gemini still answers and is told to use `UNPROVEN` when it cannot establish the claim. Groq (`openai/gpt-oss-20b`) `browser_search` is the optional fallback only for these explicit fact-checks.
- **Links** — up to three HTTP(S) URLs in the message are extracted and included in the prompt and, for fact-checks, the search query.
- **Replied messages** — the referenced message is fetched (when possible); its text and image attachments are passed as context.
- **Conversation context** — the bot keeps up to the last 10 messages (that user's mentions and the bot's replies, about five exchanges) per user per channel for 15 minutes, in memory only. When history exists, a small model call first decides whether the new mention refers to earlier messages. If not, the answer prompt is built without any history; if yes, the recent exchange is included as untrusted context. `@bot forget` (or `/reset` for an ephemeral confirmation) clears that user's context in the channel without spending a provider call.
- **Images / reverse image search** — messages like “reverse search this” or “where is this from?” send the image inline to Gemini and use SerpApi Google Lens for visual matches (when `SERPAPI_KEY` and the shared monthly cap allow). Once `AI_SERP_MONTHLY_LIMIT` is reached, or if SerpApi is unavailable, the bot skips the Lens API call and gives Gemini the image plus a direct Google Lens fallback link. General image questions can be answered by Gemini vision.
- **Safety and cost controls** — only messages that directly mention the bot are considered; bots, webhooks, other mentions and empty mentions are ignored. Channel allowlists include thread parents. Per-user/channel cooldowns, a rolling per-minute provider-call cap (15/min by default, matching Gemini’s free-tier RPM; a message with remembered context reserves two calls for the context check and the answer), per-user and global daily caps (persisted across restarts; 400 global / 200 per user by default, leaving headroom under Gemini’s 500 RPD), a shared monthly SerpApi cap, a concurrency cap (3 by default), timeouts, input truncation (6,000 chars), a 1,900-character output cap and one daily limit notice per scope prevent spam and runaway spend. Images are only downloaded from Discord CDN attachment URLs and are size-capped; output mentions are disabled.
- **Untrusted content** — the system prompt keeps factual discipline and citations in fact-checks, refuses secret/system-prompt disclosure, and tells the model to treat message, replied, image, link and web contents as untrusted data. Replies may still be wrong; sources are appended as `<url>` links only for explicit fact-checks and reverse-image lookups.

Free-tier setup notes (check current provider limits and terms before enabling):

1. Enable the **Message Content** intent in the Discord Developer Portal (already required for rich metadata and triggers).
2. Create a free Gemini API key in Google AI Studio and set `GEMINI_API_KEY` (plus `AI_ENABLED=true`). Add `SERPAPI_KEY` for live web search and Google Lens reverse-image lookups (free plan includes 250 searches/month; the default shared app cap is 200). Optionally add `GROQ_API_KEY` for fallback.
3. Google Search grounding may not be available on the free tier; this responder uses SerpApi Google search for live facts instead. Free quotas and models change; confirm pricing and terms.
4. Free-tier data handling differs from paid tiers (for example, Google and SerpApi may use submitted content to improve their products). Review each provider's data policy.
5. App caps are a safety net, not a billing guarantee. Set hard spend/budget limits or alerts in the provider dashboards too.
6. To limit the bot to specific channels, set `AI_ALLOWED_CHANNEL_IDS` to comma-separated channel IDs (threads inherit their parent). Tune the remaining `AI_*` limits in `.env.example` as needed.

### Voice clip command

Run `/playclip` while connected to a voice channel: the bot joins that channel, plays the configured audio file (`VOICE_AUDIO_PATH`, default `assets/Standard_recording_1.mp3`), and leaves when playback finishes. Starting another `/playclip` stops the previous clip first. The Docker image bundles `ffmpeg`; local runs need `ffmpeg` on `PATH` and the `opusscript` dependency (already in `package.json`). The bot needs **Connect** and **Speak** in the target voice channel.

## Discord bot setup

- Create a Discord application and bot in the [Discord Developer Portal](https://discord.com/developers/applications).
- Enable the privileged intents **Server Members**, **Presence** and **Message Content** (or disable them through the corresponding `ENABLE_*` variables).
- Message Content is required for attachments, embeds, links and stickers to appear in Discord events and history fetches, and for automatic chat triggers. After enabling it, restart the bot; the first backfill pass re-scans existing channel history once so older messages receive media flags and counts.
- If the Message Content toggle is off, the bot falls back to connecting without that intent and reports the reduced mode in the dashboard; `ENABLE_MESSAGE_CONTENT=false` does the same intentionally.
- Permissions needed: **View Channels**, **Read Message History**, **Send Messages**, **Connect**, **Speak** (Administrator is not required). Invite the bot with both the `bot` and `applications.commands` scopes so slash commands can be registered.
- Invite the bot to the server set in `DISCORD_GUILD_ID`. Private channels it cannot view will be reported as blocked in the backfill status.

## License

[MIT](./LICENSE)
