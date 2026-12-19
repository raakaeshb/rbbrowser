#!/bin/bash
# Connect OpenClaw voice notes to the self-hosted rbvoice server (both directions), with backup and rollback.
# Needs VOICE_API_KEY in the environment. Run as root on the VPS.
for p in /usr/local/bin /usr/bin /root/.npm-global/bin /root/.local/bin; do PATH="$p:$PATH"; done
export PATH HOME=/root XDG_RUNTIME_DIR=/run/user/0
set -a; . /root/.openclaw/gateway.systemd.env 2>/dev/null; set +a
[ -n "$VOICE_API_KEY" ] || { echo "VOICE_API_KEY missing"; exit 1; }
STT_MODEL=deepdml/faster-whisper-large-v3-turbo-ct2
TTS_MODEL=speaches-ai/Kokoro-82M-v1.0-ONNX
V=http://127.0.0.1:8010

echo "--- 1. voice server"
for i in $(seq 1 60); do curl -sf -H "Authorization: Bearer $VOICE_API_KEY" $V/health >/dev/null && break; sleep 5; done
curl -sf -H "Authorization: Bearer $VOICE_API_KEY" $V/health >/dev/null || { echo "voice server not up"; exit 1; }
for i in $(seq 1 60); do
  M=$(curl -s -H "Authorization: Bearer $VOICE_API_KEY" $V/v1/models)
  echo "$M" | grep -q "$STT_MODEL" && echo "$M" | grep -q "Kokoro" && break; sleep 10
done
echo "$M" | grep -q "$STT_MODEL" && echo "models ready" || { echo "models not downloaded yet: $(echo $M | head -c 300)"; exit 1; }

echo "--- 2. helper scripts and ffmpeg"
command -v ffmpeg >/dev/null || { apt-get update -qq >/dev/null; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ffmpeg >/dev/null 2>&1; }
command -v ffmpeg >/dev/null && echo "ffmpeg ok" || { echo "ffmpeg install failed"; exit 1; }
umask 077; printf 'VOICE_API_KEY=%s\n' "$VOICE_API_KEY" > /etc/rbvoice.env; umask 022
cat > /usr/local/bin/rb-stt <<'S'
#!/bin/bash
# rb-stt AUDIO_FILE -> prints the transcript (self-hosted Whisper large-v3-turbo, language auto-detected)
. /etc/rbvoice.env
exec curl -sS --fail --max-time 170 -H "Authorization: Bearer $VOICE_API_KEY" \
  -F "file=@$1" -F model=deepdml/faster-whisper-large-v3-turbo-ct2 -F response_format=text -F temperature=0 -F "prompt=Rakesh, Meera, Chanakya, Nomura." \
  http://127.0.0.1:8010/v1/audio/transcriptions
S
cat > /usr/local/bin/rb-tts <<'S'
#!/bin/bash
# rb-tts TEXT OUTPUT_FILE -> Ogg/Opus voice note (self-hosted Kokoro). Hindi script switches to a Hindi voice.
. /etc/rbvoice.env
VOICE=${RB_VOICE:-af_heart}
python3 -c 'import sys,re;sys.exit(0 if re.search("[\u0900-\u097F]",sys.argv[1]) else 1)' "$1" && VOICE=hf_alpha
T=$(mktemp --suffix .wav)
python3 -c 'import json,sys;print(json.dumps({"model":"speaches-ai/Kokoro-82M-v1.0-ONNX","voice":sys.argv[2],"input":sys.argv[1],"response_format":"wav"}))' "$1" "$VOICE" \
 | curl -sS --fail --max-time 110 -H "Authorization: Bearer $VOICE_API_KEY" -H 'content-type: application/json' --data-binary @- -o "$T" http://127.0.0.1:8010/v1/audio/speech \
 || { rm -f "$T"; exit 1; }
ffmpeg -loglevel error -y -i "$T" -c:a libopus -b:a 32k -ac 1 -ar 48000 -application voip -f ogg "$2"; rc=$?
rm -f "$T"; exit $rc
S
chmod 755 /usr/local/bin/rb-stt /usr/local/bin/rb-tts

