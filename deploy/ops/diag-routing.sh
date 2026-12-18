#!/bin/bash
export HOME=/root XDG_RUNTIME_DIR=/run/user/0
journalctl --user -u openclaw-gateway --since "-8 min" --no-pager | grep -v DEP_PLUGIN | grep -iE "cli|claude|error|fail|denied|stderr|EACCES|ENOENT|exit" | sed -E 's/[0-9]{8,10}:[A-Za-z0-9_-]{20,}/…/g' | cut -c1-400 | tail -30
echo "=== done"
