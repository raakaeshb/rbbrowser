#!/bin/bash
# Read-only: who runs Claude Code for Meera, and how.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
echo "== uid 1000:"; getent passwd 1000; id clawagents 2>&1
echo "== gateway process user:"; ps -o user,pid,cmd -C node 2>/dev/null | grep -i openclaw | cut -c1-160 | head -3
echo "== claude binary:"; which -a claude 2>&1; ls -l $(which claude 2>/dev/null) 2>&1; claude --version 2>&1 | head -1
echo "== claude auth (root):"; ls -la /root/.claude 2>&1 | head -5; timeout 20 claude auth status --text 2>&1 | sed -E 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/<email>/g' | head -5
echo "== uid1000 home .claude:"; H=$(getent passwd 1000 | cut -d: -f6); echo "$H"; ls -la "$H/.claude" 2>&1 | head -5
echo "== cliBackends config:"; python3 -c "
import json;c=json.load(open('/root/.openclaw/openclaw.json'))
d=c.get('agents',{}).get('defaults',{}); print(json.dumps({k:d.get(k) for k in ('cliBackends','model','models','agentRuntime','runtime')},indent=0)[:1500])
print('commands:',json.dumps(c.get('commands'))[:300]); print('gateway:',json.dumps(c.get('gateway'))[:300])"
echo "== workspace perms:"; ls -la /root/.openclaw/workspace /root/.openclaw/workspace/.openclaw 2>&1 | head -20
echo "== recent claude-cli launch lines:"; journalctl --user -u openclaw-gateway --since "-40 min" --no-pager | grep -iE "claude-cli|cli-backend|uid|runAs|spawn" | grep -v DEP_PLUGIN | cut -c1-300 | tail -12
echo "== docs hint"; timeout 20 openclaw config schema 2>/dev/null | python3 -c "
import json,sys
s=json.load(sys.stdin)
def f(o,p=''):
    if isinstance(o,dict):
        for k,v in o.items():
            if any(w in k.lower() for w in ('runas','uid','user','dropprivilege','sandboxuser')) and 'cli' in p.lower(): print(p+'/'+k, json.dumps(v)[:200])
            f(v,p+'/'+k)
f(s)" 2>&1 | head -10
echo "=== done"
