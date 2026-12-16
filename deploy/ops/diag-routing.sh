#!/bin/bash
# Add "computer" to tools.alsoAllow (sandbox gate keeps it Meera-only); refresh mac-operator skill + integrity copy.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
TS=$(date +%Y%m%d-%H%M%S); cp -a /root/.openclaw/openclaw.json /root/.openclaw/openclaw.json.bak-computer-$TS && echo "backup: openclaw.json.bak-computer-$TS"
NEW=$(python3 -c "import json;c=json.load(open('/root/.openclaw/openclaw.json'));a=c.get('tools',{}).get('alsoAllow',[]);print(json.dumps(a if 'computer' in a else a+['computer']))")
openclaw config set tools.alsoAllow "$NEW" --strict-json 2>&1 | grep -v DEP_PLUGIN | grep -iE "updated|declin|invalid|error" | head -3
S=/root/.openclaw/workspace/skills/mac-operator
curl -fsSL -m 30 https://codeload.github.com/raakaeshb/rbbrowser/tar.gz/main | tar -xzO --wildcards '*/deploy/ops/mac/SKILL.md' > $S/SKILL.md.new && grep -q 'exec host=node' $S/SKILL.md.new && mv $S/SKILL.md.new $S/SKILL.md && chown clawagents:clawagents $S/SKILL.md && echo "skill updated"
python3 - <<'PY'
import json,hashlib,shutil
r='skills/mac-operator/SKILL.md'; src='/root/.openclaw/workspace/'+r; mp='/opt/krishna/integrity/main/manifest.json'
m=json.load(open(mp)); shutil.copy2(src,'/opt/krishna/integrity/main/files/'+r); m[r]=hashlib.sha256(open(src,'rb').read()).hexdigest()
json.dump(m,open(mp+'.tmp','w'),indent=2); import os; os.replace(mp+'.tmp',mp); print('integrity copy updated')
PY
sleep 8
echo "--- computer in global alsoAllow:"; python3 -c "import json;print('computer' in json.load(open('/root/.openclaw/openclaw.json'))['tools']['alsoAllow'])"
echo "--- Mac node permissions now:"; timeout 40 openclaw nodes status --json 2>/dev/null | python3 -c "
import json,sys
d=json.load(sys.stdin); ns=d.get('nodes',d) if isinstance(d,dict) else d
for n in ns:
    if n.get('connected') and 'Mac' in (n.get('displayName') or ''): print({k:v for k,v in n.get('permissions',{}).items() if k in('accessibility','screenRecording','eventPosting','computerControl')})"
echo "=== done"
