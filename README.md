# Hindsight Chat

A small, self-contained ChatGPT-style chat app: one Express server, one static
front-end, no build step. Conversations are stored as plain JSON on disk.

It talks to **any OpenAI-compatible API** and ships pointed at
[OpenCode Go](https://opencode.ai/docs/console/go) by default
(`https://opencode.ai/zen/go/v1`).

This is a starter repo for a take-home style task: a working chatbot that is easy
to extend with features (context/memory retrieval, tool use, etc.) without
touching a lot of moving parts.

## What it does

- Sidebar of past conversations, grouped by date (Today / Yesterday / …)
- Streaming responses, with a **Stop** button that keeps the partial reply
- Rename (✎ or double-click) and delete conversations
- Settings modal: API base URL, API key, model (live list fetched from the
  provider, plus a built-in fallback list), system prompt, temperature, max tokens
- Chats persisted as one JSON file each under `data/chats/`
- API keys never stored in the repo: the key lives in `data/settings.json`
  (gitignored) or an environment variable

## Requirements

- Node.js 20 or newer (uses the built-in `fetch`)

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

Then click **Settings** in the sidebar, paste your API key, pick a model, and save.

Dev mode with auto-restart:

```bash
npm run dev
```

## Configuration

Two ways, and environment variables win over the file:

| Setting | Env var | Default |
| --- | --- | --- |
| API base URL | `OPENCODE_BASE_URL` | `https://opencode.ai/zen/go/v1` |
| API key | `OPENCODE_API_KEY` | *(none)* |
| Model | `OPENCODE_MODEL` | `deepseek-v4.1-flash` |
| Port | `PORT` | `3000` |
| Data directory | `DATA_DIR` | `./data` |

`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` are accepted too, so the app is not
tied to one vendor.

```bash
cp .env.example .env     # then fill it in — .env is gitignored
```

## Where the data lives

```
data/
  settings.json        # base URL, model, API key  (gitignored, never committed)
  chats/<uuid>.json    # one file per conversation
```

The whole `data/` directory is gitignored. To point the server at a mounted
volume (Docker, etc.) set `DATA_DIR=/path/to/data`.

A chat file looks like this:

```json
{
  "id": "6fd29064-98be-4ea1-af02-1a7e28b58c2a",
  "title": "What is 2+2?",
  "model": "deepseek-v4.1-flash",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:03.000Z",
  "messages": [
    { "id": "…", "role": "user", "content": "What is 2+2?", "createdAt": "…" },
    { "id": "…", "role": "assistant", "content": "4.", "model": "…", "createdAt": "…" }
  ]
}
```

Writes go to a temp file and are renamed into place, so a crash never leaves a
half-written conversation.

## Layout

```
src/
  server.js    Express app, REST + SSE routes
  config.js    settings load/save, env overrides, public (masked) settings
  store.js     chat persistence — one JSON file per conversation
  llm.js       OpenAI-compatible client: streaming, model list, errors
public/
  index.html   app shell
  styles.css   dark theme
  app.js       all front-end logic (vanilla DOM, no framework)
```

### API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/settings` | public settings + model list (key masked) |
| `PUT` | `/api/settings` | save settings (`clearApiKey: true` wipes the key) |
| `GET` | `/api/models?refresh=1` | model list from the provider |
| `GET` | `/api/chats` | sidebar summaries |
| `POST` | `/api/chats` | create a chat |
| `GET` | `/api/chats/:id` | full chat with messages |
| `PATCH` | `/api/chats/:id` | rename |
| `DELETE` | `/api/chats/:id` | delete |
| `POST` | `/api/chats/:id/messages` | send a message, stream the reply (SSE) |

The message endpoint streams `text/event-stream` events:
`{"type":"message"}`, `{"type":"delta","text":"…"}`, `{"type":"done",…}`,
`{"type":"error","message":"…"}`.

## Extension point

All model traffic goes through `src/llm.js`. `streamChat()` receives the chat's
message array and converts it with `toApiMessages()`, which is where retrieval,
summarisation or memory injection belongs — build the context there instead of
scattering it across the routes.

## Notes

- The server holds the API key; the browser never receives it (only a masked hint).
- No auth on the HTTP server: it is meant for `localhost` or a trusted box.
