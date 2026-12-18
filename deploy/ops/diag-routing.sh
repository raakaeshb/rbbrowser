#!/bin/bash
# Read-only health check after fresh OpenClaw install. Changes nothing.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; . /root/.openclaw/.env 2>/dev/null; set +a
m() { grep -v DEP_PLUGIN | sed -E 's/(sk-[A-Za-z0-9]{2,6}-?)[A-Za-z0-9_-]{8,}/\1…/g; s/([0-9]{8,10}:)[A-Za-z0-9_-]{20,}/\1…/g; s/(Bearer |rbb_|fc-|AIza)[A-Za-z0-9._-]{6,}/\1…/g' | cut -c1-230; }
echo "== version/service"; openclaw --version 2>&1 | m | head -1
systemctl --user list-units 'openclaw*' --all --no-pager 2>/dev/null | m | head -6
systemctl --user show openclaw-gateway -p ActiveState -p ActiveEnterTimestamp -p NRestarts 2>/dev/null
ls -la --time-style=+%F_%T /root/.openclaw 2>/dev/null | head -30 | m
echo "== status"; timeout 60 openclaw status 2>&1 | m | head -40
echo "== config summary"; python3 - <<'PY' 2>&1 | head -60
import json
c=json.load(open('/root/.openclaw/openclaw.json'))
print('top keys:',list(c.keys()))
ag=c.get('agents',{}); print('agents.defaults.model:',json.dumps(ag.get('defaults',{}).get('model'))[:200])
print('sandbox:',json.dumps(ag.get('defaults',{}).get('sandbox',{}))[:200])
ents=ag.get('entries') or {}; lst=ag.get('list') or []
print('agent entries:',list(ents.keys()) if isinstance(ents,dict) else ents, [a.get('id') for a in lst])
for k,v in (ents.items() if isinstance(ents,dict) else []): print('  ',k, json.dumps({x:v.get(x) for x in ('name','model','workspace','sandbox','tools') if x in v})[:300])
t=c.get('tools',{}); print('tools:',json.dumps({k:v for k,v in t.items() if k!='alsoAllow'})[:300],'alsoAllow:',t.get('alsoAllow'))
print('models.providers:',list(c.get('models',{}).get('providers',{}).keys()))
orp=c.get('models',{}).get('providers',{}).get('openrouter'); print('openrouter baseUrl:', orp and orp.get('baseUrl'))
print('mcp servers:',list(c.get('mcp',{}).get('servers',{}).keys()))
ch=c.get('channels',{}); print('channels:',{k:(v.get('enabled',True) if isinstance(v,dict) else v) for k,v in ch.items()})
tg=ch.get('telegram',{}); print('telegram dmPolicy/allowFrom:',tg.get('dmPolicy'),tg.get('allowFrom'),'groupPolicy:',tg.get('groupPolicy'))
g=c.get('gateway',{}); print('gateway bind/port/auth.mode:',g.get('bind'),g.get('port'),(g.get('auth') or {}).get('mode'))
print('plugins on:',[k for k,v in c.get('plugins',{}).get('entries',{}).items() if isinstance(v,dict) and v.get('enabled',True)])
PY
echo "== workspace skills"; ls /root/.openclaw/workspace/skills 2>/dev/null | tr '\n' ' '; echo
ls -d /root/.openclaw/workspace* 2>/dev/null
echo "== sandbox explain main"; timeout 40 openclaw sandbox explain --agent main 2>&1 | m | grep -iE "mode|allow \(|runtime" | head -5
echo "== mcp"; timeout 40 openclaw mcp list 2>&1 | m | head -10
echo "== nodes"; timeout 40 openclaw nodes status 2>&1 | m | grep -oE "Known: [0-9]+ · Paired: [0-9]+ · Connected: [0-9]+"
echo "== channels status"; timeout 60 openclaw channels status 2>&1 | m | head -15
echo "== rbbrowser containers"; docker ps --format '{{.Names}}\t{{.Status}}' | grep -iE "rbb|sbx|finmodel" | head -12
curl -s -m 5 http://127.0.0.1:3900/health; echo
echo "== recent errors (30 min)"; journalctl --user -u openclaw-gateway --since "-30 min" --no-pager 2>/dev/null | grep -iE "error|fail|denied|refused" | grep -v DEP_PLUGIN | m | tail -10
echo "=== done"
