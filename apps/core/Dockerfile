FROM node:24@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624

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
