#!/bin/bash
# Sign-in link with narrowed Gmail access: read + send only (no settings, forwarding, deleting or filters).
cd /tmp && timeout 30 gog auth add rbclaw01@gmail.com --services gmail,calendar --gmail-scope read-send --remote --step 1 --no-input 2>&1 | grep -E "auth_url|Run again"
echo "=== done"
