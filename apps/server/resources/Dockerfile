FROM node:24@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f

WORKDIR /app

COPY package*.json ./
COPY packages/ ./packages/
COPY apps/server/ ./apps/server/

RUN npm ci --ignore-scripts
RUN npm rebuild better-sqlite3
# Core's socket location comes from @tipeline/utils (which needs @tipeline/types).
RUN npm -w packages/types run build
RUN npm -w packages/utils run build
# The Server runs the assistant itself (@tipeline/agent).
RUN npm -w packages/agent run build
RUN npm -w apps/server run build

ENV TIPELINE_IPC_SOCKET_ROOT=/tmp/tipeline/
ENV TIPELINE_SERVER_PORT=4001
ENV TIPELINE_SERVER_DB_PATH=/data/server.db

RUN mkdir -p /tmp/tipeline /data

CMD ["node", "apps/server/dist/index.js"]
