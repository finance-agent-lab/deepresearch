#!/bin/bash
set -eu
cd /home/vane

# An explicitly configured remote instance needs no embedded process.
export SEARXNG_API_URL="${SEARXNG_API_URL:-http://127.0.0.1:8080}"
case "${SEARXNG_API_URL%/}" in
    http://127.0.0.1:8080|http://localhost:8080)
        export SEARXNG_API_URL=http://127.0.0.1:8080 ;;
    *) exec node apps/web/server.js ;;
esac

# The search worker gets only its own configuration, never model credentials.
(
    cd /opt/searxng/searxng
    exec gosu searxng env -i \
        HOME=/var/lib/searxng PATH=/usr/bin:/bin LANG=C.UTF-8 PYTHONPATH="$PWD" \
        HTTP_PROXY="${HTTP_PROXY:-${http_proxy:-}}" \
        HTTPS_PROXY="${HTTPS_PROXY:-${https_proxy:-}}" \
        NO_PROXY="${NO_PROXY:-${no_proxy:-}}" \
        SEARXNG_SETTINGS_PATH=/etc/searxng/settings.yml \
        SEARXNG_SECRET="${SEARXNG_SECRET:-$(python3 -c 'import secrets; print(secrets.token_hex(32))')}" \
        SEARXNG_BIND_ADDRESS=127.0.0.1 SEARXNG_PORT=8080 \
        /opt/searxng/venv/bin/waitress-serve --listen=127.0.0.1:8080 --threads=8 searx.webapp:app
) &
search_pid=$!
web_pid=
stop_workers() {
    kill "$search_pid" 2>/dev/null || true
    if [ -n "$web_pid" ]; then kill "$web_pid" 2>/dev/null || true; fi
}
trap stop_workers EXIT

attempt=0
until [ "$(curl --noproxy '*' -fs --max-time 2 -H 'X-Real-IP: 127.0.0.1' "$SEARXNG_API_URL/healthz")" = OK ]; do
    if ! kill -0 "$search_pid" 2>/dev/null || [ "$attempt" -ge 30 ]; then
        echo 'Embedded SearXNG did not become ready on port 8080.' >&2
        exit 1
    fi
    attempt=$((attempt + 1))
    sleep 1
done

# tini forwards signals to the process group. Stop the other worker if one exits.
node apps/web/server.js &
web_pid=$!
wait -n "$search_pid" "$web_pid"
