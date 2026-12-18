#!/bin/bash
# Install updated claude wrapper (backup first) and self-test the exact failing pattern.
export HOME=/root XDG_RUNTIME_DIR=/run/user/0 PATH=/usr/local/bin:/usr/bin:/bin
TS=$(date +%Y%m%d-%H%M%S)
cp -a /usr/bin/claude /root/claude-wrapper.bak-$TS && echo "backup: /root/claude-wrapper.bak-$TS"
ls -ld /bin /usr/bin | head -2
curl -fsSL -m 30 https://codeload.github.com/raakaeshb/rbbrowser/tar.gz/main | tar -xzO --wildcards '*/deploy/ops/claude/wrapper.sh' > /root/claude-wrapper.new && bash -n /root/claude-wrapper.new && grep -q 'grant "\$PWD"' /root/claude-wrapper.new && install -m 755 -o root -g root /root/claude-wrapper.new /usr/bin/claude && rm /root/claude-wrapper.new && echo "wrapper installed"
cmp -s /usr/bin/claude /bin/claude && echo "/bin/claude same file"
# self-test: root-private mcp.json + root-private working dir, like OpenClaw creates
M=$(mktemp -d /tmp/openclaw-cli-mcp-XXXXXX); echo '{"mcpServers":{}}' > $M/mcp.json; chmod 600 $M/mcp.json
D=$(mktemp -d /tmp/openclaw/openclaw-isolated-completion-test-XXXXXX)
cd "$D" && OUT=$(TMPDIR=/tmp/openclaw timeout 90 /usr/bin/claude -p "Reply with just: ok" --model claude-haiku-5-5 --permission-mode bypassPermissions --mcp-config $M/mcp.json 2>&1 | grep -v "Permission allow rule" | tail -3)
echo "self-test: $OUT"
cd /; rm -rf "$M" "$D"
echo "undo: install -m 755 /root/claude-wrapper.bak-$TS /usr/bin/claude"
echo "=== done"
