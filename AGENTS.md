# AGENTS.md

Guidance for AI coding agents working in this repository. (Claude Code reads `CLAUDE.md`, which mirrors this file.)

## Overview

WhatsApp bot built on [Baileys](https://github.com/WhiskeySockets/Baileys). It answers messages via a RAG pipeline: an LLM rephrases the conversation into a search query, a Qdrant vector store retrieves the most relevant article from an [AFFiNE](https://affine.pro) knowledge base, and a second LLM generates the reply grounded in that article. Also exposes an HTTP webhook for sending messages programmatically.

ES modules (`"type": "module"`). No build step, no linter configured. Tests use the built-in `node:test` runner.

## Commands

```bash
npm install --omit=dev   # install deps (production only)
npm run start            # run the bot (node src/index.js)
npm test                 # run test/**/*.test.js via node --test
```

Auth: on first run Baileys prints a QR code to the terminal (`qrcode-terminal`); scan it with WhatsApp. Credentials persist under `auth_info/` (gitignored) via `useMultiFileAuthState`. Delete that dir to force re-pairing.

Config is via `.env` (gitignored, loaded with `dotenv`) — see Environment below.

### Docker

`Dockerfile` builds a two-stage `node:20-slim` image; `ENTRYPOINT` is `entrypoint.sh`, which **rsyncs source from `/mnt/src`** into `/app`, reinstalls deps, and starts the bot. Mount source there for live dev. `setup.sh` runs at build time. The image preserves `node_modules`, `auth_info`, `assets`, `cache`, `models` across the sync.

## Architecture

Three independent plugin registries, all using the same auto-load convention. Drop a `.js` file in the right directory and it registers itself — no central wiring.

### Plugin convention

Every plugin module exports:
- a routing key (`event` for handlers, `priority` number for message handlers, `path`/`method` for webhooks),
- `default` — the handler function,
- `enabled` (bool) and optional `init` (async, run once at load).

Loading is gated by env allow/deny lists (see below). A module with `enabled === false` is skipped unless explicitly whitelisted.

### 1. Baileys event handlers — `src/handlers/*.js`

Loaded by `src/index.js`. Keyed by Baileys event name (`event` export). `index.js` wires `sock.ev.process` so every event fans out to its registered handlers, each called with a context object: `{ getSock, queueMessage, auth_info, saveCreds, restart, sessionManager }`.

- `connection.js` — renders QR, calls `restart()` on disconnect (full socket re-init).
- `creds.js` — persists auth on `creds.update`.
- `messages.js` — the `messages.upsert` handler; itself a **second registry** (see below).

`restartSock()` in `index.js` rebuilds the socket and a fresh `ChatSessionManager` on every (re)connect.

### 2. Message handlers — `src/handlers/messages/*.js`

Loaded by `src/handlers/messages.js`, sorted by `priority` **descending**. For each incoming text message, `messages.js`:
1. Skips empty / self / newsletter messages.
2. Calls `sessionManager.isTalkingToMe(msg)` — replies only if the chat session is active, the bot was @-mentioned, or it's a private (non-group) chat.
3. Touches the session (resets TTL, appends to history).
4. Runs handlers in priority order; the **first one returning truthy stops the chain**.

Handlers get `{ sock, queueReply, queueMessage, sessionManager, senderId, groupId, text }`. `queueReply` both enqueues the outgoing message and appends it to session history.

- `echo.js` — debug echo, `enabled = false`.
- `llm.js` — the RAG handler, `enabled = false` by default. **Both message handlers ship disabled**, so enable via `MESSAGE_HANDLER_WHITELIST=llm` (or set `enabled` true) to get replies.

### 3. Webhooks — `src/webhooks/*.js`

Loaded by `src/server.js` into an Express app on **port 3000**. HMAC-SHA256 verification is **mandatory**: if `WEBHOOK_SECRET` is unset, every webhook route responds `503` (default-deny) rather than running open. When set, requests must carry a matching `X-Signature` header (base64 of HMAC over the raw body), compared with `crypto.timingSafeEqual`. Route defaults to `/<filename>`, method to POST.

- `message.js` — `POST /send-message` with `{ phone, message }`; normalizes phone to digits and validates length (8–15) before building `<digits>@s.whatsapp.net` and queuing it.

### Sessions — `src/session.js`, `src/memory.js`

`ChatSessionManager` stores session state and chat history in Redis, keyed `chat-session:<group|private>:<sender>` (+ `:history` list), with TTL from `CHAT_SESSION_TTL_SECONDS` (default 900s) and history capped to `CHAT_HISTORY_MAX` entries (default 50, trimmed via `lTrim`). **If Redis is unavailable at `init()`, it falls back to `InMemoryRedis`** (`memory.js`), a Map-backed shim implementing the subset of Redis used (`exists`, `setEx`, `lRange`, `rPush`, `lTrim`, `expire`) with matching negative-index/inclusive-range semantics. History entries are `{ senderId, message, at }`; a null `senderId` marks a bot message. `extractMsg` pulls text from `conversation`, `extendedTextMessage`, image/video captions, button/list replies, and unwraps ephemeral/view-once wrappers.

### RAG pipeline — `src/kb/`, `src/llm/`

`llm.js` orchestrates: chat history → `llmQuery.generateReply` (rephrase to search query, falls back to concatenated history on error) → `engine.query` → build prompt with top article → `llmReply.generateReply` (falls back to raw article on error). The article footer appends a "read more" URL / request-form link when the doc's metadata flags it public/request.

- `kb/engine.js` — `KnowledgeBaseEngine`. Embeds text with `@xenova/transformers` (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, 384-dim, runs locally, model cached under `TRANSFORMERS_CACHE`) and searches Qdrant. Pulls full documents from AFFiNE on hit.
- `kb/affine.js` — `AffineClient`. Talks to a self-hosted AFFiNE: cookie login, GraphQL doc listing, yjs doc fetch + render to Markdown, custom-property reads. Indexing uses each doc's `keys` custom property as the searchable vectors.
- `llm/client.js` — `LLMClient` POSTs `{ role, chat_history, article, model }` to an external generation server (`/generate`); reply read from `response|result|reply|text`. Expects a separate query server and reply server.
- `llm/prompt.js` — `PromptBuilder`. Loads the role from a file path if one exists; can format ChatML / Qwen / plain prompts. `role` for a message comes from `senderId` (truthy → `user`, null → `assistant`).

### Outgoing messages — `src/messaging.js`

All sends go through a single FIFO queue (`queueMessage`) processed serially, with human-like presence simulation (`presenceSubscribe` → `composing` → `paused`) and randomized delays (`delayNoise`) between steps to avoid spammy-looking bursts. A per-message try/catch means one failed send logs and moves on instead of stalling the queue.

## Environment variables

`.env` keys: `KB_SERVER_URL`, `KB_EMAIL`, `KB_PASSWORD`, `KB_SPACE_ID` (AFFiNE); `QDRANT_HOST`, `QDRANT_PORT`, `QDRANT_COLLECTION`; `LLM_QUERY_SERVER_URL`, `LLM_QUERY_ROLE_FILE`, `LLM_REPLY_SERVER_URL`, `LLM_REPLY_ROLE_FILE` (role files live in `assets/roles/`); `REDIS_URL`, `CHAT_SESSION_TTL_SECONDS`, `CHAT_HISTORY_MAX`; `TRANSFORMERS_CACHE`.

Plugin filtering (comma-separated filenames, no `.js`): `HANDLER_BLACKLIST`/`HANDLER_WHITELIST` (handlers), `MESSAGE_HANDLER_BLACKLIST`/`MESSAGE_HANDLER_WHITELIST` (message handlers), `WEBHOOK_BLACKLIST`/`WEBHOOK_WHITELIST` (webhooks). `WEBHOOK_SECRET` is required to enable webhooks at all (see Webhooks above).

See `.env.example` for a template with all keys.

## Testing

`test/*.test.js` uses `node:test` (zero extra deps) against `InMemoryRedis`/`ChatSessionManager`/`PromptBuilder`/the messaging queue/webhook handler directly — no live Redis, Qdrant, AFFiNE, or LLM server required. Run `npm test`.

## Known issues

- `KB_PASSWORD` and other AFFiNE credentials in the local `.env` are real values checked into a gitignored file — rotate them if `.env` was ever committed (check `git log --all -- .env`).
