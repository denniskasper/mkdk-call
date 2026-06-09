# syntax=docker/dockerfile:1

# ── Build stage: install deps, build client (Vite) + server (esbuild bundle) ──
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
# Install dependencies against the lockfile first (better layer caching).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# ── Runtime stage: just Node + the built artifacts (no node_modules needed:
#    the server is bundled and the client is static) ──
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV SIGNALING_PORT=8080
COPY --from=build /app/dist ./dist
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://localhost:'+(process.env.SIGNALING_PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]
