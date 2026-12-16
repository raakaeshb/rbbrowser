#!/bin/bash
# Read-only: integrity manifest format and checker. Changes nothing.
python3 - <<'PY'
import json
for a in ['main','claude']:
    m=json.load(open(f'/opt/krishna/integrity/{a}/manifest.json'))
    print('==',a,'top keys:',list(m.keys())[:10] if isinstance(m,dict) else type(m))
    s=json.dumps(m)[:900]; print(s)
    # list skill entries
    items=m.get('files',m) if isinstance(m,dict) else m
    if isinstance(items,dict):
        ks=[k for k in items if 'skills/' in k]; print('skill entries:',len(ks), ks[:50])
    elif isinstance(items,list):
        ks=[x for x in items if 'skills/' in json.dumps(x)]; print('skill entries:',len(ks), json.dumps(ks[:3]))
PY
echo "== claude integrity skills"; ls /opt/krishna/integrity/claude/files/skills
echo "== checker"; grep -lE 'integrity' /opt/krishna/*.py /opt/krishna/*.sh 2>/dev/null
for f in $(grep -lE 'integrity' /opt/krishna/*.py /opt/krishna/*.sh 2>/dev/null); do echo "--- $f"; grep -nE 'manifest|integrity|sha256|restore|copy|alert|def ' "$f" | head -45; done
systemctl list-units 'krishna*' --all --no-pager | head -20
echo "=== done"
