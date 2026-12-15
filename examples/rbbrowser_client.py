"""Tiny Python client for rbbrowser. Copy into an agent's workspace.

    pip install playwright requests
    export RBB_URL=http://rbbrowser:3900  RBB_API_KEY=...

Usage:
    from rbbrowser_client import open_browser
    with open_browser(context="linkedin") as page:
        page.goto("https://www.linkedin.com/feed/")
        print(page.title())
"""
import os
from contextlib import contextmanager

import requests
from playwright.sync_api import sync_playwright

BASE = os.environ.get("RBB_URL", "http://localhost:3900")
KEY = os.environ["RBB_API_KEY"]
H = {"x-api-key": KEY}


def api(method, path, **kw):
    r = requests.request(method, BASE + "/v1" + path, headers=H, timeout=60, **kw)
    r.raise_for_status()
    return r.json()


def context_id(name):
    """Find a saved login by name (create it if missing)."""
    for c in api("GET", "/contexts"):
        if c["name"] == name:
            return c["id"]
    return api("POST", "/contexts", json={"name": name})["id"]


@contextmanager
def open_browser(context=None, save_login=True, agent=None, timeout=1800, share_cookies=True):
    body = {"timeout": timeout, "shareCookies": share_cookies, "userMetadata": {"agent": agent or os.environ.get("AGENT_NAME", "agent")}}
    if context:
        body["context"] = {"id": context_id(context), "persist": save_login}
    s = api("POST", "/sessions", json=body)
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(s["connectUrl"] + "?apiKey=" + KEY)
        ctx = browser.contexts[0]
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.rbb_session_id = s["id"]
        try:
            yield page
        finally:
            try:
                api("POST", f"/sessions/{s['id']}/stop")
            except Exception:
                pass
            print(f"[rbbrowser] replay: {BASE}/#{s['id']}")


def ask_human(page, reason):
    """Ask Rakesh for help (e.g. a login you must not do yourself). Sends him a push notification."""
    return api("POST", f"/sessions/{page.rbb_session_id}/human/request", json={"reason": reason})


def wait_for_human(page, timeout=3600):
    """If rbbrowser detected a CAPTCHA/bot check (or you called ask_human), wait until Rakesh
    solves it in the dashboard and taps Done. Returns True if resolved, False on timeout."""
    sid = page.rbb_session_id
    status = api("GET", f"/sessions/{sid}/human")
    if not status.get("needed"):
        return True
    print(f"[rbbrowser] waiting for human: {status.get('reason')} (session {sid})")
    r = requests.post(f"{BASE}/v1/sessions/{sid}/human/wait", params={"timeout": timeout}, headers=H, timeout=timeout + 60)
    r.raise_for_status()
    return bool(r.json().get("resolved"))


if __name__ == "__main__":
    with open_browser() as page:
        page.goto("https://example.com")
        print(page.title())
