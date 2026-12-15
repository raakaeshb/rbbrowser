# Browser tool (rbbrowser)

You have a real Chrome browser service at `$RBB_URL` (API key in `$RBB_API_KEY`).

- Start a browser: `POST $RBB_URL/v1/sessions` with header `x-api-key: $RBB_API_KEY`.
  Body (all optional): `{"timeout": 1800, "context": {"id": "<ctx id>", "persist": true}, "userMetadata": {"agent": "<your name>"}}`
- Connect with Playwright: `chromium.connect_over_cdp(connectUrl + "?apiKey=" + key)`; use `browser.contexts[0]`.
- Close the browser (or `POST /v1/sessions/<id>/stop`) when done. Sessions are recorded.
- Saved logins: `GET /v1/contexts` lists them by name. Use the right one for sites that need login,
  e.g. `"linkedin"`. If a site asks you to log in and no saved login exists, stop and tell the user;
  never type passwords yourself.
- Use `persist: false` when you only need to read with a saved login and must not change it.
- The helper `rbbrowser_client.py` wraps all of this: `with open_browser(context="linkedin") as page: ...`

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
