# syntax=docker/dockerfile:1
# Build from monorepo root: docker build -f packages/probe/Dockerfile -t blastmesh-probe .

FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

FROM base AS build
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
COPY packages/probe/package.json ./packages/probe/package.json
RUN pnpm install --frozen-lockfile --filter @blastmesh/probe...
COPY packages/sdk ./packages/sdk
COPY packages/probe ./packages/probe
RUN pnpm --filter @blastmesh/sdk build && pnpm --filter @blastmesh/probe build && pnpm --filter @blastmesh/probe deploy --prod /out

FROM node:24-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
ENV BLASTMESH_URL=http://web:3000
ENV PROBE_HEALTH_HOST=0.0.0.0
ENV PROBE_HEALTH_PORT=3001

COPY --from=build --chown=node:node /out/dist ./dist
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/package.json ./package.json

USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
