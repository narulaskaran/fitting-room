# Fitting Room server. The model backend is the host's Codex CLI and login,
# mounted at runtime (see README "Running in Docker"); nothing private is baked in.
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY serve.mjs product.mjs agent.mjs notes.mjs ./
COPY public ./public
ENV NODE_ENV=production PORT=8764
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "serve.mjs"]
