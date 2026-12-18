# rbbrowser

A self-hosted, Browserbase-style browser service for your AI agents. Agents ask for a browser over a
REST API, connect with Playwright / Puppeteer / any CDP client, and every session is recorded with
console + network logs. You watch (and take over) sessions live from a web dashboard, and keep
logins in reusable "contexts".

| Browserbase feature | rbbrowser |
|---|---|
| Sessions API + CDP connect URL | ✅ `POST /v1/sessions` → `connectUrl` |
| Playwright / Puppeteer / Stagehand-local compatible | ✅ standard CDP websocket |
| Live view (watch + interact) | ✅ dashboard, click/type/scroll/URL bar, works on phone |
| Session replay | ✅ frame-by-frame player + MP4 download |
| Console / network / navigation logs | ✅ per session, live-streamed |
| Contexts (persistent cookies, localStorage, logins) | ✅ read-write or read-only |
| Timeouts, keep-alive, concurrency limit | ✅ |
| Proxies | ✅ bring your own (`proxy.server`) |
| Multi-tenant, billing, global regions | ❌ (single owner, one VPS) |
| CAPTCHA solving / anti-bot "stealth" | ❌ not included |

## Firecrawl-compatible tools (`/v2`)

The same service also replicates Firecrawl's API, so the official `firecrawl-py` / `@mendable/firecrawl-js`
SDKs work by pointing `api_url` at this server (auth: `Authorization: Bearer API_KEY`).

| Endpoint | What it does |
|---|---|
| `POST /v2/scrape` | URL → `markdown`, `html`, `rawHtml`, `links`, `images`, `screenshot`, `json`*, `summary`*; `onlyMainContent`, `includeTags`, `excludeTags`, `waitFor`, `timeout`, `mobile`, `headers`, `actions` (wait/click/write/press/scroll) |
| `POST /v2/map` | List a site's URLs (sitemap + homepage links), optional `search` ranking, `limit` |
| `POST /v2/crawl` → `GET /v2/crawl/:id` | Async crawl with `limit`, `maxDiscoveryDepth`, `includePaths`/`excludePaths` (regex), `crawlEntireDomain`, `allowSubdomains`, `sitemap`, `delay`, `scrapeOptions`; obeys robots.txt; `GET /v2/crawl/:id/errors`, `DELETE` to cancel |
| `POST /v2/extract` → `GET /v2/extract/:id` | LLM extraction across URLs (`prompt`, `schema`; `https://site/*` maps up to 10 pages)* |
| `POST /v2/search` | Web search via the bundled private SearXNG: `query`, `limit`, `sources` (`web`/`news`/`images`), `tbs` (`qdr:d/w/m/y`), `lang`, `scrapeOptions` |
| `POST /v2/parse` | Documents → markdown via the bundled Docling (PDF, DOCX, XLSX, PPTX, images; OCR, tables): `url` or base64 `file` + `filename`; `formats` markdown/html/text/json. `/v2/scrape` on document URLs uses it automatically |
| `GET /v2/status` | Which optional features are on |

\* needs `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` (any OpenAI-compatible API, e.g. Moonshot/Kimi `https://api.moonshot.ai/v1`).
Not replicated: Firecrawl's paid proxies/anti-bot, caching (`maxAge`), webhooks, change tracking, branding.
`examples/openclaw-skill/rbcrawl/SKILL.md` is a ready-made skill for OpenClaw agents.

## MCP server (native agent tools)

`POST/GET/DELETE /mcp` (Streamable HTTP, auth `Authorization: Bearer API_KEY`). Tools: `browser_open/_snapshot/_click/_type/_select/_press/_scroll/_back/_wait/_screenshot/_close`,
`ask_human`, `token_usage`, `web_scrape`, `web_search`, `doc_parse`, `memory_search`, `memory_save`, `monitor_add`, `monitor_changes`, `report_render`, `python_run`.
Pages are returned as a compact text map with numbered elements (`[12] button "Search"`); each MCP connection gets its own recorded browser session.
OpenClaw: `openclaw mcp add rbbrowser --url http://127.0.0.1:3900/mcp --transport streamable-http` + `headers.Authorization`.

## Change monitor, memory, reports

