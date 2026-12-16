#!/bin/bash
# Read-only verification after the skills upgrade.
export HOME=/root XDG_RUNTIME_DIR=/run/user/0 PATH=/usr/local/bin:/usr/bin:/bin
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
echo "== skip/invalid lines since 13:03 UTC:"; journalctl --user -u openclaw-gateway --since "2026-12-16 13:03" --no-pager 2>/dev/null | grep -cE "Skipping (invalid|escaped) skill"
for a in claude chanakya main; do echo "== $a"; timeout 60 openclaw skills list --agent $a 2>&1 | grep -E "Skills \(|rbcrawl|sauda-khata|deep-research|skill-forge|verify-run|reach-browser|house-style|token-cost-meter" | sed -E 's/ +│/ |/g' | cut -c1-110; done
echo "== mcp tools"; timeout 60 openclaw mcp doctor rbbrowser --probe 2>&1 | grep -v DEP_PLUGIN | grep -iE "rbbrowser|tools" | head -3
echo "=== done"