echo "--- 3. round-trip accuracy test (speak, then listen back)"
SAY="Hi Rakesh, this is Meera. The settlement report for nineteenth December is ready: forty two trades matched and three breaks need your review."
t0=$(date +%s.%N); rb-tts "$SAY" /tmp/rbv-test.ogg || { echo "speech failed"; exit 1; }
t1=$(date +%s.%N); echo "speech: $(stat -c %s /tmp/rbv-test.ogg) bytes, $(ffprobe -v error -show_entries format=duration -of csv=p=0 /tmp/rbv-test.ogg)s audio, made in $(echo "$t1-$t0" | bc 2>/dev/null || python3 -c "print(round($t1-$t0,1))")s"
HEARD=$(rb-stt /tmp/rbv-test.ogg) || { echo "transcription failed"; exit 1; }
t2=$(date +%s.%N); echo "said : $SAY"; echo "heard: $(echo $HEARD)"; echo "transcribed in $(python3 -c "print(round($t2-$t1,1))")s"
python3 - "$SAY" "$HEARD" <<'P'
import sys,re,difflib
a=re.findall(r"[a-z0-9]+",sys.argv[1].lower()); b=re.findall(r"[a-z0-9]+",sys.argv[2].lower())
print(f"word match: {round(100*difflib.SequenceMatcher(None,a,b).ratio())}%")
P
rm -f /tmp/rbv-test.ogg

echo "--- 4. OpenClaw config (backup + validated set)"
TS=$(date +%Y%m%d-%H%M%S); CFG=/root/.openclaw/openclaw.json; BAK=$CFG.bak-voice-$TS
cp -a $CFG $BAK && echo "backup: $(basename $BAK)"
START=$(date -u '+%Y-%m-%d %H:%M:%S')
rollback() { echo "ROLLBACK: $1"; cp -a $BAK $CFG; systemctl --user restart openclaw-gateway; sleep 30; echo "restored $(basename $BAK)"; echo "=== done (rolled back)"; exit 0; }
cs() { openclaw config set "$1" "$2" --strict-json 2>&1 | grep -v DEP_PLUGIN; return ${PIPESTATUS[0]}; }
ECHO='"echoTranscript":true,"echoFormat":"🎙️ \"{transcript}\""'
CLI='{"type":"cli","command":"/usr/local/bin/rb-stt","args":["{{AttachmentPath}}"],"timeoutSeconds":180'
if cs tools.media "{\"audio\":{\"enabled\":true,$ECHO},\"models\":[$CLI,\"capabilities\":[\"audio\"]}]}"; then echo "listening: tools.media.models"
elif cs tools.media.audio "{\"enabled\":true,$ECHO,\"models\":[$CLI}]}"; then echo "listening: tools.media.audio.models"
else rollback "listening config rejected"; fi
TTS='{"auto":"inbound","mode":"final","provider":"tts-local-cli","providers":{"tts-local-cli":{"command":"/usr/local/bin/rb-tts","args":["{{Text}}","{{OutputPath}}"],"outputFormat":"opus","timeoutMs":120000}}}'
if cs tts "$TTS"; then echo "speaking: tts"
elif cs messages.tts "$TTS"; then echo "speaking: messages.tts"
else rollback "speaking config rejected"; fi
sleep 8
journalctl --user -u openclaw-gateway --since "$START" --no-pager 2>/dev/null | grep -v DEP_PLUGIN | grep -iE "reload|invalid|reject|tts|media" | cut -c1-220 | tail -8
journalctl --user -u openclaw-gateway --since "$START" --no-pager 2>/dev/null | grep -qiE "config.*(invalid|reject)|reload failed" && rollback "gateway rejected the change"
if ! journalctl --user -u openclaw-gateway --since "$START" --no-pager 2>/dev/null | grep -qiE "reload"; then
  echo "no hot reload seen: restarting gateway"; systemctl --user restart openclaw-gateway; sleep 30
fi
systemctl --user is-active openclaw-gateway | grep -q active || rollback "gateway not running"
echo "--- 5. gateway checks"
timeout 60 openclaw gateway call tts.providers 2>&1 | grep -v DEP_PLUGIN | head -c 900; echo
timeout 120 openclaw gateway call tts.convert --params '{"text":"Voice replies are working."}' 2>&1 | grep -v DEP_PLUGIN | head -c 600; echo
timeout 60 openclaw gateway call tts.status 2>&1 | grep -v DEP_PLUGIN | head -c 600; echo
openclaw channels status 2>&1 | grep -iE "telegram" | head -3
echo "undo: cp $BAK $CFG && systemctl --user restart openclaw-gateway"
echo "=== done"
