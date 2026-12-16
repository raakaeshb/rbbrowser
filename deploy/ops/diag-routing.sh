#!/bin/bash
# Read-only: Mac node capabilities/permissions, Meera's sandbox gates, exec approvals.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
q() { grep -v DEP_PLUGIN | cut -c1-260; }
echo "== mac node (json)"; timeout 40 openclaw nodes status --json 2>/dev/null | python3 -c "
import json,sys
d=json.load(sys.stdin); ns=d.get('nodes',d) if isinstance(d,dict) else d
for n in ns:
    if 'Mac' in json.dumps(n) and (n.get('connected') or n.get('status')=='connected' or True):
        print(json.dumps({k:n.get(k) for k in ('displayName','nodeId','connected','platform','version','caps','commands','permissions','remoteIp')})[:1800])
" 
echo "== main agent sandbox"; timeout 40 openclaw sandbox explain --agent main 2>&1 | q | head -14
echo "== main agent config"; python3 -c "
import json;c=json.load(open('/root/.openclaw/openclaw.json'))
for a in c['agents'].get('list',[]):
    if a.get('id')=='main': print(json.dumps({k:a.get(k) for k in ('tools','sandbox','nodes')})[:800])
print('tools.exec:',json.dumps(c.get('tools',{}).get('exec'))[:300]); print('gateway.nodes:',json.dumps(c.get('gateway',{}).get('nodes'))[:400])"
echo "== approvals on mac node"; timeout 40 openclaw approvals get --node "Rakesh’s MacBook Air" 2>&1 | q | head -20
echo "== exec policy"; timeout 40 openclaw exec-policy show 2>&1 | q | head -15
echo "=== done"
