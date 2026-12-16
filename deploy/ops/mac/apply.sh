#!/bin/bash
# Mac access for Meera only. Backs up first.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
TS=$(date +%Y%m%d-%H%M%S); NODE=d7a7a8b39af099e2b22d4e393a224736213e2392cb8d239382b16d694cfb0e2c
q() { grep -v DEP_PLUGIN | cut -c1-220; }
cp -a /root/.openclaw/openclaw.json /root/.openclaw/openclaw.json.bak-mac-$TS && echo "backup: openclaw.json.bak-mac-$TS"
# 1. Meera-only sandbox allow for Mac tools
openclaw config set agents.entries.main.tools.sandbox.tools.alsoAllow '["computer","nodes"]' --strict-json 2>&1 | q | grep -iE "updated|declin|invalid|error" | head -3
# 2. Mac command approvals: deny by default; Meera allowlist + ask on miss
timeout 40 openclaw approvals get --node $NODE --json 2>/dev/null > /root/mac-approvals-backup-$TS.json; chmod 600 /root/mac-approvals-backup-$TS.json; echo "approvals backup: /root/mac-approvals-backup-$TS.json"
python3 - /root/mac-approvals-backup-$TS.json > /root/mac-approvals-new.json <<'PY'
import json,sys
cur=json.load(open(sys.argv[1]))['file']
al=[{'pattern':p} for p in ['/bin/ls','/bin/cat','/usr/bin/head','/usr/bin/tail','/usr/bin/wc','/usr/bin/file','/usr/bin/find','/usr/bin/mdfind','/usr/bin/open','/usr/bin/stat']]
cur['defaults']={'security':'deny','ask':'off','askFallback':'deny'}
cur['agents']={'main':{'security':'allowlist','ask':'on-miss','askFallback':'deny','allowlist':al}}
print(json.dumps(cur))
PY
chmod 600 /root/mac-approvals-new.json
timeout 40 openclaw approvals set --node $NODE --file /root/mac-approvals-new.json 2>&1 | q | tail -3; rm -f /root/mac-approvals-new.json
echo "--- approvals now:"; timeout 40 openclaw approvals get --node $NODE --json 2>/dev/null | python3 -c "import json,sys;f=json.load(sys.stdin)['file'];print('defaults',f.get('defaults'));[print('agent',k,{x:v for x,v in a.items() if x!='allowlist'},'allowlist',len(a.get('allowlist',[]))) for k,a in f.get('agents',{}).items()]"
# 3. Skill in Meera's workspace (+ integrity copy)
S=/root/.openclaw/workspace/skills/mac-operator; mkdir -p $S
curl -fsSL -m 30 https://codeload.github.com/raakaeshb/rbbrowser/tar.gz/main | tar -xzO --wildcards '*/deploy/ops/mac/SKILL.md' > $S/SKILL.md && chown -R clawagents:clawagents $S && echo "skill installed ($(wc -c <$S/SKILL.md) bytes)"
python3 - <<'PY'
import json,hashlib,shutil,os
r='skills/mac-operator/SKILL.md'; src='/root/.openclaw/workspace/'+r; mp='/opt/krishna/integrity/main/manifest.json'
m=json.load(open(mp)); d='/opt/krishna/integrity/main/files/'+r; os.makedirs(os.path.dirname(d),exist_ok=True); shutil.copy2(src,d)
m[r]=hashlib.sha256(open(src,'rb').read()).hexdigest(); json.dump(m,open(mp+'.tmp','w'),indent=2); os.replace(mp+'.tmp',mp); print('integrity copy added')
PY
# 4. Remove the old, disconnected Mac entries (pre-reset device ids)
for d in 7ed16ea010f6ed706608d8ed2bdfba34cd1fad049a1827649b60a6958b1789c9 $(timeout 40 openclaw devices list --json 2>/dev/null | python3 -c "
import json,sys
d=json.load(sys.stdin)
for x in (d.get('paired') or d.get('devices') or []):
    if 'MacBook' in (x.get('displayName') or '') and x.get('deviceId') not in ('d7a7a8b39af099e2b22d4e393a224736213e2392cb8d239382b16d694cfb0e2c','2c22e428c69a629a371923d83621ceaa73f4c75324645199cd151e371d12bc03'): print(x.get('deviceId'))"); do
  echo "remove old $d:"; (timeout 40 openclaw devices remove $d 2>&1 || timeout 40 openclaw devices revoke $d 2>&1) | q | tail -1
done
sleep 10
echo "--- Meera sandbox:"; timeout 40 openclaw sandbox explain --agent main 2>&1 | q | grep -iE "allow|computer|nodes" | head -4
echo "--- Valmiki sandbox (should NOT list computer/nodes):"; timeout 40 openclaw sandbox explain --agent claude 2>&1 | q | grep -iE "allow \(" | head -2
echo "--- nodes:"; timeout 40 openclaw nodes status 2>&1 | grep -oE "Known: [0-9]+ · Paired: [0-9]+ · Connected: [0-9]+"
echo "undo: cp /root/.openclaw/openclaw.json.bak-mac-$TS /root/.openclaw/openclaw.json; openclaw approvals set --node $NODE --file <(python3 -c \"import json;print(json.dumps(json.load(open('/root/mac-approvals-backup-$TS.json'))['file']))\"); rm -r $S"
echo "=== done"
