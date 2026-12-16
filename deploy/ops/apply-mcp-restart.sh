#!/bin/bash
# Restart the OpenClaw gateway with its own environment loaded; verify routing.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; [ -f /root/.openclaw/gateway.systemd.env ] && . /root/.openclaw/gateway.systemd.env; [ -f /root/.openclaw/.env ] && . /root/.openclaw/.env; set +a
echo "token loaded: $([ -n "${OPENCLAW_GATEWAY_TOKEN:-}" ] && echo yes || echo no)"
echo "--- restart:"; timeout 150 openclaw gateway restart 2>&1 | grep -v DEP_PLUGIN | sed "s/${OPENCLAW_GATEWAY_TOKEN:-zzz}/***/g" | tail -6
sleep 15
B=$(systemctl --user show openclaw-gateway -p ActiveEnterTimestamp --value)
case "$B" in *"2026-12-14"*) echo "CLI restart did not restart the service; using systemctl"; systemctl --user restart openclaw-gateway; sleep 25;; esac
systemctl --user show openclaw-gateway -p ActiveState -p ActiveEnterTimestamp
curl -s -m 5 -o /dev/null -w "openclaw gateway http: %{http_code}\n" http://127.0.0.1:18789/ 
echo "--- waiting for agent model calls through the token gateway"
for i in $(seq 1 15); do sleep 20; n=$(curl -s -H "x-api-key: $RBKEY" http://127.0.0.1:3900/v1/llm/debug | python3 -c "import json,sys;d=json.load(sys.stdin);print(len(d), ' '.join(sorted(set(x['agent'] for x in d))))"); echo "t+$((i*20))s gateway requests: $n"; case "$n" in 0*) ;; *) break;; esac; done
journalctl --user -u openclaw-gateway --since "-6 min" --no-pager 2>/dev/null | grep -iE "rbbrowser|mcp.*(connect|ready|tools)|listening|ready|error" | grep -v symlink-escape | sed "s/$RBKEY/***/g" | tail -12
echo "=== done"
