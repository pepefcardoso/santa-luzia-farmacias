FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
ENV COREPACK_HOME=/usr/local/share/corepack
FROM base AS dependencies
WORKDIR /app
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* ./
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate && chmod -R a+rX "$COREPACK_HOME" \
  && pnpm i --frozen-lockfile

FROM base AS builder
WORKDIR /app
COPY --from=dependencies /usr/local/share/corepack /usr/local/share/corepack
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate && chmod -R a+rX "$COREPACK_HOME" \
  && pnpm build

# F1-09: Non-root tools stage for forward-only migrations and admin scripts (offline pnpm, no server CMD, no EXPOSE)
FROM builder AS tools
ARG APP_VERSION=0.2.0
ARG APP_COMMIT_SHA=unknown
ENV APP_VERSION=$APP_VERSION
ENV APP_COMMIT_SHA=$APP_COMMIT_SHA
ENV NEXT_TELEMETRY_DISABLED=1
RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* \
  && chown -R nextjs:nodejs /app \
  && chmod -R a+rX "$COREPACK_HOME"
USER nextjs

FROM base AS runner
WORKDIR /app
ARG APP_VERSION=0.2.0
ARG APP_COMMIT_SHA=unknown
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV APP_VERSION=$APP_VERSION
ENV APP_COMMIT_SHA=$APP_COMMIT_SHA
RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# F2-03: Ensure mount point exists and is owned by nextjs:nodejs so newly created named volumes inherit write permissions
RUN mkdir -p /app/uploads && chown nextjs:nodejs /app/uploads
USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
CMD ["node", "server.js"]
