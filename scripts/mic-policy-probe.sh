#!/bin/sh
# Probe the microphone policy and the voice WebSocket location (system_3
# #10869, epic #10842). The operator allowed microphone=(self) on the system_3
# console only, after the Cloudflare Tunnel (c67881 on #10870); security asked
# for an exact-match socket location that repeats its sibling's lines (c67737
# on #10865, points 1 and 4).
#
# usage:
#   scripts/mic-policy-probe.sh            the static check only
#   scripts/mic-policy-probe.sh --docker   the static check, then ./default.conf
#                                          in nginx against a stub
#
# Under --docker, ./default.conf runs on a throwaway docker network with one
# edit: the system_3 backend's literal 172.18.0.1:8000, a host address, becomes
# the stub's s3stub:8000. A drop-in in /etc/nginx/secrets/ provisions
# $system3_auth, as the cell does. The stub is nginx too: as `server` it
# answers the admin gate with 200, or 401 when the request carries
# X-Probe-Gate: deny; as s3stub it echoes the URI and the headers it received.
# Then the same run on a copy without this change must show the console with
# microphone=() and the socket arriving with no Upgrade: the control that
# proves the probe can see each gap.
#
# PROBE_IMAGE picks the nginx image (default nginx:alpine). The published
# client image works too, as its own config is replaced by the mount.
#
# Nothing here reaches the served site or the system_3 backend.
set -eu

conf=default.conf
image=${PROBE_IMAGE:-nginx:alpine}
ws=/admin/apps/system_3/api/voice/session
deny='geolocation=(), camera=(), microphone=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()'
allow='geolocation=(), camera=(), microphone=(self), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()'
fail=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }
expect() { # <label> <want> <got>
  if [ "$3" = "$2" ]; then ok "$1: $3"; else bad "$1: got '$3', want '$2'"; fi
}

# Static. The map's two values, read from the map block itself.
mapval() {
  awk -v k="$1" '/^map \$permissions_surface \$permissions_policy \{/ { on = 1; next }
    on && /^\}/ { on = 0 }
    on && $1 == k { s = $0; sub(/^ *[a-z]+ "/, "", s); sub(/";$/, "", s); print s }' "$conf"
}
expect "the map's default value" "$deny" "$(mapval default)"
expect "the map's console value" "$allow" "$(mapval console)"

# The one Permissions-Policy line is the server's, from the map. A second
# add_header anywhere would replace the server's whole header set there.
expect "add_header Permissions-Policy lines" \
  '  add_header Permissions-Policy $permissions_policy always;' \
  "$(grep -n 'add_header Permissions-Policy' "$conf" | sed 's/^[0-9]*://')"

