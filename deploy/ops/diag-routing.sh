#!/bin/bash
# Read-only recon for the skills upgrade. Changes nothing.
W=/root/.openclaw/workspace; C=/root/.openclaw/workspace-claude
echo "== integrity tree"; find /opt/krishna/integrity -maxdepth 3 | head -40
ls -la /opt/krishna/integrity/main 2>/dev/null; find /opt/krishna -maxdepth 2 -name '*.json' -o -maxdepth 2 -name '*manifest*' -o -maxdepth 2 -name '*.sha*' 2>/dev/null | head
echo "== trust-guard unit"; systemctl cat krishna-trust-guard.service 2>/dev/null | grep -E 'Exec|User|Description'
G=$(systemctl cat krishna-trust-guard.service 2>/dev/null | grep -oP 'ExecStart=\S*\s*\K\S+' | head -1); [ -z "$G" ] && G=$(systemctl cat krishna-trust-guard.service 2>/dev/null | grep -oP 'ExecStart=\K\S+' | head -1)
echo "guard script: $G"; [ -f "$G" ] && grep -nE 'integrity|skills|sha|hash|restore|alert|telegram|cp |rsync' "$G" | head -40
echo "== integrity skills dir"; ls /opt/krishna/integrity/main/files/skills 2>/dev/null | head -60
echo "== claude workspace: non-symlink dirs w/ symlinked SKILL.md"; for d in $C/skills/*/; do [ -L "${d%/}" ] && continue; f="$d/SKILL.md"; [ -L "$f" ] && echo "  $(basename $d): SKILL.md -> $(readlink $f)"; find "$d" -maxdepth 2 -type l -printf '    link %p -> %l\n' | head -3; done
echo "== junk"; ls -la $C/skills | grep -vE '^d|^total' | cat -A | head
echo "== sauda-khata head"; head -8 /root/.openclaw/workspace-chanakya/skills/sauda-khata/SKILL.md
echo "== kabir/sahadev mentions"; grep -nEi 'kabir|sahadev' $W/skills/delegation-workflow/SKILL.md $W/skills/house-style/SKILL.md $C/skills/house-style/SKILL.md 2>/dev/null | head -30
echo "== skills to update: frontmatter + size"
for s in reach-browser order-online pdf-intake-ocr reach-watchers reach-intents deep-research token-cost-meter report-builder; do f=$W/skills/$s/SKILL.md; echo "-- $s $(wc -c <$f)B"; head -6 $f | cut -c1-200; grep -nE '^## ' $f | head -12; done
echo "== who owns workspace skills"; stat -c '%U:%G %a %n' $W/skills $W/skills/reach-browser $C/skills /root/.openclaw/workspace-chanakya/skills
echo "== backup script"; head -20 /root/.openclaw/bin/house-backup.sh
echo "=== done"
