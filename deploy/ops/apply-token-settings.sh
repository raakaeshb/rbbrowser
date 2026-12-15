#!/bin/bash
# One-shot: route OpenClaw agents through the rbbrowser token gateway + token-saving settings.
# Runs on the host (via chroot from a one-off Docker Manager container). Safe to re-run.
TS=$(date +%Y%m%d-%H%M%S)
LOG=/root/rbgate-apply-$TS.log
exec > >(tee -a "$LOG") 2>&1
echo "== rbgate apply $TS"
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin /root/.bun/bin $(ls -d /root/.nvm/versions/node/*/bin 2>/dev/null); do PATH="$p:$PATH"; done
export PATH HOME=/root
OC=$(command -v openclaw || true)
echo "openclaw: ${OC:-NOT FOUND}"; [ -n "$OC" ] && openclaw --version 2>&1 | head -1
[ -d /root/.openclaw ] || { echo "ERROR: /root/.openclaw not found"; exit 1; }
curl -s -m 5 http://127.0.0.1:3900/health && echo " <- gateway reachable" || { echo "ERROR: gateway not reachable on 127.0.0.1:3900, nothing changed"; exit 1; }

cp -a /root/.openclaw /root/.openclaw.backup-$TS && echo "backup: /root/.openclaw.backup-$TS"
echo "undo: rm -rf /root/.openclaw && cp -a /root/.openclaw.backup-$TS /root/.openclaw"
[ -n "$OC" ] && openclaw status --usage > /root/openclaw-baseline-$TS.txt 2>&1 && echo "baseline: /root/openclaw-baseline-$TS.txt"

for d in /root/.openclaw/agents/*/; do
  [ -d "$d" ] || continue
  id=$(basename "$d"); mkdir -p "$d/agent"
  python3 - "$d/agent/models.json" "$id" <<'PY'
import json, sys, os
f, a = sys.argv[1], sys.argv[2]
try:
    c = json.load(open(f)) if os.path.exists(f) and os.path.getsize(f) else {}
except Exception as e:
    print("SKIP", a, "(models.json not plain JSON:", e, ")"); sys.exit(0)
c.setdefault("providers", {}).setdefault("openrouter", {})["baseUrl"] = f"http://127.0.0.1:3900/llm/{a}/v1"
json.dump(c, open(f, "w"), indent=2)
print("gateway route:", a)
PY
done

if [ -n "$OC" ]; then
  openclaw config set agents.defaults.contextPruning '{"mode":"cache-ttl","ttl":"5m"}' --strict-json --merge && echo "pruning: on" || echo "pruning: FAILED"
  openclaw config set agents.defaults.compaction '{"enabled":true,"keepRecentTokens":20000,"maxActiveTranscriptBytes":"400kb"}' --strict-json --merge && echo "early compaction: on" || echo "compaction: FAILED"
  echo "--- agents.defaults now:"; openclaw config get agents.defaults.contextPruning 2>&1 | head -5; openclaw config get agents.defaults.compaction 2>&1 | head -8
  echo "--- automations:"; openclaw automations list 2>&1 | head -40
else
  echo "openclaw CLI not found: routing done, pruning/compaction NOT applied"
fi

mkdir -p /root/removed-agent-files
for p in $(find / -xdev -type d \( -path '*skills/flight-price-extraction' -o -path '*/.deps/chrome' \) -not -path '/proc/*' -not -path '/root/removed-agent-files/*' -not -path '/root/.openclaw.backup-*' 2>/dev/null); do
  mv "$p" "/root/removed-agent-files/$(echo "$p" | tr / _)-$TS" && echo "moved: $p"
done
echo "== done. log: $LOG"
