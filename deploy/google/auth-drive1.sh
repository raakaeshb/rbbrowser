#!/bin/bash
# Re-consent: Gmail read+send, Calendar, Drive full. Prints the sign-in link (encoded, so logs keep it whole).
cd /tmp && timeout 30 gog auth add rbclaw01@gmail.com --services gmail,calendar,drive --gmail-scope read-send --drive-scope full --remote --step 1 --no-input > /tmp/gog1.txt 2>&1
base64 -w 120 /tmp/gog1.txt | sed "s/^/B64 /"; rm -f /tmp/gog1.txt; echo "=== done"
