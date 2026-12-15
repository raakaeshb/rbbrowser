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
