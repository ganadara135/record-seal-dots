# syntax=docker/dockerfile:1
# RS-D0 MCP probe 서버 이미지
# 네이티브 의존성이 없어(node:sqlite 내장 모듈 사용) 빌드 도구가 필요 없다.

FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# esbuild(tsx, dev 전용)의 postinstall은 빌드에 불필요하므로 스크립트 없이 설치한다.
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:26-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
# named volume 마운트 시 node 사용자 소유가 되도록 사전 생성
RUN mkdir -p /data && chown node:node /data
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node tools ./tools
USER node
EXPOSE 8787
CMD ["node", "dist/server.js"]