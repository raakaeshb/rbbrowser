#!/bin/bash
# Sign-in link with narrowed Gmail access: read + send only (no settings, forwarding, deleting or filters).
cd /tmp && timeout 30 gog auth add rbclaw01@gmail.com --services gmail,calendar --gmail-scope read-send --remote --step 1 --no-input > /tmp/gog1.txt 2>&1
echo "lines: $(wc -l < /tmp/gog1.txt) bytes: $(wc -c < /tmp/gog1.txt)"
grep -o 'https://accounts[^"[:space:]]*' /tmp/gog1.txt | fold -w 150 | sed 's/^/URL> /'
grep -v accounts.google /tmp/gog1.txt | cut -c1-200
rm -f /tmp/gog1.txt; echo "=== done"
