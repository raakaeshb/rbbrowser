---
name: rbcrawl
description: Turn web pages into clean markdown, list a site's pages, crawl a whole site, or pull structured data from pages, using our self-hosted Firecrawl-compatible service (rbbrowser). Use whenever you need the content of a web page or website.
---

# rbcrawl: web pages → clean data

Our own Firecrawl-compatible service runs on the server. It loads pages in real Chrome (JavaScript works),
strips menus/ads/footers, and returns clean markdown.

- Base URL: `$RBB_URL` (default `http://172.16.0.4:3900`; from the server itself `http://127.0.0.1:3900`)
- Auth header: `Authorization: Bearer $RBB_API_KEY`
- Python: `pip install firecrawl-py`, then `Firecrawl(api_key=KEY, api_url=RBB_URL)`. The official SDK works unchanged.

## Pick the right tool

| Need | Call |
|---|---|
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
fc = Firecrawl(api_key=os.environ["RBB_API_KEY"], api_url=os.environ.get("RBB_URL", "http://172.16.0.4:3900"))

page = fc.scrape("https://example.com/article", formats=["markdown"])
print(page.metadata.title, page.markdown[:500])

urls = fc.map("https://example.com", search="pricing").links          # [{url, title}]
job = fc.crawl("https://example.com/docs", limit=30, poll_interval=2)  # waits until done
for d in job.data: print(d.metadata.url, len(d.markdown))
```

## Rules

- Start with `map` + a few `scrape`s; only `crawl` when you really need many pages. Keep `limit` low (≤ 50) unless told otherwise.
- The service obeys robots.txt for crawls. Blocked URLs are listed at `GET /v2/crawl/{id}/errors`. Don't try to get around them.
- If a page is blocked by a CAPTCHA/bot check, follow the section below. Never try to bypass it.
- Prefer official APIs/MCP servers when a service has one (e.g. Swiggy, Gmail).
- Never send the API key anywhere except this service. Never put it in shared notes or Drive.
- `json`/`summary`/`extract` return HTTP 501 until an LLM is configured on the server. Then just use plain `markdown` and read it yourself.
- For clicking, logging in or step-by-step browsing, use the rbbrowser sessions API (`/v1/sessions`) instead. See AGENT_TOOL.md.

## When a site shows a CAPTCHA or "verify you're human"

Never try to solve or bypass it. rbbrowser detects it, pauses, and sends Rakesh a push notification.
He solves it from his phone in the dashboard and taps Done. Then you continue.

- Check: `GET /v1/sessions/{id}/human` → `{"needed": true, "reason": "..."}`
- Wait: `POST /v1/sessions/{id}/human/wait?timeout=900` (returns `{"resolved": true}` when he's done)
- Ask for help yourself (e.g. a login): `POST /v1/sessions/{id}/human/request` `{"reason": "Please log in to LinkedIn"}`, then wait.
- Python helper: `wait_for_human(page)` / `ask_human(page, "reason")` in `rbbrowser_client.py`.
- `/v2/scrape` marks blocked pages with `metadata.blocked` and a `warning`. Then open a session on that URL and use the steps above, or skip the site.
- If the wait times out, report it and move on. Don't loop.
