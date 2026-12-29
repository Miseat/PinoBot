# PinoBot Linux 无头服务端多阶段 Dockerfile（基于 Node 24 LTS，非 root 运行）
FROM node:24-bookworm-slim AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.22.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/tools/package.json packages/tools/
COPY packages/adapters/package.json packages/adapters/
COPY packages/plugin-host/package.json packages/plugin-host/
COPY packages/webui/package.json packages/webui/
COPY apps/server/package.json apps/server/
COPY apps/desktop/package.json apps/desktop/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY apps ./apps
COPY marketplace-sample ./marketplace-sample

RUN pnpm build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PINOBOT_HOST=0.0.0.0 \
    PINOBOT_PORT=3210 \
    PINOBOT_DATA_DIR=/app/data \
    PINOBOT_SECRETS_DIR=/app/secrets \
    PINOBOT_PLUGINS_DIR=/app/user-plugins

RUN groupadd -r pinobot && useradd -r -g pinobot -m pinobot \
    && mkdir -p /app/data /app/secrets /app/user-plugins /app/workspaces \
    && chown -R pinobot:pinobot /app

COPY --from=builder --chown=pinobot:pinobot /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=pinobot:pinobot /app/node_modules ./node_modules
COPY --from=builder --chown=pinobot:pinobot /app/packages ./packages
COPY --from=builder --chown=pinobot:pinobot /app/apps/server ./apps/server
COPY --from=builder --chown=pinobot:pinobot /app/marketplace-sample ./marketplace-sample

USER pinobot
EXPOSE 3210

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PINOBOT_PORT||3210)+'/api/auth/check').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--no-warnings", "apps/server/dist/index.js"]
