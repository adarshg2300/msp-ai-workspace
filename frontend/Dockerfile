FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json ./
COPY frontend/package.json ./frontend/
RUN npm install --no-audit --no-fund
COPY frontend ./frontend
ENV NEXT_TELEMETRY_DISABLED=1
ARG NEXT_PUBLIC_DEFAULT_APP_MODE=prod
ARG BACKEND_URL=http://backend:4000
ENV NEXT_PUBLIC_DEFAULT_APP_MODE=$NEXT_PUBLIC_DEFAULT_APP_MODE
ENV BACKEND_URL=$BACKEND_URL
RUN npm --prefix frontend run build \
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
ENV HOSTNAME="0.0.0.0"
RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs
COPY --from=builder --chown=nextjs:nodejs /app/frontend/.next/standalone ./
USER nextjs
EXPOSE 3000
CMD ["sh", "-c", "if [ -f ./frontend/server.js ]; then exec node ./frontend/server.js; else exec node ./server.js; fi"]
