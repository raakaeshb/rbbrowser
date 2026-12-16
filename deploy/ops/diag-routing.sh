#!/bin/bash
# Read-only: why OpenClaw's OpenRouter calls skip the token gateway. Changes nothing.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin /root/.bun/bin $(ls -d /root/.nvm/versions/node/*/bin 2>/dev/null); do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
mask() { sed -E 's/(sk-or-[A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/\1…/g; s/("(apiKey|key|token|secret|password)"[^"]*")[^"]+"/\1***"/Ig'; }
echo "== openclaw"; command -v openclaw; openclaw --version 2>&1 | head -1
PKG=$(dirname "$(readlink -f "$(command -v openclaw)")")/..; ls -ld --time-style=full-iso "$PKG"/package.json 2>/dev/null
echo "== gateway service"; systemctl --user show openclaw-gateway -p ActiveState -p ActiveEnterTimestamp -p NRestarts 2>&1
echo "== service starts/updates today"; journalctl --user -u openclaw-gateway --since "2026-12-15 23:00" --no-pager 2>/dev/null | grep -iE "start|stop|listening|update|version|reload|openrouter|3900|baseurl" | tail -30
echo "== models status (main)"; timeout 40 openclaw models status --agent main 2>&1 | mask | head -40
echo "== openrouter config"; timeout 20 openclaw config get models.providers.openrouter 2>&1 | mask | head -15
echo "== files naming the gateway or openrouter baseUrl"
grep -rIl --exclude-dir=sessions --exclude-dir=workspace --exclude-dir=node_modules -e '3900/llm' -e 'openrouter.ai/api' /root/.openclaw 2>/dev/null | head -20
grep -rIho --exclude-dir=sessions --exclude-dir=workspace --exclude-dir=node_modules -e '3900/llm/[a-z]*' /root/.openclaw 2>/dev/null | sort | uniq -c
echo "== per-agent model files (recent changes)"; find /root/.openclaw/agents -maxdepth 3 -name '*.json' -newermt '2026-12-15 21:50' -printf '%TY-%Tm-%Td %TH:%TM  %p\n' 2>/dev/null | sort | tail -20
echo "== openclaw.json recently changed?"; ls -l --time-style=full-iso /root/.openclaw/openclaw.json*
echo "== log files"; L=$(ls -t /tmp/openclaw/openclaw-*.log /root/.openclaw/logs/*.log 2>/dev/null | head -1); echo "${L:-none}"
[ -n "$L" ] && grep -oiE '.{0,40}(openrouter|127\.0\.0\.1:3900|baseUrl|ECONNREFUSED).{0,100}' "$L" | mask | tail -20
echo "=== done"
