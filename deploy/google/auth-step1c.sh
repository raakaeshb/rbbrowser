#!/bin/bash
# Sign-in link with narrowed Gmail access: read + send only (no settings, forwarding, deleting or filters).
cd /tmp && timeout 30 gog auth add rbclaw01@gmail.com --services gmail,calendar --gmail-scope read-send --remote --step 1 --no-input --json 2>&1; ls -la /home/clawagents/.gog/state 2>&1 | head
echo "=== done"
