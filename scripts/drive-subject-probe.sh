#!/bin/sh
# Probe the subject the explorer API locations pass on (system_3 #14182, C6.1
# of report 1380). The admin gate's 200 names the signed-in user in
# X-Aspirant-Subject (aspirant-server's verify-admin); each location under
# /admin/explorer/api/ takes it with auth_request_set and sends it to
# explorer-api with proxy_set_header, which replaces any value the client sent.
# The explorer's static frontend gets no subject at all.
#
# usage:
#   scripts/drive-subject-probe.sh            the static check only
#   scripts/drive-subject-probe.sh --docker   the static check, then the real
#                                             ./default.conf in nginx:alpine
#
# Under --docker, ./default.conf runs unedited on a throwaway docker network.
# Beside it runs a stub, itself nginx:alpine, under the network aliases
# server, explorer and explorer-api, which the config resolves through
# docker's DNS. As server it answers the gate (/internal/verify-admin) with
# 200 and X-Aspirant-Subject: user:7, or with no subject when the request
# carries X-Probe-Gate: bare. As explorer and explorer-api it echoes the
# X-Aspirant-Subject it received. Every request forges user:666. Then the
# same run on a copy of the config without this change must show the forged
# value arriving: the control that proves the probe can see the hole.
#
# Nothing here reaches the served site, the explorer or the lake (C7.1).
set -eu

conf=default.conf
fail=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }

# Static: every location block that proxies to explorer-api carries both
# lines, read from the block itself, so a new explorer API location added
# without them fails here; and the frontend's block clears the header.
# One line per explorer location: kind, name, and which lines it has.
found=$(awk '
  /^  location / { name = $0; sub(/^ *location /, "", name); sub(/ *\{$/, "", name)
                   on = 1; api = spa = a = p = c = 0 }
  on && /proxy_pass http:\/\/\$upstream_explorer_api;/ { api = 1 }
  on && /proxy_pass http:\/\/\$upstream_explorer;/ { spa = 1 }
  on && index($0, "    auth_request_set $drive_subject $upstream_http_x_aspirant_subject;") == 1 { a = 1 }
  on && index($0, "    proxy_set_header X-Aspirant-Subject $drive_subject;") == 1 { p = 1 }
  on && index($0, "    proxy_set_header X-Aspirant-Subject \"\";") == 1 { c = 1 }
  on && /^  \}/ { if (api) print "api|" name "|" a "|" p; if (spa) print "spa|" name "|" c; on = 0 }
' "$conf")
n_api=$(printf '%s\n' "$found" | grep -c '^api|' || true)
n_spa=$(printf '%s\n' "$found" | grep -c '^spa|' || true)
# The loop runs in a pipe's subshell, so it reports through its output.
static=$(printf '%s\n' "$found" | while IFS='|' read -r kind name a p; do
  case $kind in
    api)
      [ "$a" = 1 ] && ok "$name: auth_request_set \$drive_subject" ||
        bad "$name proxies to explorer-api and lacks: auth_request_set \$drive_subject \$upstream_http_x_aspirant_subject;"
      [ "$p" = 1 ] && ok "$name: proxy_set_header X-Aspirant-Subject \$drive_subject" ||
        bad "$name proxies to explorer-api and lacks: proxy_set_header X-Aspirant-Subject \$drive_subject;" ;;
    spa)
      [ "$a" = 1 ] && ok "$name: clears X-Aspirant-Subject" ||
        bad "$name proxies to the explorer frontend and does not clear X-Aspirant-Subject" ;;
  esac
done)
printf '%s\n' "$static"
case $static in *FAIL*) fail=1 ;; esac
# Today there are two explorer API locations and one frontend location; fewer
# means the block reader above has stopped seeing them.
[ "$n_api" -ge 2 ] && ok "$n_api explorer API locations read" || bad "only $n_api explorer API locations read; want at least 2"
[ "$n_spa" -ge 1 ] && ok "$n_spa explorer frontend location read" || bad "no explorer frontend location read"

