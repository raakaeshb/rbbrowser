#!/bin/bash
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
timeout 40 openclaw nodes status --json 2>/dev/null | python3 -c "
import json,sys
d=json.load(sys.stdin); ns=d.get('nodes',d) if isinstance(d,dict) else d
for n in ns:
    if 'Mac' in (n.get('displayName') or ''): print(n.get('displayName'), 'connected' if n.get('connected') else 'DISCONNECTED', n.get('version'), n.get('remoteIp'))"
echo "=== done"
