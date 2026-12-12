# wa-bot

A WhatsApp bot that answers questions from an [AFFiNE](https://affine.pro) knowledge base using retrieval-augmented generation (RAG). Built on [Baileys](https://github.com/WhiskeySockets/Baileys).

When someone messages the bot, it rephrases the conversation into a search query, finds the most relevant knowledge-base article via vector search (Qdrant + local multilingual embeddings), and has an LLM write a grounded reply. It also exposes an HTTP endpoint for sending messages programmatically.

## Features

- WhatsApp messaging via Baileys (QR-code pairing, multi-file auth).
- RAG question answering over an AFFiNE knowledge base.
- Local sentence embeddings (`@xenova/transformers`) + Qdrant vector search.
- Per-chat sessions and history in Redis, with automatic in-memory fallback.
- Group-aware: replies in groups only when @-mentioned or already in an active session; always replies in private chats.
- Human-like typing simulation and serialized, paced message sending.
- Plugin architecture — add event handlers, message handlers, or webhooks by dropping a file in the right folder.
- HTTP webhook to send messages (`POST /send-message`), gated by mandatory HMAC signature verification.
- `npm test` — unit tests (`node:test`) for sessions, in-memory store, prompts, messaging queue, and webhook, with no external services required.

## Requirements

- Node.js 20+
- A reachable [Qdrant](https://qdrant.tech/) instance
- A self-hosted [AFFiNE](https://affine.pro) workspace (knowledge base source)
- Two LLM generation endpoints (a query/rephrase server and a reply server, each exposing `POST /generate`)
- Optional: Redis (falls back to in-memory if absent)

## Setup

```bash
npm install --omit=dev
cp .env.example .env   # then edit — see Configuration
npm run start
```

On first run a QR code is printed to the terminal — scan it in WhatsApp (Linked Devices). Credentials are saved to `auth_info/`; delete that folder to pair a different account.

> **Note:** the message-answering handlers ship **disabled** by default. To make the bot reply, enable the RAG handler with `MESSAGE_HANDLER_WHITELIST=llm` in your `.env`.

## Configuration

All configuration is via environment variables in `.env`:

| Variable | Purpose |
|---|---|
| `KB_SERVER_URL`, `KB_EMAIL`, `KB_PASSWORD`, `KB_SPACE_ID` | AFFiNE server and workspace credentials |
| `QDRANT_HOST`, `QDRANT_PORT`, `QDRANT_COLLECTION` | Qdrant vector database |
| `LLM_QUERY_SERVER_URL`, `LLM_QUERY_ROLE_FILE` | Query/rephrase LLM endpoint and its role prompt |
| `LLM_REPLY_SERVER_URL`, `LLM_REPLY_ROLE_FILE` | Reply LLM endpoint and its role prompt |
| `REDIS_URL`, `CHAT_SESSION_TTL_SECONDS`, `CHAT_HISTORY_MAX` | Session store, session lifetime (default 900s), and max history entries kept per chat (default 50) |
| `TRANSFORMERS_CACHE` | Where the embedding model is cached |
| `WEBHOOK_SECRET` | **Required** to enable webhooks — unset means every webhook route returns 503. When set, requests must carry a valid `X-Signature` HMAC |
| `*_BLACKLIST` / `*_WHITELIST` | Enable/disable plugins (see below) |

Role prompt files live in `assets/roles/`.

### Enabling/disabling plugins

Each plugin layer can be filtered by comma-separated filenames (without `.js`):

- `HANDLER_WHITELIST` / `HANDLER_BLACKLIST` — Baileys event handlers
- `MESSAGE_HANDLER_WHITELIST` / `MESSAGE_HANDLER_BLACKLIST` — message handlers
- `WEBHOOK_WHITELIST` / `WEBHOOK_BLACKLIST` — HTTP webhooks

## HTTP API

Base URL: `http://localhost:3000` in the Compose stack. All routes below are `POST` and expect JSON. `WEBHOOK_WHITELIST` and `WEBHOOK_BLACKLIST` filter by webhook filename (for example, `message` controls `/send-message`).

Sign the exact request body with HMAC-SHA256 and send the **base64** digest in `X-Signature`. The saved webhook secret takes precedence over `WEBHOOK_SECRET`. Routes return `503` if no secret is available and `403` if the signature is missing or invalid. Route validation errors usually return plain text (`400`).

| Path | JSON request | Success response |
|---|---|---|
| `/send-message` | `{"phone":"628123456789","message":"Hello!"}`. The normalized phone must contain 8–15 digits. | Plain-text `OK` means queued, not delivered. `500` if WhatsApp is not ready. |
| `/chat` | `{"sessionId":"demo-1","text":"VPN-E42"}`. Session ID: 1–64 ASCII letters, digits, or hyphens. Text must not be blank. | `{replies:string[], actions:[{label,command}]}`. Replies are returned to the caller, not sent to a channel. History is scoped to this session ID. `/reset` clears it. |
| `/whatsapp-status` | `{}` | `{connection, qr}`. `connection` is `connecting`, `open`, or `close`; `qr` is the current pairing payload or `null`. Keep it private. |
| `/telegram-status` | `{}` | `{connection, username}`. `connection` is `disabled`, `connecting`, `connected`, `invalid`, `conflict`, or `error`; `username` may be `null`. |
| `/rag-preview` | `{text, history?, retrieval_mode?, baseline?}`; see below. | `{reply, trace}`. No delivery or history write. |
| `/rag-model` | `{"stage":"query"}` or `{"stage":"reply"}`. | `{stage, diagnostics}` or `{stage, error:"unavailable"}`. Diagnostics come from the model service. |
| `/kb-index` | `{}` for status, `{"refresh":true}` to request a background refresh. | `{provider,state,documents,phrases,processed,total,updated_at}`. `state` is `idle`, `indexing`, `ready`, or `error`. `updated_at` is the last successful refresh time (ISO 8601) or `null`. |

### Preview trace

`text` is a nonblank question of up to 2,000 characters, not a slash command. Optional `history` accepts up to 12 entries `{"role":"user","text":"…"}` or `{"role":"assistant","text":"…"}`, up to 2,000 characters each. Omit `retrieval_mode` to use saved settings, or pass `dense` or `hybrid`. `baseline: true` uses query rewriting and the full article rather than the KB exact-match shortcut and section selection.

`trace` includes `provider`, `mode`, `outcome`, `rewritten`, and `timings` (`rewrite_ms`, `retrieval_ms`, `reply_ms`, `total_ms`). When available, `evidence` identifies the article (`id`, `title`, `section`, `rank`) and includes relevant dense, lexical, or exact-match ranking fields. Optional `models.query` and `models.reply` contain model diagnostics. Outcomes: `answer`, `exact_reply`, `no_match`, `kb_unavailable`, `model_fallback`, `insufficient_evidence`.

### Signed example

Set `WEBHOOK_SECRET` in your shell to the effective secret before running:

```bash
BODY='{"text":"VPN-E42","retrieval_mode":"hybrid"}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" -binary | openssl base64 -A)
curl -sS http://localhost:3000/rag-preview \
  -H 'Content-Type: application/json' -H "X-Signature: $SIG" \
  --data-binary "$BODY"
```

## Testing

```bash
npm test
```

Runs `test/**/*.test.js` under `node:test`. Covers the in-memory session store, `ChatSessionManager`, prompt building, the outgoing message queue, and the `/send-message` webhook handler — all in isolation, no Redis/Qdrant/AFFiNE/LLM servers needed.

## Docker

```bash
docker build -t wa-bot .
docker run -v "$(pwd):/mnt/src" -p 3000:3000 wa-bot
```

The container syncs source from the `/mnt/src` mount on start, reinstalls dependencies, and runs the bot — so local edits take effect on restart. Auth, cache, models, and assets persist across syncs.

## Project layout

```
src/
  index.js            entry point — boots socket, handlers, webhook server
  socket.js           Baileys socket + QR/auth setup
  messaging.js        outgoing message queue with typing simulation
  session.js          Redis-backed chat sessions (in-memory fallback)
  memory.js           in-memory Redis shim
  handlers/           Baileys event handlers (auto-loaded)
    messages/         priority-ordered message handlers (echo, llm/RAG)
  webhooks/           Express routes (auto-loaded)
  kb/                 knowledge base: Qdrant engine + AFFiNE client
  llm/                LLM client + prompt builder
assets/roles/         LLM role prompt text files
test/                 node:test unit tests
```

For architecture details and contribution guidance, see [AGENTS.md](AGENTS.md).

## License

MIT © Muhammad Rizqi Nur
