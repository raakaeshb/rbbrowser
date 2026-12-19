#!/bin/bash
cd /tmp
gog auth add rbclaw01@gmail.com --services gmail,calendar,drive --gmail-scope read-send --drive-scope full --remote --step 2 --auth-url "$GOG_REDIRECT" --no-input 2>&1 | grep -v accounts.google | cut -c1-200
echo "--- accounts"; gog auth list --check 2>&1 | cut -c1-200
echo "--- drive"; gog drive search "trashed = false" --max 5 -a rbclaw01@gmail.com --json 2>&1 | python3 -c "
import json,sys
t=sys.stdin.read()
try: d=json.loads(t); f=d.get('files',d) if isinstance(d,dict) else d; print('drive files visible:', len(f) if isinstance(f,list) else f)
except Exception: print('raw:', t[:300])"
echo "--- gmail"; gog gmail search 'newer_than:2d' --max 5 -a rbclaw01@gmail.com --json >/dev/null 2>&1 && echo "gmail ok"
echo "--- calendar"; gog calendar events --today -a rbclaw01@gmail.com --json >/dev/null 2>&1 && echo "calendar ok"
echo "=== done"
