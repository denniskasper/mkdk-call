#!/usr/bin/env bash
# Orchestrate the Phase-5 force-relay test:
#   1. run coturn (docker, host networking, test secret)
#   2. build + run the production app server with matching TURN env
#   3. drive two browsers forced onto the relay and assert it connects
# Tears everything down on exit.
set -euo pipefail
cd "$(dirname "$0")/.."

SECRET="${TURN_SECRET:-localtestsecret}"
PORT="${RELAY_PORT:-8796}"

cleanup() {
  [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null || true
  docker rm -f mkdk-coturn >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[relay] starting coturn on :3478 ..."
docker rm -f mkdk-coturn >/dev/null 2>&1 || true
docker run -d --name mkdk-coturn --network host coturn/coturn:4.6 \
  -n --use-auth-secret --static-auth-secret="$SECRET" --realm=test \
  --listening-port=3478 --min-port=49160 --max-port=49200 \
  --allow-loopback-peers --no-tcp-relay --no-cli --log-file=stdout >/dev/null

echo "[relay] building app ..."
pnpm build >/dev/null

echo "[relay] starting app server on :$PORT ..."
TURN_SECRET="$SECRET" TURN_URLS="turn:127.0.0.1:3478?transport=udp" \
  SIGNALING_PORT="$PORT" node dist/server/index.js >/tmp/relay-server.log 2>&1 &
SRV=$!

for _ in $(seq 1 40); do
  curl -sf "http://localhost:$PORT/healthz" >/dev/null 2>&1 && break
  sleep 0.5
done

echo "[relay] running force-relay test ..."
RELAY_BASE_URL="http://localhost:$PORT" node tests/relay.mjs
