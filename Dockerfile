FROM node:24-bookworm-slim AS frontend

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.js tsconfig.json ./
COPY server/ ./server/
COPY src/ ./src/
ARG VITE_GATEWAY_PROJECT_API_URL
RUN npm run build

FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    GATEWAY_HOST=0.0.0.0 \
    GATEWAY_DATA_DIR=/app/data \
    PORT=4178

RUN install -d -m 0700 -o node -g node /app/data
COPY package.json main.mjs ./
COPY server/ ./server/
COPY --from=frontend /app/dist/ ./dist/

USER node
EXPOSE 4178
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz', { signal: AbortSignal.timeout(4000) }).then(response => { if (!response.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; })"]

CMD ["node", "main.mjs"]
