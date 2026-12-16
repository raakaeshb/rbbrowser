#!/bin/bash
# Read-only: rbbrowser reachability from agent sandboxes + MCP tool exposure.
export HOME=/root XDG_RUNTIME_DIR=/run/user/0 PATH=/usr/local/bin:/usr/bin:/bin
echo "== rbbrowser IP now"; docker inspect rbbrowser --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{$v.IPAddress}}{{end}}'
echo "== sandbox containers"; docker ps -a --format '{{.Names}}\t{{.Status}}\t{{.Networks}}' | grep -i sbx | head
for c in $(docker ps --format '{{.Names}}' | grep -i sbx | head -3); do echo "-- from $c:"; for u in http://172.16.0.4:3900/health http://172.16.0.2:3900/health http://172.16.0.3:3900/health "http://$(docker inspect rbbrowser --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'):3900/health"; do docker exec $c sh -c "curl -s -m 4 -o /dev/null -w '%{http_code}' $u 2>/dev/null || wget -q -T 4 -O /dev/null $u && echo ok || echo fail" | tr '\n' ' '; echo " <- $u"; done; done
echo "== tool policy"; python3 - <<'PY'
import json
c=json.load(open('/root/.openclaw/openclaw.json'))
t=c.get('tools',{}); print('tools keys:',list(t.keys())); print('profile:',t.get('profile'),'allow:',str(t.get('allow'))[:200],'deny:',str(t.get('deny'))[:200])
print('alsoAllow has mcp/rbbrowser:',[x for x in t.get('alsoAllow',[]) if 'rbb' in x or 'mcp' in x or 'swiggy' in x][:10])
sb=c.get('agents',{}).get('defaults',{}).get('sandbox',{}); print('sandbox defaults:',json.dumps(sb)[:300])
for a in c.get('agents',{}).get('list',[]):
    print('agent',a.get('id'),'tools:',json.dumps(a.get('tools',{}))[:250],'sandbox:',json.dumps(a.get('sandbox',{}))[:150])
PY
echo "== swiggy tools usage in journal (do MCP tools reach agents?)"; journalctl --user -u openclaw-gateway --since "-3h" --no-pager 2>/dev/null | grep -iE "rbbrowser|mcp" | grep -v DEP_PLUGIN | cut -c1-230 | tail -12
grep -rn "172.16.0.4\|3900" /root/.openclaw/workspace/AGENTS.md | head -5
echo "=== done"
