# Production images. Build from the repository root: docker build -f docker/Dockerfile --target api .
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS workspace
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/api-client/package.json ./packages/api-client/
COPY packages/cache-memory/package.json ./packages/cache-memory/
COPY packages/cache-redis/package.json ./packages/cache-redis/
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

# The plugins the image ships, with their production dependencies only. The bundled API does not
# contain them: the loader imports them from PLUGINS_DIR at runtime. Nor does it contain the
# optional cache backends: it imports the one CACHE_BACKEND chooses from node_modules, and only the
# ones CACHE_BACKENDS lists are installed (`memory`, in the bundle, always works). What only type
# checking reads goes: declaration files, source maps, Effect's TypeScript sources, and TypeScript
# itself (a peer of Elysia that nothing imports at runtime). `shipped/packages` holds the workspace
# packages the image keeps; their links point into node_modules from where the image puts them.
FROM workspace AS api-plugins
ARG CACHE_BACKENDS=memory
RUN set -eu; \
    filters=""; redis=false; \
    for backend in $(echo "$CACHE_BACKENDS" | tr ',' ' '); do \
      case "$backend" in \
        memory) ;; \
        redis) redis=true; filters="$filters --filter @neotamia/ntplatform-cache-redis" ;; \
        *) echo "Unknown cache backend in CACHE_BACKENDS: $backend (memory, redis)" >&2; exit 1 ;; \
      esac; \
    done; \
    rm -rf node_modules apps/*/node_modules packages/*/node_modules plugins/*/node_modules; \
    bun install --frozen-lockfile --ignore-scripts --production --filter './plugins/*' $filters; \
    mkdir -p shipped/packages; \
    cp -R packages/sdk shipped/packages/; \
    if [ "$redis" = true ]; then \
      mkdir -p node_modules/@neotamia; \
      ln -s ../../packages/cache-redis node_modules/@neotamia/ntplatform-cache-redis; \
      cp -R packages/cache-redis shipped/packages/; \
    fi; \
    cd node_modules/.bun; \
    rm -rf typescript@* @typescript+* bun-types@* @types+* effect@*/node_modules/effect/src; \
    find . -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \) -delete

FROM runtime AS api
COPY --from=api-build --chown=bun:bun /app/apps/api/dist ./dist
COPY --from=api-build --chown=bun:bun /app/packages/database/migrations ./migrations
# The workspace packages the plugins and the chosen cache backends link to (the SDK, cache-redis),
# and the store their links point to. Owned by root: the API reads this code and never writes it.
COPY --from=api-plugins /app/node_modules ./node_modules
COPY --from=api-plugins /app/shipped/packages ./packages
COPY --from=api-plugins /app/plugins ./plugins
# The image trusts the plugins it ships by id: a directory mounted over /app/plugins is not trusted
# as a whole, only the ids listed (see deploy/README.md). List the ids of your own plugins here.
ENV PLUGINS_DIR=/app/plugins PLUGINS_ALLOW_IDS=example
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
