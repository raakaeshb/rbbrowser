#!/usr/bin/env python3
# Skills & tools upgrade (2026-12-16). Backs up first; prints undo command. Run as root on the host.
import os, sys, json, shutil, hashlib, subprocess, tarfile, time, glob, re
TS = time.strftime('%Y%m%d-%H%M%S')
OC = '/root/.openclaw'; W = f'{OC}/workspace'; C = f'{OC}/workspace-claude'; K = f'{OC}/workspace-chanakya'
INTEG = '/opt/krishna/integrity'
BK = f'/root/skills-upgrade-backup-{TS}.tgz'
RBKEY = os.environ.get('RBKEY', '')
def sh(cmd, **kw): return subprocess.run(cmd, shell=True, text=True, capture_output=True, **kw)
def sha(p): return hashlib.sha256(open(p, 'rb').read()).hexdigest()
def chown(p): sh(f'chown -R clawagents:clawagents "{p}"')

with tarfile.open(BK, 'w:gz') as t:
    for p in [f'{W}/skills', f'{C}/skills', f'{K}/skills', INTEG, f'{OC}/openclaw.json']:
        t.add(p)
print('backup:', BK)
print('undo: tar -xzf', BK, '-C /  (then: systemctl --user restart openclaw-gateway)')

def drift(agent, ws):
    m = json.load(open(f'{INTEG}/{agent}/manifest.json'))
    bad = [r for r, h in m.items() if os.path.isfile(f'{ws}/{r}') and sha(f'{ws}/{r}') != h]
    return bad
pre = {'main': drift('main', W), 'claude': drift('claude', C)}
print('integrity drift before (not touched by me):', {k: v for k, v in pre.items()})

# ---------- skill text edits (main workspace) ----------
def after_frontmatter(path, block, marker):
    s = open(path, encoding='utf-8').read()
    if marker in s: print('  already has', marker, '->', path); return False
    lines = s.split('\n')
    if lines and lines[0].strip() == '---':
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == '---'), None)
        if end is not None:
            lines[end + 1:end + 1] = ['', block.rstrip(), '']
            open(path, 'w', encoding='utf-8').write('\n'.join(lines)); return True
    open(path, 'w', encoding='utf-8').write(block.rstrip() + '\n\n' + s); return True

