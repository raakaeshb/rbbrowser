#!/bin/bash
# Approve pending pairing requests ONLY from Rakesh's MacBook Air app at Tailscale 100.80.248.94; then verify.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
for i in 1 2 3 4 5 6; do
  ids=$(timeout 40 openclaw devices list --json 2>/dev/null | python3 -c "
import json,sys
d=json.load(sys.stdin)
for x in (d.get('pending') or []):
    if x.get('remoteIp')=='100.80.248.94' and x.get('clientId')=='openclaw-macos' and 'MacBook' in (x.get('displayName') or ''):
        print(x['requestId'], x.get('role'))")
  if [ -n "$ids" ]; then
    echo "$ids" | while read r role; do echo "approve $r ($role):"; timeout 40 openclaw devices approve $r 2>&1 | grep -v DEP_PLUGIN | tail -1; done
  else echo "try $i: no matching pending request"; fi
  sleep 20
  c=$(timeout 40 openclaw nodes status 2>&1 | grep -oE "Connected: [0-9]+"); echo "$c"
  journalctl --user -u openclaw-gateway --since "-25 sec" --no-pager | grep -iE "client connected.*MacBook" | cut -c1-170 | tail -2
done
echo "=== done"