# Which locations set a surface, and which pass an Upgrade: one line per
# location, from the block it sits in. The console's is auth_request_set: a
# plain `set` is undone by the gate's subrequest (see default.conf there).
surfaces=$(awk '/^  location / { name = $0; sub(/^ *location /, "", name); sub(/ *\{$/, "", name) }
  /^    (auth_request_)?set \$permissions_surface / { print name ": " $1 " " $3 }' "$conf")
expect "locations setting \$permissions_surface" '/admin/apps/system_3/: auth_request_set console;' "$surfaces"
upgrades=$(awk '/^  location / { name = $0; sub(/^ *location /, "", name); sub(/ *\{$/, "", name) }
  /^    proxy_set_header Upgrade / { print name }' "$conf" | tr '\n' '|')
expect "locations passing an Upgrade" "/admin/penpot/|= $ws|" "$upgrades"

# The socket's block, line by line: the sibling API location's lines, then the
# upgrade. Each is required verbatim, so a dropped one fails here.
block=$(awk -v l="  location = $ws {" '$0 == l { on = 1; next } on && /^  \}/ { on = 0 } on' "$conf")
for line in 'auth_request /_internal/verify-admin;' \
  'error_page 401 403 = @penpot_login;' \
  "proxy_pass http://172.18.0.1:8000/api/voice/session;" \
  'proxy_set_header X-Aspirant-Break-Glass "";' \
  'proxy_set_header Host $proxy_host;' \
  'proxy_set_header X-System3-Auth $system3_auth;' \
  'proxy_http_version 1.1;' \
  'proxy_set_header Upgrade $http_upgrade;' \
  'proxy_set_header Connection $connection_upgrade;' \
  'proxy_read_timeout 120s;'; do
  if printf '%s\n' "$block" | grep -qxF "    $line"; then ok "socket location: $line"
  else bad "socket location lacks: $line"; fi
done

if [ "${1:-}" != "--docker" ]; then
  if [ "$fail" = 0 ]; then echo "mic-policy-probe: OK (static)"; else echo "mic-policy-probe: FAILED"; exit 1; fi
  exit 0
fi

tmp=$(mktemp -d)
run="mic-policy-probe-$$"
cleanup() {
  docker rm -f "$run-nginx" "$run-stub" >/dev/null 2>&1 || true
  docker network rm "$run" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

cat >"$tmp/stub.conf" <<'EOF'
server {
  listen 8080;
  location = /internal/verify-admin {
    if ($http_x_probe_gate = deny) { return 401; }
    return 200;
  }
  location / { return 200 "server\n"; }
}
server {
  listen 8000;
  location / {
    return 200 "uri=[$request_uri] upgrade=[$http_upgrade] connection=[$http_connection] auth=[$http_x_system3_auth] bg=[$http_x_aspirant_break_glass] host=[$http_host]\n";
  }
}
EOF
mkdir "$tmp/secrets"
echo 'set $system3_auth "probe-secret";' >"$tmp/secrets/system3.conf"

# The control: this change taken out of a copy of the config (the console's
# surface line, and the socket's whole block).
awk -v l="  location = $ws {" '$0 == l { skip = 1 } !skip && $0 != "    auth_request_set $permissions_surface console;" { print }
  skip && /^  \}/ { skip = 0 }' "$conf" | sed 's/172\.18\.0\.1:8000/s3stub:8000/g' >"$tmp/control.conf"
sed 's/172\.18\.0\.1:8000/s3stub:8000/g' "$conf" >"$tmp/default.conf"

docker network create "$run" >/dev/null
docker run -d --name "$run-stub" --network "$run" --network-alias server --network-alias s3stub \
  -v "$tmp/stub.conf:/etc/nginx/conf.d/default.conf:ro" "$image" >/dev/null

# serve <config file>: run it as the site's nginx; sets $base.
serve() {
  docker rm -f "$run-nginx" >/dev/null 2>&1 || true
  docker run -d --name "$run-nginx" --network "$run" -p 127.0.0.1::80 \
    -v "$1:/etc/nginx/conf.d/default.conf:ro" -v "$tmp/secrets:/etc/nginx/secrets:ro" "$image" >/dev/null
  base="http://$(docker port "$run-nginx" 80/tcp | head -n 1)"
  i=0
  until curl -s -o /dev/null "$base/" || [ $i -ge 40 ]; do i=$((i + 1)); sleep 0.25; done
}

# pp <path>: the Permissions-Policy the response carries.
pp() { curl -s -D - -o /dev/null "$base$1" | tr -d '\r' | sed -n 's/^[Pp]ermissions-[Pp]olicy: //p'; }
# headers <path>: the response's header lines, minus those that vary per
# response or per upstream, sorted.
headers() {
  curl -s -D - -o /dev/null "$base$1" | tr -d '\r' | sed 1d |
    grep -viE '^(date|content-length|content-type|etag|last-modified|accept-ranges|connection|location|server):|^$' | sort
}
# socket <path> [extra curl args]: what the upstream saw for a handshake.
socket() {
  p=$1; shift
  curl -s -H 'Upgrade: websocket' -H 'Connection: Upgrade' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$@" "$base$p"
}

serve "$tmp/default.conf"
expect "console document /admin/apps/system_3/overview" "$allow" "$(pp /admin/apps/system_3/overview)"
for p in / /admin/penpot/ /admin/explorer/ /admin/apps/system_3/api/tasks "$ws"; do
  expect "$p" "$deny" "$(pp "$p")"
done
# The console document's headers are the console API's, except that one line.
doc=$(headers /admin/apps/system_3/overview | sed 's/microphone=(self)/microphone=()/')
api=$(headers /admin/apps/system_3/api/tasks)
if [ -n "$api" ] && [ "$doc" = "$api" ]; then ok "console document's other headers = the console API's ($(printf '%s\n' "$api" | wc -l) lines)"
else bad "console document's headers differ from the console API's beyond microphone"; printf '%s\n--\n%s\n' "$doc" "$api"; fi

expect "handshake, admin gate 200" \
  "uri=[/api/voice/session?turn_mode=hands_free&resume=abc] upgrade=[websocket] connection=[upgrade] auth=[probe-secret] bg=[] host=[s3stub:8000]" \
  "$(socket "$ws?turn_mode=hands_free&resume=abc")"
# nginx makes the login redirect absolute with its own port, so compare the
# status and the target's path only.
code=$(socket "$ws" -H 'X-Probe-Gate: deny' -o "$tmp/denied" -w '%{http_code} %{redirect_url}' |
  sed 's#^\([0-9]*\) https\{0,1\}://[^/]*#\1 #')
expect "handshake, admin gate 401: status and target" "302 /admin/login?redirect=$ws" "$code"
if [ ! -f "$tmp/denied" ]; then bad "a refused handshake: no response read"
elif grep -q 'uri=' "$tmp/denied"; then bad "a refused handshake reached the backend"
else ok "a refused handshake never reaches the backend"; fi
# The server refuses a client-sent break-glass header before any location.
expect "handshake with a forged X-Aspirant-Break-Glass" 403 \
  "$(socket "$ws" -H 'X-Aspirant-Break-Glass: forged' -o /dev/null -w '%{http_code}')"
for p in "$ws/x" /admin/apps/system_3/api/voice/sessions /admin/apps/system_3/api/tasks; do
  got=$(socket "$p" | sed -n 's/.*\(upgrade=\[[^]]*\]\).*/\1/p')
  expect "$p, not the socket path: reaches the backend with no Upgrade" "upgrade=[]" "$got"
done

# Control: without the change the console denies the microphone and the socket
# arrives as a plain request, so the checks above can fail.
serve "$tmp/control.conf"
got=$(pp /admin/apps/system_3/overview)
if [ "$got" = "$deny" ]; then ok "control: without the change the console document sends microphone=()"
else bad "control: without the change the console document sent '$got'"; fi
got=$(socket "$ws" | sed -n 's/.*\(upgrade=\[[^]]*\]\).*/\1/p')
if [ "$got" = "upgrade=[]" ]; then ok "control: without the change the socket reaches the backend with no Upgrade"
else bad "control: without the change the socket reached the backend with '$got'"; fi

if [ "$fail" = 0 ]; then echo "mic-policy-probe: OK"; else echo "mic-policy-probe: FAILED"; exit 1; fi
