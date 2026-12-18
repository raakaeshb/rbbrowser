#!/bin/bash
# Inspect the claude wrapper; test real Claude Code as root (one tiny prompt). Changes nothing.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root
echo "== wrapper /usr/bin/claude:"; cat /usr/bin/claude; echo; ls -l /bin/claude /usr/bin/claude
echo "== real binaries:"; ls -l /root/.local/bin/claude /usr/local/bin/claude /root/.npm-global/bin/claude /opt/*/claude /home/clawagents/.local/bin/claude 2>/dev/null; readlink -f /root/.local/bin/claude 2>/dev/null
find / -xdev -name claude -type f -perm -u+x -size +1M 2>/dev/null | head -5
echo "== sudoers for clawagents:"; grep -rl clawagents /etc/sudoers.d 2>/dev/null; grep -rh claude /etc/sudoers.d 2>/dev/null | head -5
REAL=$(find / -xdev -name claude -type f -perm -u+x -size +1M 2>/dev/null | head -1)
echo "== test real as root: $REAL"
cd /root/.openclaw/workspace && timeout 60 "$REAL" -p "Reply with just: ok" --permission-mode default 2>&1 | tail -3
echo "-- bypass mode as root:"; timeout 60 "$REAL" -p "Reply with just: ok" --permission-mode bypassPermissions 2>&1 | tail -3
echo "-- /tmp/openclaw perms:"; ls -ld /tmp/openclaw /tmp/openclaw/* 2>/dev/null | head -5
echo "=== done"
