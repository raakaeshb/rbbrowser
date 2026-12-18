#!/bin/bash
# Watch Meera's next replies for up to 8 minutes (read-only).
export HOME=/root XDG_RUNTIME_DIR=/run/user/0
S=$(date -u '+%Y-%m-%d %H:%M:%S'); echo "watching from $S UTC"
for i in $(seq 1 24); do sleep 20
  journalctl --user -u openclaw-gateway --since "$S" --no-pager | grep -v DEP_PLUGIN | grep -E "message processed: channel=telegram|cli terminal failure|EACCES|stderr" | cut -c1-260 > /tmp/rb-watch.txt
  if grep -q "message processed" /tmp/rb-watch.txt; then cat /tmp/rb-watch.txt | tail -6; break; fi
done
[ -s /tmp/rb-watch.txt ] || echo "no Meera messages seen"
rm -f /tmp/rb-watch.txt; echo "=== done"