- `POST /v2/monitors` – watch a page on a schedule; diff, `keywords`/`number` rules, ntfy alerts; `GET /v2/monitors/changes`; dashboard page `/monitors.html`.
- `POST /v2/memory` (+ `/search`) – semantic memory in Qdrant with local `bge-small-en-v1.5` embeddings (TEI); shared or per-agent private; ingest text, URLs or files by path.
- `POST /v2/render` – markdown → PDF/DOCX/PNG/HTML with letterhead, tables and ```chart``` blocks (Chart.js); saved to `REPORTS_DIR`.

## Code sandbox (`python_run`, `POST /v2/python`)

A ChatGPT-style code interpreter. Agents send Python code (plus files Rakesh sent, by path); it runs in the
`rbbrowser-sandbox` container: **no network**, read-only system, unprivileged user, about 1 GB memory, 2 CPUs,
256 processes, up to 300 s, 100 MB per file. Libraries: pandas, numpy, matplotlib, seaborn, scipy, statsmodels,
openpyxl, xlrd, xlsxwriter, python-docx, pdfplumber, pillow. Files saved to `out/` (and any open matplotlib
figures) land in `reports/sandbox/<id>/`. Jobs pass through a shared volume, so the sandbox needs no Docker socket
and no network port. Libraries are installed once by `sandbox-setup`; edit `deploy/sandbox/requirements.txt` to add more.

## Run on your VPS (Docker)

```bash
# copy this folder to the VPS, then:
cp .env.example .env
sed -i "s|change-me|$(openssl rand -base64 32 | tr -d '/+=')|" .env
docker compose up -d --build
docker compose logs -f rbbrowser
```

The service listens on `127.0.0.1:3900` on the VPS and as `ws://rbbrowser:3900` on the `agents`
Docker network. To let your agent containers reach it, either attach them to the `agents` network,
or put the name of their existing network in `docker-compose.yml` with `external: true`.

**Open the dashboard** from your laptop through an SSH tunnel (nothing is exposed publicly):

```bash
ssh -L 3900:localhost:3900 root@YOUR_VPS_IP
# then open http://localhost:3900 and paste the API key from .env
```

If you later want it on a domain (e.g. `browser.rbclaw.tech`), put it behind a reverse proxy with
HTTPS (Caddy/Nginx) — it needs WebSocket upgrades on `/v1/connect/*` and `/v1/live/*`. Never expose
port 3900 over plain HTTP: the API key would travel in clear text.

### Without Docker
```bash
npm install
npx playwright-core install --with-deps chromium   # or set CHROME_PATH to an installed Chrome
API_KEY=... node src/server.js
```

## Token gateway (OpenRouter proxy)

Point each agent's OpenRouter base URL at `http://<host>:3900/llm/<agent-name>/v1` (or send header `x-rbgate-agent`).
Agents keep their own OpenRouter key; the gateway forwards it and:

- logs tokens, cached tokens and cost per agent and model → **Tokens** page in the dashboard (`/usage.html`, API `GET /v1/llm/usage?days=7`)
- enforces daily budgets (`LLM_BUDGETS="meera:1.5,*:0.5"`, `LLM_DAILY_BUDGET`) with an OpenAI-style 429 error, reset at local midnight
- sets `prompt_cache_key` per agent so OpenRouter keeps it on one provider (warm prompt cache)
- turns on automatic prompt caching for `anthropic/*` models when the caller didn't set `cache_control`
- answers exact repeats (same agent, same request within `LLM_DEDUPE_TTL_SEC`, default 120 s) from memory; bypass with header `x-rbgate-no-cache`

Tool output can also be kept small: `maxChars` and `query` on `/v2/scrape`, `/v2/parse`, crawl `scrapeOptions`.

## Human help (CAPTCHAs, logins)

rbbrowser does not solve or bypass CAPTCHAs. It hands them to you instead:

1. In a session, it detects reCAPTCHA / hCaptcha / Cloudflare Turnstile / "verify you're human" pages and HTTP 403/429 blocks
   (agents can also ask with `POST /v1/sessions/:id/human/request`).
