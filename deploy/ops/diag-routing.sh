#!/bin/bash
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
openclaw config set agents.entries.main.tools.sandbox.tools.alsoAllow '["message","rbbrowser__*","computer","nodes"]' --strict-json 2>&1 | grep -v DEP_PLUGIN | grep -iE "updated|declin|invalid|error" | head -3
sleep 8
echo "--- Meera:"; timeout 40 openclaw sandbox explain --agent main 2>&1 | grep -v DEP_PLUGIN | grep -iE "allow \(" | tr ',' '\n' | sed "s/^ *//" | grep -E "message|rbbrowser|computer|nodes|allow"
echo "--- Chanakya:"; timeout 40 openclaw sandbox explain --agent chanakya 2>&1 | grep -v DEP_PLUGIN | grep -iE "allow \(" | tr ',' '\n' | sed "s/^ *//" | grep -E "message|rbbrowser|computer|nodes|allow"
echo "=== done"
