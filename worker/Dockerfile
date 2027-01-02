FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium && rm -rf /var/lib/apt/lists/*
WORKDIR /worker
RUN install -d -m 0700 -o node -g node /queue
ARG PLAYWRIGHT_VERSION=1.56.1
RUN npm install --omit=dev "playwright-core@${PLAYWRIGHT_VERSION}"
COPY worker/render.mjs .
USER node
CMD ["node","render.mjs"]
