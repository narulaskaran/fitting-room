FROM node:24-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim
# compose.preview.yaml adds Chromium, so setup previews can be rendered for an agent.
ARG PREVIEW_BROWSER=0
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates $([ "$PREVIEW_BROWSER" = 1 ] && echo chromium) \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
ARG CODEX_VERSION=0.177.4
RUN npm ci --omit=dev \
  && npm i -g "@openai/codex@${CODEX_VERSION}" \
  && npm cache clean --force \
  && install -d -m 0700 -o node -g node /data /data/codex /queue
COPY --from=builder /app/dist ./dist
COPY public ./public
ENV NODE_ENV=production PORT=8764 FITTING_ROOM_HOST=0.0.0.0 CODEX_HOME=/data/codex
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server/serve.js"]
