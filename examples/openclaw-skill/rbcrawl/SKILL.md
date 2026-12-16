---
name: rbcrawl
description: Watch web pages for changes, remember and search notes by meaning, make PDF/Word reports with charts, search the web, read documents (PDF, Word, Excel, PowerPoint, scans), turn web pages into clean markdown, list a site's pages, crawl a whole site, or pull structured data from pages, using our self-hosted Firecrawl-compatible service (rbbrowser). Use whenever you need the content of a web page or website.
---

# rbcrawl: web pages → clean data

> **Use the `rbbrowser__*` tools** (`rbbrowser__web_search`, `rbbrowser__web_scrape`, `rbbrowser__browser_open`, `rbbrowser__memory_search`,
> `rbbrowser__memory_save`, `rbbrowser__doc_parse`, `rbbrowser__monitor_add`, `rbbrowser__report_render`, `rbbrowser__token_usage`, …).
> They do everything below without code, address or key. Always pass `agent: "<your name>"`. Page maps number every button/field:
> `rbbrowser__browser_click(ref=12)`. The HTTP API below is only for scripts, at `http://172.16.0.3:3900`; that address can change when
> rbbrowser restarts. Never write the API key into a file, note or memory.

Our own Firecrawl-compatible service runs on the server. It loads pages in real Chrome (JavaScript works),
strips menus/ads/footers, and returns clean markdown.

- Base URL: `$RBB_URL` (default `http://172.16.0.3:3900`; from the server itself `http://127.0.0.1:3900`)
- Auth header: `Authorization: Bearer $RBB_API_KEY`
- Python: `pip install firecrawl-py`, then `Firecrawl(api_key=KEY, api_url=RBB_URL)`. The official SDK works unchanged.

## Save tokens: always ask for less

Every character you fetch goes into your context and costs tokens on every later turn.
- Add `"maxChars": 8000` (or less) to scrape/parse/crawl `scrapeOptions` unless you truly need everything.
- Add `"query": "what you are looking for"` and you get back only the matching sections (tables kept), e.g.
  `{"url": "...annual-report.pdf", "query": "settlement fails reconciliation breaks", "maxChars": 4000}`.
  `metadata.totalChars` / `returnedChars` tell you how much was left out; ask again without `query` only if needed.
- Search with `scrapeOptions` automatically focuses each page on your search words (4,000 characters each).
- Save long results to a file in your workspace and keep only a short summary in the conversation.

## Pick the right tool

| Need | Call |
|---|---|
| Search the web | `POST /v2/search` `{"query": "...", "limit": 5}`; news: `"sources": ["news"]`; recent only: `"tbs": "qdr:w"` (d/w/m/y); add `"scrapeOptions": {"formats": ["markdown"]}` to also read each result |
| Read a PDF/Word/Excel/PowerPoint/scan by URL | `POST /v2/parse` `{"url": "https://.../report.pdf"}` → `data.markdown` (tables kept). `/v2/scrape` on a `.pdf` URL does the same |
| Read a file Rakesh sent you (anything under `/workspace/media/`) | `POST /v2/parse` `{"path": "/workspace/media/inbound/.../file.pdf"}`: rbbrowser reads it directly, even if your sandbox can't (no chmod needed) |
| Read another local file | `POST /v2/parse` `{"file": "<base64>", "filename": "statement.pdf"}` (max ~40 MB) |
| Content of one page | `POST /v2/scrape` `{"url": "...", "formats": ["markdown"]}` |
| Page + its links / a screenshot | `"formats": ["markdown", "links", {"type": "screenshot", "fullPage": true}]` |
| Whole page incl. menus | add `"onlyMainContent": false` |
| Wait for slow JS | add `"waitFor": 3000` (ms) |
| Only part of a page | `"includeTags": ["table", ".price"]` or `"excludeTags": [".ads"]` |
| List all URLs on a site | `POST /v2/map` `{"url": "...", "search": "careers", "limit": 200}` |
| Many pages of a site | `POST /v2/crawl` `{"url": "...", "limit": 50, "includePaths": ["^/blog/"]}` → poll `GET /v2/crawl/{id}` until `status` is `completed` (follow `next` if present) |
| Structured fields (needs LLM configured) | `POST /v2/scrape` with `{"type":"json","prompt":"...","schema":{...}}`, or `POST /v2/extract` `{"urls": [...], "prompt": "...", "schema": {...}}` → poll `GET /v2/extract/{id}` |
| What's enabled | `GET /v2/status` |

## Python examples

