#!/bin/bash
export HOME=/root XDG_RUNTIME_DIR=/run/user/0 PATH=/usr/local/bin:/usr/bin:/bin:/root/.npm-global/bin
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
START=$(date -u '+%Y-%m-%d %H:%M:%S')
python3 /tmp/rb-apply-skills.py 2>&1 | sed "s/$RBKEY/***/g"
echo "--- waiting 75s for OpenClaw to reload skills and config"; sleep 75
journalctl --user -u openclaw-gateway --since "$START" --no-pager 2>/dev/null | grep -iE "reload|firecrawl|Skipping (invalid|escaped)|error" | grep -v DEP_PLUGIN | sed "s/$RBKEY/***/g" | cut -c1-260 | sort | uniq -c | sort -rn | head -20
echo "--- links left in claude skills:"; find /root/.openclaw/workspace-claude/skills -type l | wc -l
for a in main claude chanakya; do echo "--- skills visible to $a:"; timeout 60 openclaw skills list --agent $a 2>&1 | grep -iE "rbcrawl|sauda|deep-research|reach-browser|skill-forge|ready|eligible|missing|total" | grep -v DEP_PLUGIN | head -8; done
echo "=== done"
