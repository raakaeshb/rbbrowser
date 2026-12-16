#!/bin/bash
# Read-only: pending device/node pairing requests and current nodes.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
f() { grep -v DEP_PLUGIN | sed -E 's/(token|secret|key)[^ ]*[:=] *[^ ]+/\1=***/Ig' | cut -c1-220; }
echo "== devices"; timeout 40 openclaw devices list 2>&1 | f | head -40
echo "== nodes"; timeout 40 openclaw nodes status 2>&1 | f | head -30
echo "== nodes pending"; timeout 40 openclaw nodes pending 2>&1 | f | head -20
echo "== recent pairing log"; journalctl --user -u openclaw-gateway --since "-3h" --no-pager | grep -iE "pair|node .*(connect|disconnect|reject|expan)|device" | grep -v symlink | f | tail -15
echo "=== done"
