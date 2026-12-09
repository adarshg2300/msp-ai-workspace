# =============================================================================
# MSP AI WORKSPACE — Production Docker Image (Render Single-Service Friendly)
# Runs decoupled Backend (:4000) + Frontend (:3000/$PORT) inside one container.
# For multi-container setups, use backend/Dockerfile & frontend/Dockerfile.
# =============================================================================

FROM node:20-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY package.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm install --no-audit --no-fund

FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY backend ./backend
COPY frontend ./frontend
COPY scripts ./scripts

ENV NEXT_TELEMETRY_DISABLED=1
ARG NEXT_PUBLIC_DEFAULT_APP_MODE=prod
ENV NEXT_PUBLIC_DEFAULT_APP_MODE=$NEXT_PUBLIC_DEFAULT_APP_MODE
ENV BACKEND_URL=http://127.0.0.1:4000
RUN npm --prefix backend run build && npm --prefix frontend run build \
 && if [ -f /app/frontend/.next/standalone/frontend/server.js ]; then \
      TARGET_DIR=/app/frontend/.next/standalone/frontend; \
    else \
      TARGET_DIR=/app/frontend/.next/standalone; \
    fi \
 && mkdir -p "$TARGET_DIR/.next" \
 && rm -rf "$TARGET_DIR/.next/static" \
 && cp -r /app/frontend/.next/static "$TARGET_DIR/.next/static" \
 && ( [ -d /app/frontend/public ] && cp -r /app/frontend/public "$TARGET_DIR/public" || true ) \
 && ls -la "$TARGET_DIR/.next/static/css"

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV BACKEND_PORT=4000
ENV BACKEND_URL=http://127.0.0.1:4000
ENV HOSTNAME="0.0.0.0"

RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/backend/dist ./backend/dist
COPY --from=builder --chown=nextjs:nodejs /app/backend/db ./backend/db
COPY --from=builder --chown=nextjs:nodejs /app/backend/scripts ./backend/scripts
COPY --from=builder --chown=nextjs:nodejs /app/frontend/.next/standalone ./frontend-server
COPY --from=builder --chown=nextjs:nodejs /app/scripts/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD sh -c 'wget --no-verbose --tries=1 --spider "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1'

CMD ["/app/docker-entrypoint.sh"]
