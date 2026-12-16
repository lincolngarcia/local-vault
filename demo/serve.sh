#!/bin/sh
# Serves the synthetic demo login site on two loopback origins so the exact-origin
# matching (scheme + host + port) can be demonstrated:
#   http://localhost:8465  (two synthetic accounts: alice, bob)
#   http://localhost:8466  (one synthetic account: carol; preselected)
#   http://login.localhost:8465  (subdomain: dave exact + alice/bob via the parent domain)
# Static files only. This is the demo *website*, not part of the vault; the vault
# lives entirely inside the extension.
set -eu
DIR="$(cd "$(dirname "$0")/site" && pwd)"
python3 -m http.server 8465 --bind 127.0.0.1 --directory "$DIR" &
P1=$!
python3 -m http.server 8466 --bind 127.0.0.1 --directory "$DIR" &
P2=$!
trap 'kill $P1 $P2 2>/dev/null' INT TERM EXIT
echo "Demo site: http://localhost:8465/  and  http://localhost:8466/   (Ctrl-C to stop)"
wait