M = 'rbbrowser-2026-12-16'
BLOCKS = {
'reach-browser': f"""## rbbrowser: preferred browser <!-- {M} -->
For site work use the `rbbrowser` MCP tools first: `browser_open` returns a page map with numbered elements; act with `browser_click` / `browser_type` / `browser_select` by number, and take a fresh map after the page changes. Always pass `agent: "<your name>"`.
- Logins: use `saved_login` if one exists; otherwise call `ask_human` so Rakesh logs in himself in the live view.
- CAPTCHA, password, OTP, card number or UPI PIN: call `ask_human`. Never type them.
- Stage up to the final button. Never buy, pay, submit, post or send without Rakesh's explicit yes.
- Finish with `browser_close`. Sessions are recorded on the rbbrowser dashboard, which counts as evidence.
- The profile rules below still apply when you use the built-in browser tool.""",
'order-online': f"""## rbbrowser for shopping sites <!-- {M} -->
Prefer the `rbbrowser` MCP tools (`browser_open` with `saved_login`, numbered page map, `ask_human`) over the built-in browser. Pass `agent: "<your name>"`.
- Use the official Swiggy/Zomato bridges where they exist; use rbbrowser for Amazon, Flipkart and other sites.
- Logins, OTPs, CAPTCHAs, card or UPI details: `ask_human`. Never type them.
- Build the cart and stop before checkout. Rakesh places the order himself or gives an explicit yes.
- Sites that block server browsers (MakeMyTrip, ixigo, NSE, BSE) will fail; say so instead of retrying.""",
'pdf-intake-ocr': f"""## First try: doc_parse <!-- {M} -->
For PDFs, Word, Excel, PowerPoint and scans, call the `rbbrowser` `doc_parse` tool first, with `path` (the file's path under workspace/media/...) or `url`; add `query` to get only the part you need. Use the steps below only if doc_parse returns no text or misses pages. Personal documents: keep the extracted text in the workspace; never upload or share it.""",
'reach-watchers': f"""## Page and price watches: monitor_add <!-- {M} -->
To watch a web page, price or number, use the `rbbrowser` `monitor_add` tool (`url`, `interval_minutes`, `keywords`, or `number_path` with `below`/`above` for JSON price feeds) instead of writing a cron script. Rakesh gets a phone alert when it changes; `monitor_changes` lists recent changes. Keep RSS and Telegram thread watchers as described below.""",
'reach-intents': f"""## Web conditions: monitor_add <!-- {M} -->
If the condition is about a web page or a price crossing a level ("tell me when X drops below Y"), arm it with the `rbbrowser` `monitor_add` tool using `below`/`above`; it alerts once on the crossing. Use the patterns below for other conditions.""",
'deep-research': f"""## rbbrowser tools <!-- {M} -->
Start with `memory_search` so you don't redo research we already have. Search with `web_search` (`news: true` for recent items), read sources with `web_scrape` (use `query` to pull only the relevant part, which saves tokens) and `doc_parse` for PDFs. Save the final dated findings with `memory_save`. The rules below still apply.""",
'token-cost-meter': f"""## Source of truth: token_usage <!-- {M} -->
Call the `rbbrowser` `token_usage` tool (`days: N`) for real OpenRouter costs from the token gateway: today, by model, by day and cache rate. Report these numbers, not estimates. Costs are per model, not per agent, because all agents share one OpenRouter route. Kimi, Google and other non-OpenRouter providers are not included.""",
'report-builder': f"""## Rendering <!-- {M} -->
For the finished file use the `rbbrowser` `report_render` tool (markdown with tables and ```chart JSON blocks, output PDF/DOCX/PNG) and send Rakesh the path it returns. The structure and hard rules below still apply.""",
'delegation-workflow': f"""> **Roster update (2026-12-16, from Rakesh):** Kabir and Sahadev are decommissioned. Do not spawn or message them. Research, code and data extraction go to Valmiki. Quick lookups and triage: Meera does them herself. Strategy and critique go to Chanakya. Wherever this skill names Kabir or Sahadev below, apply this mapping. <!-- {M} -->""",
}
changed_main = []
for name, block in BLOCKS.items():
    p = f'{W}/skills/{name}/SKILL.md'
    if not os.path.isfile(p): print('  MISSING', p); continue
    if after_frontmatter(p, block, M): changed_main.append(f'skills/{name}/SKILL.md'); print('  updated', name)
# descriptions / house-style names
p = f'{W}/skills/delegation-workflow/SKILL.md'; s = open(p).read()
s2 = s.replace('(Kabir/Valmiki/Sahadev/Chanakya)', '(Valmiki/Chanakya)')
if s2 != s: open(p, 'w').write(s2)
p = f'{W}/skills/house-style/SKILL.md'; s = open(p).read()
s2 = s.replace('One house voice across Meera, Kabir, Valmiki.', 'One house voice across Meera, Valmiki and Chanakya.') \
      .replace('Kabir: clipped desk-reporter. ', '').replace('Kabir signs "Kabir, desk of Meera", ', '')
if s2 != s: open(p, 'w').write(s2); changed_main.append('skills/house-style/SKILL.md'); print('  updated house-style')

# ---------- rbcrawl skill ----------
r = sh("curl -fsSL -m 30 https://codeload.github.com/raakaeshb/rbbrowser/tar.gz/main | tar -xzO --wildcards '*/examples/openclaw-skill/rbcrawl/SKILL.md'")
rb = r.stdout if r.returncode == 0 and r.stdout.startswith('---') else ''
if not rb: print('  rbcrawl download FAILED:', r.stderr[:200])
installed = []
for ws in [W, C, K]:
    if rb:
        d = f'{ws}/skills/rbcrawl'; os.makedirs(d, exist_ok=True); open(f'{d}/SKILL.md', 'w').write(rb); chown(d); installed.append(ws)
