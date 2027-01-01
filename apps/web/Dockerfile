# syntax=docker/dockerfile:1
# Build from monorepo root:
# docker build -f apps/web/Dockerfile --build-arg BLASTMESH_COMMIT=$(git rev-parse HEAD) -t blastmesh-web .

FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
COPY packages/probe/package.json ./packages/probe/package.json
RUN pnpm install --frozen-lockfile
COPY apps/web ./apps/web
# Shown next to the version
ARG BLASTMESH_COMMIT=""
RUN pnpm --filter @blastmesh/web build && pnpm --filter @blastmesh/web deploy --prod /out

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATABASE_PATH=/data/blastmesh.db

RUN mkdir -p /data && chown node:node /data

COPY --from=build --chown=node:node /repo/apps/web/.output ./.output
COPY --from=build --chown=node:node /repo/apps/web/drizzle ./drizzle
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/package.json ./package.json

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", ".output/server/index.mjs"]
