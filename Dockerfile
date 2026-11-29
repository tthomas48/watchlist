FROM node:24-alpine

WORKDIR /usr/src/watchlist

RUN corepack enable

# supercronic drives the compose sweep sidecar's crontab (phase 5 —
# compose.hosted.yml). Pinned + sha1-checked per the release notes:
# https://github.com/aptible/supercronic/releases
ARG SUPERCRONIC_VERSION=v0.2.51
ARG SUPERCRONIC_SHA1=1692066e350a88ff4d7d6474fe3c7a6c41ec5e89
RUN wget -q "https://github.com/aptible/supercronic/releases/download/${SUPERCRONIC_VERSION}/supercronic-linux-amd64" \
        -O /usr/local/bin/supercronic \
 && echo "${SUPERCRONIC_SHA1}  /usr/local/bin/supercronic" | sha1sum -c - \
 && chmod +x /usr/local/bin/supercronic

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile --prod

COPY . .
RUN pnpm run build-ui

# Deployment defaults (docs/multitenant/PHASE5_DEPLOY_DOCS.md §1).
# BIND_HOST 0.0.0.0 is container-safe — Docker's published ports and the
# compose network control exposure; bare-metal or --network=host installs
# override it via --env-file. DATA_DIR names the volume the control-plane
# DB (meta.sqlite) and the per-account tenant DBs live under. NODE_ENV
# serves the built SPA from build/ via vite-express. `pnpm run start`
# boots the app; migrations run automatically (control plane at boot,
# each tenant DB on first open) — there is no migrate step.
ENV NODE_ENV=production \
    DATA_DIR=/usr/src/watchlist/data \
    BIND_HOST=0.0.0.0 \
    PORT=8000
VOLUME ["/usr/src/watchlist/data"]

CMD ["pnpm", "run", "start"]