if [ "${1:-}" != "--docker" ]; then
  if [ "$fail" = 0 ]; then echo "drive-subject-probe: OK (static)"; else echo "drive-subject-probe: FAILED"; exit 1; fi
  exit 0
fi

tmp=$(mktemp -d)
run="drive-subject-probe-$$"
cleanup() {
  docker rm -f "$run-nginx" "$run-stub" >/dev/null 2>&1 || true
  docker network rm "$run" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

cat >"$tmp/stub.conf" <<'EOF'
map $http_x_probe_gate $probe_subject { bare ""; default "user:7"; }
server {
  listen 8080;
  location = /internal/verify-admin {
    add_header X-Aspirant-Subject $probe_subject always;
    return 200;
  }
  location / { return 200 "subject=[$http_x_aspirant_subject]\n"; }
}
server {
  listen 8000;
  location / { return 200 "subject=[$http_x_aspirant_subject]\n"; }
}
EOF

# The control: this change taken out of a copy of the config.
grep -vF -e 'auth_request_set $drive_subject $upstream_http_x_aspirant_subject;' \
  -e 'proxy_set_header X-Aspirant-Subject $drive_subject;' \
  -e 'proxy_set_header X-Aspirant-Subject "";' "$conf" >"$tmp/control.conf"
cp "$conf" "$tmp/default.conf"

docker network create "$run" >/dev/null
docker run -d --name "$run-stub" --network "$run" \
  --network-alias server --network-alias explorer --network-alias explorer-api \
  -v "$tmp/stub.conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine >/dev/null

# serve <config file>: run it as the site's nginx; sets $base.
serve() {
  docker rm -f "$run-nginx" >/dev/null 2>&1 || true
  docker run -d --name "$run-nginx" --network "$run" -p 127.0.0.1::80 \
    -v "$1:/etc/nginx/conf.d/default.conf:ro" nginx:alpine >/dev/null
  base="http://$(docker port "$run-nginx" 80/tcp | head -n 1)"
  i=0
  until curl -s -o /dev/null "$base/" || [ $i -ge 40 ]; do i=$((i + 1)); sleep 0.25; done
}

# seen <path> [gate mode]: what the upstream received, as subject=[...].
seen() {
  curl -s -H 'X-Aspirant-Subject: user:666' ${2:+-H "X-Probe-Gate: $2"} "$base$1"
}

expect() { # <label> <want> <got>
  if [ "$3" = "$2" ]; then ok "$1: $3"; else bad "$1: got '$3', want '$2'"; fi
}

serve "$tmp/default.conf"
for p in /admin/explorer/api/overview /admin/explorer/api/uploads/part; do
  expect "$p, forged user:666, gate names user:7" 'subject=[user:7]' "$(seen "$p")"
  expect "$p, forged user:666, gate names no one" 'subject=[]' "$(seen "$p" bare)"
done
expect "/admin/explorer/ (frontend), forged user:666" 'subject=[]' "$(seen /admin/explorer/app.js)"
# The gate's answer reaches the upstream, never the browser.
if curl -s -D - -o /dev/null "$base/admin/explorer/api/overview" | grep -qi '^x-aspirant-subject:'; then
  bad "the response to the client carries X-Aspirant-Subject"
else ok "the response to the client carries no X-Aspirant-Subject"; fi

# Control: without the change the forged value arrives, so the checks above
# can fail.
serve "$tmp/control.conf"
for p in /admin/explorer/api/overview /admin/explorer/api/uploads/part /admin/explorer/app.js; do
  got=$(seen "$p")
  if [ "$got" = 'subject=[user:666]' ]; then ok "control: without the change $p receives the forged user:666"
  else bad "control: without the change $p received '$got'; the probe cannot see the hole"; fi
done

if [ "$fail" = 0 ]; then echo "drive-subject-probe: OK"; else echo "drive-subject-probe: FAILED"; exit 1; fi
