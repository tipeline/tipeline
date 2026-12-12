FROM node:24@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624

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
