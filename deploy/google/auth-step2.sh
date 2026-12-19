#!/bin/bash
# Finish Google sign-in and run read-only checks (counts only, no mail content printed).
cd /tmp
gog auth add rbclaw01@gmail.com --services gmail,calendar --gmail-scope read-send --remote --step 2 --auth-url "$GOG_REDIRECT" --no-input 2>&1 | grep -v accounts.google | cut -c1-200
echo "--- accounts"; gog auth list --check 2>&1 | cut -c1-200
echo "--- gmail (last 2 days)"; gog gmail search 'newer_than:2d' --max 20 -a rbclaw01@gmail.com --json 2>&1 | python3 -c "
import json,sys
t=sys.stdin.read()
try: d=json.loads(t); r=d.get('threads') or d.get('results') or d if isinstance(d,list) else d.get('threads',[]); print('threads found:', len(r) if isinstance(r,list) else r)
except Exception: print('raw:', t[:300])"
echo "--- calendar (today)"; gog calendar events --today -a rbclaw01@gmail.com --json 2>&1 | python3 -c "
import json,sys
t=sys.stdin.read()
try: d=json.loads(t); e=d.get('events',d) if isinstance(d,dict) else d; print('events today:', len(e) if isinstance(e,list) else e)
except Exception: print('raw:', t[:300])"
echo "=== done"
