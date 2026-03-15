# ──────────────────────────────────────────────
# Stage 1: Build
# ──────────────────────────────────────────────
FROM node:22-bookworm-slim AS builder

# Install pnpm
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate

WORKDIR /build

# Install dependencies (cache layer)
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# Build
COPY tsconfig.json ./
COPY src/ ./src/
COPY bin/ ./bin/
RUN pnpm build

# Prune to production deps only
RUN pnpm prune --prod

# ──────────────────────────────────────────────
# Stage 2: Production runner
# ──────────────────────────────────────────────
FROM node:22-bookworm-slim AS runner

# Install Claude Code CLI globally
RUN npm install -g @anthropic-ai/claude-code

# Create non-root user
RUN groupadd --gid 1001 teleclaude \
 && useradd --uid 1001 --gid teleclaude --shell /bin/bash --create-home teleclaude

# Create data directory with correct ownership
RUN mkdir -p /home/teleclaude/.teleclaude \
 && chown -R teleclaude:teleclaude /home/teleclaude/.teleclaude \
 && chmod 700 /home/teleclaude/.teleclaude

WORKDIR /app

# Copy built artefacts from builder
COPY --from=builder --chown=teleclaude:teleclaude /build/dist ./dist
COPY --from=builder --chown=teleclaude:teleclaude /build/node_modules ./node_modules
COPY --from=builder --chown=teleclaude:teleclaude /build/package.json ./package.json

USER teleclaude

# Health check: verify the health file written by the bot on startup
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD test -f /home/teleclaude/.teleclaude/health || exit 1

CMD ["node", "dist/bin/teleclaude.js", "start"]
