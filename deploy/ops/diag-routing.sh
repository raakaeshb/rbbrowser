#!/bin/bash
# Read-only discovery: CLI shapes for approvals, per-agent sandbox tools, tool names used with the Mac.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
q() { grep -v DEP_PLUGIN | cut -c1-200; }
echo "== approvals help"; timeout 30 openclaw approvals --help 2>&1 | q | sed -n '1,30p'
echo "== approvals set help"; timeout 30 openclaw approvals set --help 2>&1 | q | sed -n '1,30p'
echo "== allowlist add help"; timeout 30 openclaw approvals allowlist add --help 2>&1 | q | sed -n '1,25p'
echo "== node approvals json"; timeout 40 openclaw approvals get --node d7a7a8b39af099e2b22d4e393a224736213e2392cb8d239382b16d694cfb0e2c --json 2>&1 | q | head -40
echo "== tool names (gemini-web-mac / mac-browser)"; grep -nE "nodes|node\.invoke|computer|system\.run|browser" /root/.openclaw/workspace/skills/gemini-web-mac/SKILL.md | head -15; head -15 /root/.openclaw/bin/mac-browser.sh
echo "== sandbox explain main json tools"; timeout 40 openclaw sandbox explain --agent main --json 2>/dev/null | python3 -c "import json,sys;d=json.load(sys.stdin);print(json.dumps(d.get('tools') or d.get('toolPolicy') or {k:v for k,v in d.items() if 'tool' in k.lower()})[:1500])"
echo "== agents list index"; python3 -c "import json;c=json.load(open('/root/.openclaw/openclaw.json'));print([ (i,a.get('id')) for i,a in enumerate(c['agents'].get('list',[]))])"
echo "== schema agent tools.sandbox"; timeout 30 openclaw config schema 2>/dev/null | python3 -c "
import json,sys
s=json.load(sys.stdin)
def find(o,path=''):
    if isinstance(o,dict):
        for k,v in o.items():
            p=path+'/'+k
            if k in('computer','nodes') and 'tools' in path: print(p, json.dumps(v)[:300])
            find(v,p)
find(s)" 2>&1 | head -12
echo "=== done"
