#!/bin/bash
export HOME=/root XDG_RUNTIME_DIR=/run/user/0
for p in /usr/local/bin /usr/bin /root/.npm-global/bin; do PATH="$p:$PATH"; done
D=/root/.openclaw/workspace/skills/google
install -d -o clawagents -g clawagents $D
wget -qO $D/SKILL.md "https://raw.githubusercontent.com/raakaeshb/rbbrowser/$REF_SKILL/deploy/google/SKILL.md" && chown clawagents:clawagents $D/SKILL.md
echo "skill: $(wc -l < $D/SKILL.md) lines"
su -s /bin/bash clawagents -c 'gog --version' | head -1
timeout 60 openclaw skills list 2>&1 | grep -v DEP_PLUGIN | grep -iE "google|gog|eligible|ready" | head -8
echo "=== done"
