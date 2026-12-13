#!/bin/sh
set -eu
command -v uv >/dev/null || { echo 'Install uv first (macOS: brew install uv).' >&2; exit 1; }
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
if [ ! -x venv/bin/python ]; then
  uv venv --python 3.12 venv
fi
uv pip install --python venv/bin/python -r searxng/requirements.txt
echo 'SearXNG ready. Run pnpm dev to start both servers.'
