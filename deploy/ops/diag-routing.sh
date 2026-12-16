#!/bin/bash
# Approve the two confirmed pairing requests from Rakesh's MacBook Air (Tailscale 100.80.248.94), then verify.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
for r in eb4ebb7d-6cc4-4e84-a9d0-80dc044266c1 892f8a4a-b117-442f-83e2-747a7e04894d; do
  ip=$(timeout 40 openclaw devices list --json 2>/dev/null | python3 -c "import json,sys;d=json.load(sys.stdin);print(next((x.get('remoteIp') for x in (d.get('pending') or []) if x.get('requestId')=='$r'),'gone'))")
  if [ "$ip" = "100.80.248.94" ]; then echo "approve $r:"; timeout 40 openclaw devices approve $r 2>&1 | grep -v DEP_PLUGIN | tail -2; else echo "skip $r (ip=$ip)"; fi
done
echo "--- waiting 60s for the Mac to reconnect"; sleep 60
timeout 40 openclaw nodes status 2>&1 | grep -v DEP_PLUGIN | grep -E "Known|MacBook|Mac" | cut -c1-200 | head -5
journalctl --user -u openclaw-gateway --since "-2 min" --no-pager | grep -iE "MacBook|openclaw-macos" | cut -c1-200 | tail -4
echo "=== done"
