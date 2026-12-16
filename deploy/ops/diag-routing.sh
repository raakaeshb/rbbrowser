#!/bin/bash
# Reinstall the updated rbcrawl skill in the three workspaces; keep integrity copies in step for this one file.
set -u
TMP=$(mktemp -d); curl -fsSL -m 30 https://codeload.github.com/raakaeshb/rbbrowser/tar.gz/main | tar -xzO --wildcards '*/examples/openclaw-skill/rbcrawl/SKILL.md' > $TMP/SKILL.md
head -1 $TMP/SKILL.md | grep -q '^---' || { echo "download failed"; exit 1; }
grep -q 'rbbrowser__web_search' $TMP/SKILL.md && echo "new version downloaded"
for w in workspace workspace-claude workspace-chanakya; do d=/root/.openclaw/$w/skills/rbcrawl; cp $d/SKILL.md $d/SKILL.md.bak-$(date +%s) 2>/dev/null; install -m 644 -o clawagents -g clawagents $TMP/SKILL.md $d/SKILL.md && echo "updated $w"; done
python3 - <<'PY'
import json,hashlib,shutil,os
h=hashlib.sha256(open('/root/.openclaw/workspace/skills/rbcrawl/SKILL.md','rb').read()).hexdigest()
for a,ws in [('main','workspace'),('claude','workspace-claude')]:
    mp=f'/opt/krishna/integrity/{a}/manifest.json'; m=json.load(open(mp)); r='skills/rbcrawl/SKILL.md'
    if r in m:
        shutil.copy2(f'/root/.openclaw/{ws}/{r}',f'/opt/krishna/integrity/{a}/files/{r}'); m[r]=h
        json.dump(m,open(mp+'.tmp','w'),indent=2); os.replace(mp+'.tmp',mp); print('integrity copy updated:',a)
PY
rm -f /root/.openclaw/workspace*/skills/rbcrawl/SKILL.md.bak-*
grep -l "172.16.0.4" /root/.openclaw/workspace*/skills/rbcrawl/SKILL.md || echo "no old address left in rbcrawl"
echo "=== done"
