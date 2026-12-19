#!/bin/bash
# Install the gog Google Workspace CLI for Meera (runs as clawagents via the claude wrapper). No Google access yet.
export HOME=/root
fail() { echo "FAILED: $1"; exit 1; }
API=https://api.github.com/repos/openclaw/gogcli/releases/latest
J=$(curl -fsSL $API)
TAG=$(echo "$J" | python3 -c "import json,sys;print(json.load(sys.stdin)['tag_name'])")
URL=$(echo "$J" | python3 -c "import json,sys;print([a['browser_download_url'] for a in json.load(sys.stdin)['assets'] if a['name'].endswith('_linux_amd64.tar.gz')][0])")
SUMS=$(echo "$J" | python3 -c "import json,sys;print(([a['browser_download_url'] for a in json.load(sys.stdin)['assets'] if 'checksums' in a['name']]+[''])[0])")
echo "gog $TAG"
D=$(mktemp -d); cd $D
echo "asset: $URL"; echo "sums: $SUMS"
curl -fsSL -o gog.tgz "$URL" || fail "download"
ls -la gog.tgz
if [ -n "$SUMS" ]; then curl -fsSL -o sums.txt "$SUMS" || fail "checksums download"; E=$(grep "$(basename "$URL")" sums.txt | cut -d' ' -f1); A=$(sha256sum gog.tgz | cut -d' ' -f1); echo "expected ${E:-none} got $A"; [ -n "$E" ] && [ "$E" = "$A" ] || fail "checksum"; echo "checksum ok"; else echo "no checksum file published"; fi
tar -xzf gog.tgz || fail "untar"; B=$(find . -type f -name gog | head -1); echo "binary: $B"; [ -n "$B" ] || fail "no gog binary in archive"
install -d /usr/local/lib/gog && install -m 755 "$B" /usr/local/lib/gog/gog || fail "install"
cd /; rm -rf $D
# Keyring password (file backend, headless) readable only by root and clawagents
if [ ! -f /etc/gog.env ]; then
  umask 027; printf 'GOG_KEYRING_PASSWORD=%s\n' "$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')" > /etc/gog.env; umask 022
fi
chown root:clawagents /etc/gog.env; chmod 640 /etc/gog.env
install -d -o clawagents -g clawagents -m 700 /home/clawagents/.gog
cat > /usr/local/bin/gog <<'W'
#!/bin/bash
# gog with Meera's Google account store (encrypted file keyring). Always runs as clawagents.
set -a; . /etc/gog.env; set +a
export GOG_HOME=/home/clawagents/.gog GOG_KEYRING_BACKEND=file
if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=clawagents --regid=clawagents --init-groups env HOME=/home/clawagents GOG_HOME="$GOG_HOME" GOG_KEYRING_BACKEND=file GOG_KEYRING_PASSWORD="$GOG_KEYRING_PASSWORD" /usr/local/lib/gog/gog "$@"; fi
exec /usr/local/lib/gog/gog "$@"
W
chmod 755 /usr/local/bin/gog
gog --version 2>&1 | head -2
su -s /bin/bash clawagents -c 'gog --version' 2>&1 | head -1
gog auth --help 2>&1 | head -30
echo "--- auth add flags"; gog auth add --help 2>&1 | head -60
echo "=== done"
