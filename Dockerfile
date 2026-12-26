# syntax=docker/dockerfile:1
# RS-D1 API 서버 이미지 (모노레포: contracts → core → api 빌드 순서)
# 네이티브 의존성이 없어(node:sqlite 내장 모듈 사용) 빌드 도구가 필요 없다.

FROM node:26-bookworm-slim AS build
WORKDIR /app
# 워크스페이스 매니페스트 먼저 복사 (레이어 캐싱)
# — npm ci는 lockfile의 전체 워크스페이스(apps/witness 포함) 검증을 위해
#   매니페스트 복사가 필요하다 (RS-D3: witness는 별도 이미지로 빌드되지만
#   lockfile 정합성 때문에 여기에서도 매니페스트만 복사한다).
#   RS-D4 S2: apps/portal(React+Vite) 매니페스트 추가 — api 이미지가
#   portal dist를 함께 포함한다 (same-origin 정적 호스팅, compose 무변경).
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/witness/package.json apps/witness/
COPY apps/portal/package.json apps/portal/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
RUN npm ci --ignore-scripts
COPY tsconfig.base.json ./
COPY apps/api/tsconfig.json apps/api/
COPY apps/portal/tsconfig.json apps/portal/
COPY packages/contracts/tsconfig.json packages/contracts/
COPY packages/core/tsconfig.json packages/core/
COPY packages/contracts/src packages/contracts/src
COPY packages/core/src packages/core/src
COPY apps/api/src apps/api/src
COPY apps/portal/index.html apps/portal/
COPY apps/portal/vite.config.ts apps/portal/
COPY apps/portal/src apps/portal/src
# api 이미지는 contracts → core → api → portal만 빌드한다 (witness는 Dockerfile.witness).
RUN npm run build -w @rs-dots/contracts && npm run build -w @rs-dots/core && npm run build -w @rs-dots/api && npm run build -w @rs-dots/portal && npm prune --omit=dev

FROM node:26-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
# named volume 마운트 시 node 사용자 소유가 되도록 사전 생성
RUN mkdir -p /data && chown node:node /data
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps ./apps
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/package.json ./
COPY --chown=node:node tools ./tools
COPY --chown=node:node db ./db
USER node
EXPOSE 8787
CMD ["node", "apps/api/dist/server.js"]