# move-in-intake: Next.js + 커스텀 서버(server.mjs). 이미지 안에 비밀 값은 넣지 않는다 (모두 실행할 때 환경 변수로).
# 빌드: docker compose build   (VPS 의 1GB 메모리로는 next build 가 모자랄 수 있으니 작업자 PC 에서 만든다)
# Node 22 LTS (20 은 2026-04-30 에 지원 끝). 판까지 고정, 올릴 때는 이 줄과 deploy/nas/compose.local-test.yml 을 함께.
ARG NODE_IMAGE=node:22.23.5-bookworm-slim

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN npm install -g pnpm@12.21.0 --ignore-scripts && npm cache clean --force
COPY package.json pnpm-lock.yaml .npmrc ./
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM deps AS build
COPY . .
RUN pnpm exec next build

FROM deps AS prod-deps
RUN pnpm install --frozen-lockfile --ignore-scripts --prod

FROM ${NODE_IMAGE} AS run
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3471 \
    TRUSTED_PROXY_HOPS=1 \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=prod-deps --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/.next ./.next
COPY --chown=root:root package.json server.mjs next.config.mjs ./
COPY --chown=root:root src ./src
COPY --chown=root:root config ./config
COPY --chown=root:root content ./content
# 앱은 읽기만 한다 (데이터는 Postgres). 실행은 node 사용자로.
USER node
EXPOSE 3471
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3471)+'/admin/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.mjs"]
