#!/bin/bash
# Route OpenClaw's OpenRouter provider through the rbbrowser token gateway, with automatic rollback.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
TS=$(date +%Y%m%d-%H%M%S); CFG=/root/.openclaw/openclaw.json; BAK=$CFG.bak-orgw-$TS
cp -a $CFG $BAK && echo "backup: $(basename $BAK)"
dbg() { curl -s -H "x-api-key: $RBKEY" http://127.0.0.1:3900/v1/llm/debug | python3 -c "import json,sys;d=json.load(sys.stdin);print(len(d))"; }
ok200() { curl -s -H "x-api-key: $RBKEY" "http://127.0.0.1:3900/v1/llm/usage?days=1" | python3 -c "
import json,sys,time;u=json.load(sys.stdin);t0=$(date +%s)*1000
r=[x for x in u.get('recent',[]) if x['t']>=t0-600000 and x['status']==200];print(len(r))"; }
rollback() { echo "ROLLBACK: $1"; cp -a $BAK $CFG; systemctl --user restart openclaw-gateway; sleep 40; systemctl --user show openclaw-gateway -p ActiveState -p ActiveEnterTimestamp; echo "restored $(basename $BAK)"; echo "=== done (rolled back)"; exit 0; }
START=$(date -u '+%Y-%m-%d %H:%M:%S')
MODELS='["deepseek/deepseek-v3.2","deepseek/deepseek-v4-pro","openai/gpt-5-mini","openai/gpt-5.2","anthropic/claude-haiku-4.5","anthropic/claude-sonnet-5.5","anthropic/claude-opus-4.7","google/gemini-3.1-pro-preview","meta-llama/llama-4-maverick","moonshotai/kimi-k3.1-pro","x-ai/grok-4.7","z-ai/glm-5.3","z-ai/glm-5.3-flash"]'
VAL=$(python3 -c "import json;m=json.loads('$MODELS');print(json.dumps({'baseUrl':'http://127.0.0.1:3900/llm/openclaw/v1','api':'openai-completions','models':[{'id':i,'name':i.split('/')[1]} for i in m]}))")
echo "--- set:"; openclaw config set models.providers.openrouter "$VAL" --strict-json 2>&1 | grep -v DEP_PLUGIN | head -4
echo "--- models status:"; timeout 60 openclaw models status --agent main 2>&1 | grep -E "Default|Fallbacks|Utility|Allowed|openrouter|rror|nknown" | head -8
sleep 10
journalctl --user -u openclaw-gateway --since "$START" --no-pager 2>/dev/null | grep -iE "reload|unknown model|invalid|config.*(error|reject)" | tail -6
journalctl --user -u openclaw-gateway --since "$START" --no-pager 2>/dev/null | grep -qiE "unknown model|config.*reject|reload failed" && rollback "OpenClaw rejected the change"
echo "--- live probe (tiny request through the provider):"; timeout 90 openclaw models status --agent main --probe 2>&1 | grep -iE "openrouter|probe|ok|fail|error" | grep -v DEP_PLUGIN | head -8
echo "--- watching for agent traffic (up to 5 min)"
for i in $(seq 1 15); do
  sleep 20; n=$(dbg); g=$(ok200)
  e=$(journalctl --user -u openclaw-gateway --since "$START" --no-pager 2>/dev/null | grep -ciE "unknown model|provider=openrouter.*status=(401|404|5..)|ECONNREFUSED.*3900")
  echo "t+$((i*20))s gateway requests=$n ok=$g errors=$e"
  [ "$e" -gt 0 ] && [ "$g" -eq 0 ] && rollback "errors and no successful calls"
  [ "$g" -gt 0 ] && break
done
[ "$(ok200)" -gt 0 ] && echo "RESULT: calls flowing through the token gateway" || echo "RESULT: no agent traffic yet (no errors either); change kept"
curl -s -H "x-api-key: $RBKEY" http://127.0.0.1:3900/v1/llm/debug | python3 -c "
import json,sys
for x in json.load(sys.stdin)[:4]: print('req', x['t'], x['agent'], (x.get('body') or {}).get('model'), 'hdr-keys:', ','.join(k for k in x['headers'] if k.startswith('x-') or k in('user-agent',)), 'body-keys:', ','.join((x.get('body') or {}).keys()))"
echo "undo: cp $BAK $CFG && systemctl --user restart openclaw-gateway"
echo "=== done"
