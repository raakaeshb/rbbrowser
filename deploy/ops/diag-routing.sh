#!/bin/bash
# Read-only follow-up. Changes nothing.
export HOME=/root XDG_RUNTIME_DIR=/run/user/0 PATH=/usr/local/bin:/usr/bin:/bin
mask() { sed -E 's/(sk-[A-Za-z0-9]{2,6}-?[A-Za-z0-9]{0,4})[A-Za-z0-9_-]{8,}/\1…/g; s/(Bearer )[A-Za-z0-9._-]{8,}/\1…/g'; }
W=/root/.openclaw/bin/model-watchdog.sh
echo "== watchdog file"; ls -l --time-style=full-iso $W; echo "--- content:"; mask < $W | head -150
echo "== who runs it"; crontab -l 2>/dev/null | mask; ls /etc/cron.d 2>/dev/null; grep -rl model-watchdog /etc/cron* /etc/systemd /root/.config/systemd 2>/dev/null
systemctl --user list-timers --all --no-pager 2>/dev/null | head -15; systemctl list-timers --no-pager 2>/dev/null | grep -iv "apt\|logrotate\|man-db\|fstrim\|e2scrub\|motd\|systemd-tmp\|dpkg\|update-notifier" | head
grep -rl model-watchdog /root/.openclaw --include=*.json --include=*.sh --include=*.md 2>/dev/null | grep -v sessions | head
echo "== watchdog log/state"; ls -l --time-style=full-iso /root/.openclaw/bin/ /root/.openclaw/state 2>/dev/null | head -30
for f in /root/.openclaw/logs/*watchdog* /root/.openclaw/state/*watchdog* /var/log/*watchdog*; do [ -f "$f" ] && { echo "--- $f"; tail -40 "$f" | mask; }; done
echo "== journal 00:25-00:45 UTC"; journalctl --user -u openclaw-gateway --since "2026-12-16 00:25" --until "2026-12-16 00:45" --no-pager 2>/dev/null | grep -iE "watchdog|config|reload|restart|models\.json|baseurl|provider|3900|openrouter|apply|hot" | mask | head -40
echo "== diff: last-good vs bak.1 (keys only)"; diff <(grep -o '"[a-zA-Z]*": *"[^"]*"' /root/.openclaw/openclaw.json.bak.1 | grep -iv 'key\|token\|secret') <(grep -o '"[a-zA-Z]*": *"[^"]*"' /root/.openclaw/openclaw.json | grep -iv 'key\|token\|secret') | head -20
echo "=== done"
