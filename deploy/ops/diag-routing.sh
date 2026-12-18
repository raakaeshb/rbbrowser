#!/bin/bash
# Make the claude wrapper (runs Claude Code as clawagents) work for Meera. Saves current perms first.
set -u
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
TS=$(date +%Y%m%d-%H%M%S); W=/root/.openclaw/workspace
command -v setfacl >/dev/null || { apt-get install -y -qq acl >/dev/null 2>&1 && echo "installed acl"; }
getfacl -R -p $W /tmp/openclaw > /root/perms-backup-$TS.acl 2>/dev/null; echo "perms backup: /root/perms-backup-$TS.acl  (restore: setfacl --restore=/root/perms-backup-$TS.acl)"
# 1. Meera's workspace owned by clawagents (Claude Code's user); root keeps full access
chown -R clawagents:clawagents $W && chmod 750 $W && echo "workspace -> clawagents"
# 2. OpenClaw temp dir: clawagents may create its subfolders; persistent across reboots
mkdir -p /tmp/openclaw && setfacl -m u:clawagents:rwx /tmp/openclaw && setfacl -d -m u:clawagents:rwx /tmp/openclaw && echo "/tmp/openclaw ACL set"
cat > /etc/tmpfiles.d/openclaw-clawagents.conf <<'T'
d /tmp/openclaw 0700 root root -
a+ /tmp/openclaw - - - - u:clawagents:rwx,d:u:clawagents:rwx
T
echo "tmpfiles rule written"
# 3. Test exactly like OpenClaw: via the wrapper, in Meera's workspace, bypass mode
cd $W && OUT=$(TMPDIR=/tmp/openclaw timeout 90 /usr/bin/claude -p "Reply with just: ok" --model claude-haiku-5-5 --permission-mode bypassPermissions 2>&1 | tail -3); echo "wrapper test: $OUT"
echo "--- now send Meera a message; checking for 3 minutes"
S=$(date -u '+%Y-%m-%d %H:%M:%S')
for i in $(seq 1 9); do sleep 20
  L=$(journalctl --user -u openclaw-gateway --since "$S" --no-pager | grep -E "cli terminal failure|EACCES|message dispatch completed" | tail -2 | cut -c1-220)
  [ -n "$L" ] && { echo "$L"; echo "$L" | grep -q "outcome=" && break; }
done
echo "=== done"
