#!/bin/bash
# Test whether agent sandboxes can reach the host on the bridge gateway (temporary listener, removed after).
export PATH=/usr/local/bin:/usr/bin:/bin
GW=$(docker network inspect bridge --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'); echo "bridge gateway: $GW"; ip -4 addr show docker0 | grep inet
python3 -m http.server --bind "$GW" 39999 >/dev/null 2>&1 & P=$!; sleep 2
for c in $(docker ps --format '{{.Names}}' | grep -i sbx | head -2); do docker exec $c sh -c "curl -s -m 4 -o /dev/null -w '%{http_code}' http://$GW:39999/" ; echo " <- $c to host $GW"; done
kill $P
echo "== files mentioning 172.16.0.4"; grep -rIl --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=sessions "172.16.0.4" /root/.openclaw/workspace* /root/.openclaw/agents 2>/dev/null | grep -v '/memory/20' | head -40
echo "=== done"
