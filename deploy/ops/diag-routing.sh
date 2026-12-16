#!/bin/bash
# Read-only inventory of OpenClaw skills, plugins, MCP servers and tools. Changes nothing.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
mask() { sed -E 's/(sk-[A-Za-z0-9]{2,6}-?)[A-Za-z0-9_-]{8,}/\1…/g; s/(fc-)[A-Za-z0-9]{6,}/\1…/g; s/(AIza)[A-Za-z0-9_-]{8,}/\1…/g; s/(Bearer )[A-Za-z0-9._-]{8,}/\1…/g'; }
echo "== skills list"; timeout 60 openclaw skills list 2>&1 | grep -v DEP_PLUGIN | mask | head -120
echo "== skill folders per workspace"
for w in /root/.openclaw/workspace*; do [ -d "$w/skills" ] || continue; echo "-- $(basename $w)"; for s in "$w"/skills/*/; do [ -f "$s/SKILL.md" ] || continue; n=$(basename "$s"); d=$(grep -m1 -i '^description:' "$s/SKILL.md" | cut -c14-110); l=$([ -L "${s%/}" ] && echo " [symlink]"); m=$(stat -c %y "$s/SKILL.md" | cut -c1-10); echo "  $n$l ($m): ${d:-NO DESCRIPTION}"; done; done
ls -d /root/.openclaw/skills/*/ 2>/dev/null | head -40
echo "== plugins (enabled)"; python3 - <<'PY'
import json
c=json.load(open('/root/.openclaw/openclaw.json'))
p=c.get('plugins',{}).get('entries',{})
for k,v in p.items():
    if isinstance(v,dict): print(' ',k,'enabled' if v.get('enabled',True) else 'off', [x for x in v.get('config',{}).keys()][:6] if isinstance(v.get('config'),dict) else '')
print('mcp servers:', list(c.get('mcp',{}).get('servers',{}).keys()))
print('tools:', json.dumps(c.get('tools',{}))[:600])
fc=p.get('firecrawl',{}); print('firecrawl config:', {k:('***' if 'key' in k.lower() else v) for k,v in (fc.get('config') or {}).items()})
PY
echo "== mcporter"; [ -f /root/.openclaw/config/mcporter.json ] && python3 -c "import json;print(list(json.load(open('/root/.openclaw/config/mcporter.json')).get('mcpServers',{}).keys()))"
echo "== skipped/invalid skills in log (last 24h)"; journalctl --user -u openclaw-gateway --since "-24h" --no-pager 2>/dev/null | grep -oE "Skipping (invalid|escaped) skill[^=]*=[^ ]*( root=[^ ]*)?( reason=[^ ]*)?( requested=[^ ]*)?|error=[^\"]*" | sort | uniq -c | sort -rn | head -30
echo "== symlink targets (workspace-claude)"; ls -l /root/.openclaw/workspace-claude/skills/ 2>/dev/null | awk '/->/{print $9, $10, $11}' | head -30
echo "== rbcrawl skill installed?"; find /root/.openclaw -maxdepth 4 -type d -name rbcrawl 2>/dev/null
echo "=== done"
