#!/bin/bash
# Runs Claude Code as clawagents. Started by the (root) OpenClaw gateway: first grants clawagents
# access to the per-run temp files/folders OpenClaw passes in (only under /tmp or Meera's workspace).
case "$PWD" in
  *workspace-claude) export HOME=/home/clawagents-valmiki ;;
  *) export HOME=/home/clawagents ;;
esac
U=clawagents
grant() {
  local p="$1" d
  [ -e "$p" ] || return 0
  case "$p" in /tmp/?*|/root/.openclaw/workspace|/root/.openclaw/workspace/*) ;; *) return 0 ;; esac
  if [ -d "$p" ]; then
    setfacl -R -m "u:$U:rwX" "$p" 2>/dev/null; setfacl -R -d -m "u:$U:rwX" "$p" 2>/dev/null
  else
    setfacl -m "u:$U:rw" "$p" 2>/dev/null
  fi
  d=$(dirname "$p")
  while [ "$d" != "/" ] && [ "$d" != "/tmp" ] && [ "$d" != "/root" ] && [ "$d" != "/root/.openclaw" ]; do
    setfacl -m "u:$U:x" "$d" 2>/dev/null; d=$(dirname "$d")
  done
}
if [ "$(id -u)" = 0 ]; then
  for a in "$@"; do
    case "$a" in /*) grant "$a" ;; --*=/*) grant "${a#*=}" ;; esac
  done
  grant "$PWD"
  [ -n "${TMPDIR:-}" ] && grant "$TMPDIR"
fi
exec setpriv --reuid=clawagents --regid=clawagents --clear-groups --bounding-set=-all /usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe "$@"
