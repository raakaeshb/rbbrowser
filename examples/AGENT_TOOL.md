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
- Wait: `POST /v1/sessions/{id}/human/wait?timeout=900` (returns `{"resolved": true}` when he's done)
- Ask for help yourself (e.g. a login): `POST /v1/sessions/{id}/human/request` `{"reason": "Please log in to LinkedIn"}`, then wait.
- Python helper: `wait_for_human(page)` / `ask_human(page, "reason")` in `rbbrowser_client.py`.
- `/v2/scrape` marks blocked pages with `metadata.blocked` and a `warning`. Then open a session on that URL and use the steps above, or skip the site.
- If the wait times out, report it and move on. Don't loop.