```python
import os
from firecrawl import Firecrawl
fc = Firecrawl(api_key=os.environ["RBB_API_KEY"], api_url=os.environ.get("RBB_URL", "http://172.16.0.3:3900"))

results = fc.search("T+1 settlement India", limit=5).web       # [{url, title, description}]
page = fc.scrape("https://example.com/article", formats=["markdown"])
print(page.metadata.title, page.markdown[:500])

urls = fc.map("https://example.com", search="pricing").links          # [{url, title}]
job = fc.crawl("https://example.com/docs", limit=30, poll_interval=2)  # waits until done
for d in job.data: print(d.metadata.url, len(d.markdown))
```

## Python for documents

```python
import base64, requests, os
H = {"Authorization": "Bearer " + os.environ["RBB_API_KEY"]}
URL = os.environ.get("RBB_URL", "http://172.16.0.3:3900")
doc = requests.post(f"{URL}/v2/parse", headers=H, json={"url": "https://example.com/annual-report.pdf"}, timeout=1000).json()
with open("statement.pdf", "rb") as f:
    doc = requests.post(f"{URL}/v2/parse", headers=H, timeout=1000,
                        json={"file": base64.b64encode(f.read()).decode(), "filename": "statement.pdf"}).json()
print(doc["data"]["markdown"][:1000])
```

Big PDFs take time (roughly 1–3 s per page on our CPU). Parse one document at a time.

## Rules

- Start with `map` + a few `scrape`s; only `crawl` when you really need many pages. Keep `limit` low (≤ 50) unless told otherwise.
- The service obeys robots.txt for crawls. Blocked URLs are listed at `GET /v2/crawl/{id}/errors`. Don't try to get around them.
- If a page is blocked by a CAPTCHA/bot check, follow the section below. Never try to bypass it.
- Prefer official APIs/MCP servers when a service has one (e.g. Swiggy, Gmail).
- Never send the API key anywhere except this service. Never put it in shared notes or Drive.
- Search results are only leads: open the pages (scrape) before relying on facts. If `warning` lists engines that didn't answer, results may be thinner; try other wording rather than hammering.
- `json`/`summary`/`extract` return HTTP 501 until an LLM is configured on the server. Then just use plain `markdown` and read it yourself.
- For clicking, logging in or step-by-step browsing, use the rbbrowser sessions API (`/v1/sessions`) instead. See AGENT_TOOL.md.

## When a site shows a CAPTCHA or "verify you're human"

Never try to solve or bypass it. rbbrowser detects it, pauses, and sends Rakesh a push notification.
He solves it from his phone in the dashboard and taps Done. Then you continue.

