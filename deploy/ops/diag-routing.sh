#!/bin/bash
# Read-only: pending device and node pairing requests.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
echo "== devices (json, pending only)"; timeout 40 openclaw devices list --json 2>/dev/null | python3 -c "
import json,sys
d=json.load(sys.stdin); p=d.get('pending') or d.get('requests') or []
print('pending:',len(p))
for r in p: print(json.dumps({k:r.get(k) for k in ('requestId','deviceId','displayName','clientId','clientMode','platform','role','roles','scopes','remoteIp','ts','createdAtMs','isRepair')})[:600])
" || timeout 40 openclaw devices list 2>&1 | grep -iA12 pending | head -30
echo "== nodes pending"; timeout 40 openclaw nodes pending 2>&1 | grep -v DEP_PLUGIN | head -15
echo "== recent pairing log"; journalctl --user -u openclaw-gateway --since "-15 min" --no-pager | grep -iE "pair|not approved|device" | cut -c1-240 | tail -8
echo "=== done"
