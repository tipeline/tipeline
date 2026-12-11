FROM node:25@sha256:78839ac448c23517f8eab2e8f7943d9b4f73979eb7f8bed2c73dbf72ff869e7b

WORKDIR /app

COPY package*.json ./
COPY packages/ ./packages/
COPY apps/core/ ./apps/core/

RUN npm ci --ignore-scripts
RUN npm rebuild better-sqlite3
RUN npm -w packages/types run build
RUN npm -w packages/utils run build
RUN npm -w packages/schemas run build
RUN npm -w apps/core run build

ENV TIPELINE_IPC_SOCKET_ROOT=/tmp/tipeline/

RUN mkdir -p /tmp/tipeline

CMD ["node", "apps/core/dist/engine/Server.js"]
