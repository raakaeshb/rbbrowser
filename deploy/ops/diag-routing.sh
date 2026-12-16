#!/bin/bash
# Read-only: why rbbrowser MCP tools are not visible to agents.
export HOME=/root XDG_RUNTIME_DIR=/run/user/0 PATH=/usr/local/bin:/usr/bin:/bin
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
python3 - <<'PY'
import json,re
c=json.load(open('/root/.openclaw/openclaw.json'))
t=c.get('tools',{})
print('tools.sandbox:',json.dumps(t.get('sandbox'))[:1500])
aa=t.get('alsoAllow',[]); print('alsoAllow count',len(aa)); print('alsoAllow non-feishu:',[x for x in aa if not x.startswith('feishu')][:40])
for k,v in c.get('mcp',{}).items():
    if k!='servers': print('mcp.'+k,':',json.dumps(v)[:300])
for n,s in c.get('mcp',{}).get('servers',{}).items():
    print('server',n,{k:(v if k!='headers' else '…') for k,v in s.items() if k not in('env',)})
for a in c.get('agents',{}).get('list',[]):
    print('agent',a.get('id'),'tools:',json.dumps(a.get('tools',{}))[:400])
PY
echo "== MCP tool names seen in journal"; journalctl --user -u openclaw-gateway --since "-2d" --no-pager 2>/dev/null | grep -oE "(swiggy_food|swiggy_im|finmodel|rbbrowser)__[a-z_]+" | sort | uniq -c | head
echo "== openclaw mcp help"; timeout 30 openclaw mcp --help 2>&1 | grep -v DEP_PLUGIN | head -30
echo "=== done"
