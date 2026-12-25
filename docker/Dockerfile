# Production images. Build from the repository root: docker build -f docker/Dockerfile --target api .
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS workspace
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/api-client/package.json ./packages/api-client/
COPY packages/config/package.json ./packages/config/
COPY packages/core/package.json ./packages/core/
COPY packages/dashboard/package.json ./packages/dashboard/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/http/package.json ./packages/http/
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/test-utils/package.json ./packages/test-utils/
COPY plugins/example/package.json ./plugins/example/
RUN bun install --frozen-lockfile --ignore-scripts
COPY . .
RUN bun --filter @neotamia/ntplatform-contracts build

FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update \
    && apt-get upgrade --yes \
    && apt-get install --yes --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

FROM workspace AS api-build
RUN bun --filter @neotamia/ntplatform-api build

FROM runtime AS api
COPY --from=api-build --chown=bun:bun /app/apps/api/dist ./dist
COPY --from=api-build --chown=bun:bun /app/packages/database/migrations ./migrations
USER bun
EXPOSE 8080
CMD ["bun", "dist/index.js"]

FROM workspace AS web-build
# Generates the dashboard layer's .nuxt/tsconfig.json, which Vite reads for the layer's files.
RUN bun --filter @neotamia/ntplatform-dashboard build
WORKDIR /app/apps/web
RUN bun --bun run build

FROM runtime AS web
COPY --from=web-build --chown=bun:bun /app/apps/web/.output ./.output
USER bun
EXPOSE 3000
CMD ["bun", ".output/server/index.mjs"]
