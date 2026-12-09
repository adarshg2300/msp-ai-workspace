FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json ./
COPY backend/package.json ./backend/
RUN npm install --no-audit --no-fund
COPY backend ./backend
RUN npm --prefix backend run build

FROM node:20-alpine AS runner
WORKDIR /app/backend
ENV NODE_ENV=production
ENV BACKEND_PORT=4000
RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 mspapi
COPY --from=builder /app/node_modules /app/node_modules
COPY --from=builder --chown=mspapi:nodejs /app/backend/dist ./dist
COPY --from=builder --chown=mspapi:nodejs /app/backend/db ./db
COPY --from=builder --chown=mspapi:nodejs /app/backend/scripts ./scripts
USER mspapi
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD sh -c 'wget --no-verbose --tries=1 --spider "http://127.0.0.1:${BACKEND_PORT:-4000}/api/health" || exit 1'
CMD ["node", "dist/server.cjs"]
