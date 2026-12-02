FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY prisma/ ./prisma/
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

RUN npm run db:generate

COPY scripts/bootstrapAdmin.js ./scripts/bootstrapAdmin.js
COPY scripts/bootstrapPrompts.js ./scripts/bootstrapPrompts.js
COPY scripts/cleanupAudio.js ./scripts/cleanupAudio.js
COPY src/ ./src/
COPY public/ ./public/
RUN mkdir -p uploads /data/eden-voice/audio && chown -R node:node uploads /data/eden-voice && chmod 700 uploads /data/eden-voice/audio
VOLUME ["/data/eden-voice/audio"]

USER node

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/health', { signal: AbortSignal.timeout(4000) }).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# O EasyPanel injeta as variáveis em runtime; não depende de arquivo .env.
CMD ["node", "src/server.js"]
