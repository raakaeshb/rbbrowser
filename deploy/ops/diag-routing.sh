#!/bin/bash
# Allow rbbrowser MCP tools inside agent sandboxes (only rbbrowser__*). Backup first.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
TS=$(date +%Y%m%d-%H%M%S); cp -a /root/.openclaw/openclaw.json /root/.openclaw/openclaw.json.bak-sbx-mcp-$TS && echo "backup: openclaw.json.bak-sbx-mcp-$TS"
openclaw config set tools.sandbox.tools.alsoAllow '["message","rbbrowser__*"]' --strict-json 2>&1 | grep -v DEP_PLUGIN | grep -iE "updated|declin|invalid|error" | head -4
sleep 15
journalctl --user -u openclaw-gateway --since "-1 min" --no-pager | grep -iE "reload" | cut -c1-200 | tail -3
for a in claude chanakya; do echo "== sandbox explain $a"; timeout 60 openclaw sandbox explain --agent $a 2>&1 | grep -v DEP_PLUGIN | grep -iE "mode|alsoAllow|allow|rbbrowser|bundle|plugins" | head -10; done
echo "== doctor"; timeout 60 openclaw mcp doctor rbbrowser 2>&1 | grep -v DEP_PLUGIN | grep -iE "rbbrowser|sandbox|warn" | head -6
echo "undo: cp /root/.openclaw/openclaw.json.bak-sbx-mcp-$TS /root/.openclaw/openclaw.json"
echo "=== done"