2. The session is paused (its timeout extended by `HUMAN_WAIT_SEC`) and you get a push notification via
   [ntfy](https://ntfy.sh) (`NTFY_TOPIC`) and/or a JSON webhook (`NOTIFY_WEBHOOK`).
3. You open the dashboard, solve it in the live view, tap **Done**. Agents waiting on
   `POST /v1/sessions/:id/human/wait` resume. Challenges that disappear on their own clear automatically.

## Fewer CAPTCHAs (without bypassing anything)

- **Shared cookie jar**: cookies a site issues after you clear its check or log in are saved (`GET/DELETE /v1/cookiejar`)
  and loaded into later sessions and scrapes, like a normal browser profile. Opt out per call with `shareCookies: false`.
- **Plain-request engine**: `/v2/scrape` tries an honest HTTP request (`rbcrawl` user agent) before launching Chrome.
- **Batched alerts + queue**: CAPTCHAs within `NOTIFY_BATCH_SEC` become one alert. The dashboard shows "N waiting" with
  Solve next / Done → next. The live view supports tap, press-and-hold and drag (sliders) on phones.

## Saved logins (contexts)

1. Dashboard → **Saved logins → + Add** → name it (e.g. `linkedin`).
2. **Open to log in** → a live browser opens → log in by hand (you type the password, not the agent).
3. **Stop session**. Cookies and storage are saved to the context.
4. Agents start sessions with `"context": {"id": "ctx_…", "persist": true}` and are already logged in.
   Use `"persist": false` for a read-only copy (changes are thrown away; several agents can use it at once).

A context with `persist: true` can be used by one session at a time (others get HTTP 409).

## API

All endpoints need `x-api-key: KEY` (or `Authorization: Bearer KEY`, or `?apiKey=KEY`).

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/sessions` | body: `timeout` (s), `keepAlive`, `viewport {width,height}`, `context {id, persist}`, `proxy {server}`, `recordSession` (default true), `userMetadata` |
| GET | `/v1/sessions?status=RUNNING` | list |
| GET | `/v1/sessions/:id` | details incl. `connectUrl` |
| POST | `/v1/sessions/:id/stop` | end now |
| DELETE | `/v1/sessions/:id` | delete recording + logs |
| GET | `/v1/sessions/:id/logs?type=console\|network\|navigation\|system` | |
| GET | `/v1/sessions/:id/recording` | frame index `[{n,t}]` |
| GET | `/v1/sessions/:id/recording.mp4` | MP4 replay (after the session ends) |
| GET | `/v1/sessions/:id/screenshot.jpg` | latest frame of a running session |
| POST/GET/DELETE | `/v1/contexts[/:id]` | saved logins |
| WS | `/v1/connect/:id` | CDP endpoint for Playwright/Puppeteer |
| WS | `/v1/live/:id` | live view stream (used by the dashboard) |

Session lifecycle: a session ends when its timeout passes, when it is stopped, or
`DISCONNECT_GRACE_SEC` (15 s) after the last client disconnects — unless `keepAlive: true`.
Statuses: `RUNNING`, `COMPLETED`, `TIMED_OUT`, `ERROR`.

## Settings (env vars)

`API_KEY`, `PORT` (3900), `MAX_SESSIONS` (5), `DEFAULT_TIMEOUT_SEC` (1800), `MAX_TIMEOUT_SEC` (21600),
`DISCONNECT_GRACE_SEC` (15), `RETENTION_DAYS` (7), `SCREENCAST_QUALITY` (55), `MAX_LOG_LINES` (50000),
`PUBLIC_WS_BASE`, `CHROME_PATH`, `DATA_DIR`.

## Sizing

Each browser uses roughly 300–600 MB RAM and some CPU while pages load. On a 4-vCPU / 16 GB VPS that
also runs your agents, `MAX_SESSIONS=4` is a safe start. Recordings are JPEG frames written only when
the screen changes; a typical 5-minute session is a few MB.

## Layout

```
src/server.js     REST API, auth, CDP websocket proxy, live view socket, MP4 export
src/sessions.js   Chrome lifecycle, contexts, recording, logs, timeouts
src/config.js     env settings
public/index.html dashboard (single file)
examples/         Python + Node clients, AGENT_TOOL.md to paste into agent instructions
```