print('  rbcrawl installed in:', [os.path.basename(x) for x in installed])
if rb: changed_main.append('skills/rbcrawl/SKILL.md')

# ---------- Claude workspace: replace links with real copies ----------
fixed = []
for e in sorted(os.listdir(f'{C}/skills')):
    p = f'{C}/skills/{e}'
    if os.path.islink(p):
        tgt = os.path.realpath(p)
        if not re.fullmatch(r'[A-Za-z0-9._-]+', e) or not os.path.exists(tgt):
            os.unlink(p); print('  removed junk link', repr(e)); continue
        os.unlink(p); shutil.copytree(tgt, p, symlinks=False); fixed.append(e)
    elif os.path.isdir(p):
        for root, dirs, files in os.walk(p):
            for f in files:
                fp = os.path.join(root, f)
                if os.path.islink(fp):
                    tgt = os.path.realpath(fp); os.unlink(fp); shutil.copy2(tgt, fp); fixed.append(f'{e}/{f}')
    # rbcrawl copy written above is a real file already
chown(f'{C}/skills')
print('  claude workspace: made real copies of', len(fixed), 'linked skills/files')

# ---------- sauda-khata header ----------
p = f'{K}/skills/sauda-khata/SKILL.md'; s = open(p, encoding='utf-8').read()
if not s.startswith('---'):
    lines = s.split('\n'); i = next(n for n, l in enumerate(lines) if l.strip() == '---')
    j = next(n for n in range(i + 1, len(lines)) if lines[n].strip() == '---')
    pre_lines = [l for l in lines[:i] if l.strip()]
    new = lines[i:j + 1] + [''] + pre_lines + [''] + lines[j + 1:]
    open(p, 'w', encoding='utf-8').write('\n'.join(new)); print('  sauda-khata: header moved to top')
chown(p)

# ---------- integrity copies: only files I changed ----------
def sync(agent, ws, rels):
    mp = f'{INTEG}/{agent}/manifest.json'; m = json.load(open(mp)); n = 0
    for rel in rels:
        src = f'{ws}/{rel}'
        if not os.path.isfile(src): continue
        if rel in m or rel.startswith('skills/rbcrawl/'):
            dst = f'{INTEG}/{agent}/files/{rel}'; os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst); m[rel] = sha(src); n += 1
    tmp = mp + '.tmp'; json.dump(m, open(tmp, 'w'), indent=2); os.replace(tmp, mp)
    return n
claude_rels = [r for r in json.load(open(f'{INTEG}/claude/manifest.json')) if r.startswith('skills/')] + ['skills/rbcrawl/SKILL.md']
print('  integrity synced: main', sync('main', W, changed_main), 'files; claude', sync('claude', C, claude_rels), 'files')
post = {'main': drift('main', W), 'claude': drift('claude', C)}
print('integrity drift after:', post)

# ---------- Firecrawl plugin -> rbbrowser ----------
if RBKEY:
    val = json.dumps({'webSearch': {'apiKey': RBKEY, 'baseUrl': 'http://127.0.0.1:3900'}, 'webFetch': {'apiKey': RBKEY, 'baseUrl': 'http://127.0.0.1:3900'}})
    env = dict(os.environ, HOME='/root', XDG_RUNTIME_DIR='/run/user/0')
    r = subprocess.run(['openclaw', 'config', 'set', 'plugins.entries.firecrawl.config', val, '--strict-json', '--merge'], text=True, capture_output=True, env=env)
    print('  firecrawl:', ' '.join((r.stdout + r.stderr).replace(RBKEY, '***').split('\n')[-3:]))
    t = sh(f"curl -s -m 60 -X POST http://127.0.0.1:3900/v2/search -H 'authorization: Bearer {RBKEY}' -H 'content-type: application/json' -d '{{\"query\":\"RBI repo rate\",\"limit\":2}}'")
    try: print('  rbbrowser /v2/search test:', len(json.loads(t.stdout)['data']['web']), 'results')
    except Exception as e: print('  rbbrowser search test failed:', t.stdout[:200])
print('=== apply done')
