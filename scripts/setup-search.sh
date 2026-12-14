#!/bin/sh
set -eu
root="${VANE_SEARCH_HOME:-$HOME/.local/share/vane}"
revision=24d2ed53d4df3d2693700beae5c2db3a610e67e3
mkdir -p "$root"
cd "$root"
if [ ! -d searxng ]; then
  git clone -q --depth 1 --branch master https://github.com/searxng/searxng.git searxng
  if [ "$(git -C searxng rev-parse HEAD)" != "$revision" ]; then
    git -C searxng fetch --depth 1 origin "$revision"
    git -C searxng checkout -q --detach FETCH_HEAD
  fi
fi
if [ "$(git -C searxng rev-parse HEAD)" != "$revision" ]; then
  echo 'Existing SearXNG checkout differs. Choose another VANE_SEARCH_HOME to install separately.' >&2
  exit 1
fi
if [ ! -f searxng/searx/limiter.toml ]; then
  echo 'Incomplete SearXNG checkout.' >&2
  exit 1
fi
if command -v uv >/dev/null; then
  if [ ! -x venv/bin/python ]; then
    uv venv --python 3.12 venv
  fi
  uv pip install --python venv/bin/python -r searxng/requirements.txt
else
  if [ ! -x venv/bin/python ]; then
    python3 -c 'import sys; sys.exit(not ((3,12) <= sys.version_info[:2] <= (3,13)))' || {
      echo 'Install uv or Python 3.12–3.13 with venv before running setup:search.' >&2
      exit 1
    }
    python3 -m venv venv
  fi
  if [ -f /etc/ssl/cert.pem ] && [ -z "${PIP_CERT:-}" ]; then
    export PIP_CERT=/etc/ssl/cert.pem
  fi
  venv/bin/python -m pip install -r searxng/requirements.txt
fi
echo 'SearXNG ready. Run pnpm dev to start both servers.'
