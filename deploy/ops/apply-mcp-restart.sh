#!/bin/bash
# Add rbbrowser MCP server to OpenClaw, then restart the gateway. Backs up first.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
TS=$(date +%Y%m%d-%H%M%S)
cp -a /root/.openclaw/openclaw.json /root/.openclaw/openclaw.json.bak-mcp-rbbrowser-$TS && echo "backup: openclaw.json.bak-mcp-rbbrowser-$TS"
curl -s -m 5 -o /dev/null -w "rbbrowser mcp reachable: %{http_code}\n" -X POST http://127.0.0.1:3900/mcp -H "content-type: application/json" -d '{}'
openclaw config set mcp.servers.rbbrowser "{\"url\":\"http://127.0.0.1:3900/mcp\",\"transport\":\"streamable-http\",\"headers\":{\"Authorization\":\"Bearer $RBKEY\"},\"connectionTimeoutMs\":10000,\"requestTimeoutMs\":120000}" --strict-json 2>&1 | grep -v DEP_PLUGIN | sed "s/$RBKEY/***/g" | head -5
echo "--- saved:"; openclaw mcp list 2>&1 | grep -v DEP_PLUGIN | head -10
echo "--- probe:"; timeout 60 openclaw mcp doctor rbbrowser --probe 2>&1 | grep -v DEP_PLUGIN | sed "s/$RBKEY/***/g" | head -25
echo "--- restart:"; timeout 120 openclaw gateway restart 2>&1 | grep -v DEP_PLUGIN | tail -5
sleep 20; systemctl --user show openclaw-gateway -p ActiveState -p ActiveEnterTimestamp
echo "--- waiting for agent model calls through the token gateway"
for i in $(seq 1 12); do sleep 20; n=$(curl -s -H "x-api-key: $RBKEY" http://127.0.0.1:3900/v1/llm/debug | python3 -c "import json,sys;d=json.load(sys.stdin);print(len(d), ' '.join(sorted(set(x['agent'] for x in d))))"); echo "t+$((i*20))s gateway requests: $n"; case "$n" in 0*) ;; *) break;; esac; done
journalctl --user -u openclaw-gateway --since "-5 min" --no-pager 2>/dev/null | grep -iE "mcp|rbbrowser" | sed "s/$RBKEY/***/g" | tail -8
echo "=== done"
