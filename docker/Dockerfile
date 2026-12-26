# Production images. Build from the repository root: docker build -f docker/Dockerfile --target api .
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS workspace
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/api-client/package.json ./packages/api-client/
COPY packages/auth-better-auth/package.json ./packages/auth-better-auth/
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
# optional authentication backends: AUTH_BACKENDS lists the ones the image installs (`token` alone
# by default, which needs nothing), and the API imports the one AUTH_BACKEND chooses from
# node_modules, where the link below puts it; it finds its migrations next to its own code. A
# backend the image was built without makes the API stop at start (`auth.backend.missing`). What
# only type checking reads goes: declaration files, source maps, Effect's TypeScript sources, and
# TypeScript itself (a peer of Elysia that nothing imports at runtime).
FROM workspace AS api-plugins
ARG AUTH_BACKENDS=token
RUN case ",${AUTH_BACKENDS}," in \
      *,better-auth,*) backends="@neotamia/ntplatform-auth-better-auth" ;; \
      *) backends="" ;; \
    esac \
    && rm -rf node_modules apps/*/node_modules packages/*/node_modules plugins/*/node_modules \
    && bun install --frozen-lockfile --ignore-scripts --production --filter './plugins/*' \
        ${backends:+--filter "$backends"} \
    && mkdir -p /app/selected/packages \
    && if [ -n "$backends" ]; then \
        mkdir -p node_modules/@neotamia \
        && ln -s ../../packages/auth-better-auth node_modules/@neotamia/ntplatform-auth-better-auth \
        && cp -R packages/auth-better-auth packages/http packages/database packages/core packages/contracts \
            /app/selected/packages/ \
        && rm -rf /app/selected/packages/*/tests; \
    fi \
    && cd node_modules/.bun \
    && rm -rf typescript@* @typescript+* bun-types@* @types+* effect@*/node_modules/effect/src \
    && find . -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \) -delete

FROM runtime AS api
COPY --from=api-build --chown=bun:bun /app/apps/api/dist ./dist
COPY --from=api-build --chown=bun:bun /app/packages/database/migrations ./migrations
# The workspace packages the plugins link to (the SDK) and the store their links point to, then the
# packages of the backends AUTH_BACKENDS installed (none by default). Owned by root: the API reads
# this code and never writes it.
COPY --from=api-plugins /app/node_modules ./node_modules
COPY --from=api-plugins /app/packages/sdk ./packages/sdk
COPY --from=api-plugins /app/selected/ ./
COPY --from=api-plugins /app/plugins ./plugins
# The image trusts the plugins it ships by id: a directory mounted over /app/plugins is not trusted
# as a whole, only the ids listed (see deploy/README.md). List the ids of your own plugins here.
ENV PLUGINS_DIR=/app/plugins PLUGINS_ALLOW_IDS=example
USER bun
EXPOSE 8080
CMD ["bun", "dist/index.js"]

FROM workspace AS web-build
# The API's authentication backend, which decides the dashboard's sign-in: `token` or `better-auth`.
ARG AUTH_BACKEND=token
ENV AUTH_BACKEND=${AUTH_BACKEND}
# Generates the dashboard layer's .nuxt/tsconfig.json, which Vite reads for the layer's files.
RUN bun --filter @neotamia/ntplatform-dashboard build
WORKDIR /app/apps/web
RUN bun --bun run build

FROM runtime AS web
COPY --from=web-build --chown=bun:bun /app/apps/web/.output ./.output
USER bun
EXPOSE 3000
CMD ["bun", ".output/server/index.mjs"]
