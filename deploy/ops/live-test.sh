#!/bin/sh
# Live test of monitor, memory and render from the agents' network. Cleans up what it creates.
apk add -q --no-cache curl jq >/dev/null 2>&1
B=${RBB:-http://172.16.0.4:3900}; H="Authorization: Bearer $KEY"; J='content-type: application/json'
p() { curl -s -m 200 -H "$H" -H "$J" -d "$2" "$B$1"; }
echo "=== live test $(date -u)"
echo "--- memory status:"; curl -s -H "$H" $B/v2/memory/status
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do curl -s -H "$H" $B/v2/memory/status | grep -q '"ready"' && break; echo " waiting for model..."; sleep 10; done
echo; echo "--- memory add (3 notes):"
A1=$(p /v2/memory '{"text":"After India moved to T+1 settlement, failed trades and reconciliation breaks dropped sharply.","title":"T+1 impact","agent":"livetest","tags":["livetest"]}' | jq -r .id); echo " $A1"
A2=$(p /v2/memory '{"text":"Valmiki writes a Sunday column about Telugu cinema and books.","title":"Culture desk","agent":"livetest","tags":["livetest"]}' | jq -r .id); echo " $A2"
A3=$(p /v2/memory '{"text":"The VPS has 16 GB RAM and runs the agents in Docker sandboxes.","title":"Server","agent":"livetest","tags":["livetest"]}' | jq -r .id); echo " $A3"
echo "--- memory search 'did settlement failures go down?':"
p /v2/memory/search '{"query":"did settlement failures go down?","tags":["livetest"],"limit":3}' | jq -r '.results[] | "  \(.score)  \(.title)"' 
echo "--- memory search 'movies':"
p /v2/memory/search '{"query":"who covers movies?","tags":["livetest"],"limit":3}' | jq -r '.results[] | "  \(.score)  \(.title)"'
for a in $A1 $A2 $A3; do curl -s -X DELETE -H "$H" $B/v2/memory/$a >/dev/null; done; echo "  (test memories deleted)"
echo "--- render pdf + docx:"
MD='## Live test\n\n| Item | Value |\n|---|---|\n| A | 1 |\n\n```chart\n{\"type\":\"bar\",\"labels\":[\"a\",\"b\"],\"series\":[{\"name\":\"x\",\"values\":[3,5]}]}\n```'
p /v2/render "{\"markdown\":\"$MD\",\"title\":\"rbbrowser live test\",\"format\":\"pdf\"}" | jq -c '{success,format,pages,bytes,path,error}'
p /v2/render "{\"markdown\":\"$MD\",\"title\":\"rbbrowser live test\",\"format\":\"docx\"}" | jq -c '{success,format,bytes,path,error}'
echo "--- monitor (Google Finance INFY):"
M=$(p /v2/monitors '{"name":"livetest INFY","url":"https://www.google.com/finance/quote/INFY:NSE","agent":"livetest","intervalMin":60,"query":"INFY price","number":{"label":"INFY"}}' | jq -r .monitor.id); echo "  $M"
sleep 15; p /v2/monitors/$M/check '{}' | jq -c '.monitor | {checks,lastValue,lastError,snippet:(.snapshot[0:120])}'
curl -s -X DELETE -H "$H" $B/v2/monitors/$M | jq -c .
echo "--- search:"; p /v2/search '{"query":"SEBI T+1 settlement","limit":2}' | jq -r '.data.web[] | "  \(.title)"'
echo "=== done"
