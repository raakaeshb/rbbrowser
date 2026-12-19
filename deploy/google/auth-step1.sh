#!/bin/bash
# Load the OAuth client (passed privately as base64 in GOG_CLIENT_B64) and print the Google sign-in link.
fail() { echo "FAILED: $1"; exit 1; }
[ -n "$GOG_CLIENT_B64" ] || fail "no client file"
F=/home/clawagents/.gog/client.json
echo "$GOG_CLIENT_B64" | base64 -d > $F || fail "decode"
chown clawagents:clawagents $F; chmod 600 $F
gog auth credentials $F 2>&1 | head -5
rm -f $F
echo "--- step 2 flags"; gog auth add --help 2>&1 | grep -iE "auth-url|auth-code|redirect|--code|state" | head -8
echo "--- sign-in link"
cd /tmp && timeout 30 gog auth add rbclaw01@gmail.com --services gmail,calendar --remote --step 1 --no-input 2>&1 | head -20
echo "=== done"