- Check: `GET /v1/sessions/{id}/human` → `{"needed": true, "reason": "..."}`
- Wait: `POST /v1/sessions/{id}/human/wait?timeout=3600` (returns `{"resolved": true}` when he's done)
- Ask for help yourself (e.g. a login): `POST /v1/sessions/{id}/human/request` `{"reason": "Please log in to LinkedIn"}`, then wait.
- Python helper: `wait_for_human(page)` / `ask_human(page, "reason")` in `rbbrowser_client.py`.
- `/v2/scrape` marks blocked pages with `metadata.blocked` and a `warning`. Then open a session on that URL and use the steps above, or skip the site.
- If the wait times out (1 hour), report it and move on. Don't loop.

## Fewer CAPTCHAs: how to browse

1. **Official API or connector first** (e.g. Swiggy MCP, Gmail). They never show CAPTCHAs.
2. **Then rbcrawl `/v2/scrape`.** It now reads pages with a plain request first (honest `rbcrawl` user agent, no browser),
   which most bot checks ignore, and only falls back to the browser when a page needs JavaScript.
   `metadata.engine` tells you which was used. Force with `"engine": "fetch"` or `"engine": "browser"`.
3. **Browser session last**, for clicking, typing or logins.

**Cookies are shared.** When Rakesh clears a check or logs in on a site, the cookies that site issues are saved and given
to every later session and scrape, so the same site usually doesn't ask again for hours. Leave this on.
Opt out with `"shareCookies": false` only for throwaway or privacy-sensitive browsing.

**Don't block on a CAPTCHA.** Call `ask_human(page, "reason")`, then work on something else and come back with
`wait_for_human(page, timeout=3600)`. Blocked sessions are parked for up to 1 hour, and several CAPTCHAs are
sent to Rakesh as one alert, which he clears in a row. Never retry a blocked site in a loop.

## Known sources from our server (tested Dec 2026)

| Need | Use | Avoid (blocks our server at network level, no CAPTCHA to solve) |
|---|---|---|
| Indian stock quotes / charts | Yahoo Finance JSON `https://query1.finance.yahoo.com/v8/finance/chart/INFY.NS?range=1mo&interval=1d`, Google Finance `https://www.google.com/finance/quote/INFY:NSE`, Screener `https://www.screener.in/company/INFY/` | nseindia.com (incl. /api and nsearchives), api.bseindia.com |
| Index levels, market news | thehindubusinessline.com/markets, economictimes.indiatimes.com/markets, moneycontrol.com news | |
| Regulators | sebi.gov.in (plain read works), rbi.org.in (needs browser) | |
| Flights | Google Flights (browser) `https://www.google.com/travel/flights?q=flights from HYD to BOM on 2027-01-10` | makemytrip.com, ixigo.com |

If a site drops the connection (`ERR_HTTP2_PROTOCOL_ERROR`) or returns "Access Denied"/403/429, it is blocking our server outright:
there is no CAPTCHA for Rakesh to solve. Switch to a source from this table instead of retrying.

Files Rakesh sends you can contain personal details: keep extracted text in your workspace only, never in shared notes, Drive or public links.

## Watch pages for changes (`/v2/monitors`)

Register a page once; the server checks it on a schedule and alerts Rakesh (ntfy) when it changes. No tokens are spent until something changes.

```
POST /v2/monitors {"name": "SEBI circulars", "url": "https://www.sebi.gov.in/...", "agent": "<you>",
                   "intervalMin": 60, "keywords": ["settlement", "margin"], "query": "circulars list"}
POST /v2/monitors {"name": "INFY below 1100", "agent": "<you>", "intervalMin": 30,
                   "url": "https://query1.finance.yahoo.com/v8/finance/chart/INFY.NS?range=1d&interval=1d",
                   "number": {"label": "INFY", "path": "chart.result.0.meta.regularMarketPrice", "below": 1100}}
```
- `keywords`: alert only when new lines mention them. `number`: alert when the value crosses `below`/`above` (or on any change if no threshold).
  For prices use the Yahoo JSON feed with `path` (tested); `label` (first number after a word) or `pattern` (regex) work on normal pages.
- `query`: watch only the part of the page about this. `ignore`: regex for noisy lines (times, view counts).
- What changed: `GET /v2/monitors/changes?since=<ms>&agent=<you>`. Manage with `GET/PATCH/DELETE /v2/monitors/{id}`; `POST /v2/monitors/{id}/check` checks now.
- Minimum interval is 15 minutes. Don't create duplicates: `GET /v2/monitors?agent=<you>` first. Use sources from the "Known sources" table.

## Long-term memory (`/v2/memory`)

Save anything worth keeping and search it by meaning later, instead of loading big files into every call.
```
POST /v2/memory {"text": "...", "title": "...", "agent": "<you>", "tags": ["settlement"]}       # shared with all agents
POST /v2/memory {"text": "...", "agent": "<you>", "private": true}                             # only you
POST /v2/memory {"url": "https://...", "agent": "<you>"}   or   {"path": "/workspace/media/...pdf", ...}
POST /v2/memory/search {"query": "what did we find about T+1 fails?", "agent": "<you>", "limit": 5}
```
- Search returns the best matching snippets (shared + your private ones) with `score`, `title`, `source`, `docId`.
- `GET /v2/memory?agent=<you>` lists, `GET /v2/memory/{docId}` reads all of it, `DELETE /v2/memory/{docId}` forgets.
- Identical text is stored once. Before answering from memory, check `createdAt`: facts may be stale.
- Personal details from files Rakesh sends: save them with `"private": true` only.

## Reports and documents (`/v2/render`)

Turn markdown into a polished PDF (default), Word (`docx`), PNG or HTML, with an rbclaw letterhead, tables and charts.
```
POST /v2/render {"markdown": "## Summary\n...", "title": "Settlement Review", "subtitle": "FY26 H1",
                 "author": "Valmiki", "format": "pdf"}
→ {"path": "/workspace/reports/Settlement-Review-2026-12-16-ab12.pdf", "pages": 2, ...}
```
Charts: a fenced block with language `chart` and JSON:
````
```chart
{"type": "bar", "title": "Breaks per month", "labels": ["Jul","Aug"], "series": [{"name": "FY26", "values": [30, 26]}], "caption": "Source: ..."}
```
````
Types: `bar`, `line`, `pie`, `doughnut` (+ `"horizontal": true`, `"yLabel"`, `"beginAtZero": false`), or a full Chart.js config.
Options: `"landscape": true`, `"letterhead": false`, `"filename"`, `"inline": true` (also returns base64). Send the file at `path` to Rakesh.
