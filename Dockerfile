# syntax=docker/dockerfile:1
FROM node:24-trixie-slim AS dependencies
WORKDIR /home/vane
RUN npm install --global pnpm@11.14.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/
COPY packages/pdf/package.json ./packages/pdf/
RUN pnpm install --frozen-lockfile

FROM dependencies AS builder
ENV NEXT_TELEMETRY_DISABLED=1
COPY tsconfig.base.json ./
COPY apps/web ./apps/web
COPY packages/pdf ./packages/pdf
RUN pnpm build && test -f apps/web/.next/standalone/apps/web/server.js

# Trixie's Python 3.13 supports the same checkout and requirements as pnpm setup:search.
FROM node:24-trixie-slim AS search
ENV VANE_SEARCH_HOME=/opt/searxng
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git python3-venv
COPY scripts/setup-search.sh /tmp/setup-search.sh
RUN sh /tmp/setup-search.sh \
    && cd /opt/searxng/searxng \
    && ../venv/bin/python -m pip install --no-cache-dir waitress==3.0.2 \
    && ../venv/bin/python searx/version.py freeze \
    && rm -rf .git

FROM node:24-trixie-slim AS runtime
WORKDIR /home/vane
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 \
    DATA_DIR=/home/vane HOSTNAME=0.0.0.0 PORT=3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Install Chromium with the lockfile's CLI without shipping the build dependencies.
RUN --mount=type=bind,from=dependencies,source=/home/vane,target=/workspace \
    apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates fonts-noto-cjk tini curl gosu python3 \
    && node /workspace/apps/web/node_modules/playwright/cli.js install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /home/vane/data /home/vane/uploads

COPY --from=builder /home/vane/apps/web/.next/standalone/ ./

RUN useradd --system --user-group --create-home --home-dir /var/lib/searxng searxng
COPY --from=search /opt/searxng/ /opt/searxng/
COPY --from=search /opt/searxng/searxng/searx/limiter.toml /etc/searxng/limiter.toml
COPY scripts/searxng.local.yml /etc/searxng/settings.yml
COPY --chmod=755 entrypoint.sh ./
ENV SEARXNG_API_URL=http://127.0.0.1:8080
EXPOSE 3000
ENTRYPOINT ["tini", "-g", "--"]
CMD ["/home/vane/entrypoint.sh"]
