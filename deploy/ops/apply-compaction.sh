#!/bin/bash
# One-shot: earlier compaction for all OpenClaw agents (needs the gateway's PID namespace). Safe to re-run.
TS=$(date +%Y%m%d-%H%M%S); LOG=/root/rbgate-compaction-$TS.log
exec > >(tee -a "$LOG") 2>&1
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH HOME=/root
cp -a /root/.openclaw/openclaw.json /root/.openclaw/openclaw.json.bak-$TS && echo "backup: /root/.openclaw/openclaw.json.bak-$TS"
echo "--- before:"; openclaw config get agents.defaults.compaction 2>&1 | head -10
openclaw config set agents.defaults.compaction '{"maxActiveTranscriptBytes":"400kb","keepRecentTokens":20000}' --strict-json --merge && echo "early compaction: on" || echo "compaction: FAILED"
echo "--- after:"; openclaw config get agents.defaults.compaction 2>&1 | head -10
echo "--- pruning (unchanged):"; openclaw config get agents.defaults.contextPruning 2>&1 | head -8
echo "== done. log: $LOG"
