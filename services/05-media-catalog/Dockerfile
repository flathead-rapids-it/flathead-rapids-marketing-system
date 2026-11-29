# Build from the REPO ROOT (the service imports workspace packages in packages/):
#   docker build -f services/05-media-catalog/Dockerfile .
FROM node:22-alpine AS builder
WORKDIR /app

# Install first, from manifests only, so this layer caches until deps change.
# Every workspace manifest must be present for `npm ci` to match the lockfile.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/auth-middleware/package.json packages/auth-middleware/
COPY packages/event-schemas/package.json packages/event-schemas/
COPY packages/db/package.json packages/db/
COPY packages/lambda-http/package.json packages/lambda-http/
COPY apps/upload-portal/package.json apps/upload-portal/
COPY services/01-identity/package.json services/01-identity/
COPY services/02-media-ingest/package.json services/02-media-ingest/
COPY services/03-media-guard/package.json services/03-media-guard/
COPY services/04-consent-rights/package.json services/04-consent-rights/
COPY services/05-media-catalog/package.json services/05-media-catalog/
# Install only what this image needs (not the Next.js portal's dependencies).
RUN npm ci --ignore-scripts -w @frys/auth-middleware -w @frys/event-schemas -w @frys/db -w @frys/lambda-http -w @frys/media-catalog

# Source: shared packages plus this one service only.
COPY packages ./packages
COPY services/05-media-catalog ./services/05-media-catalog

# Shared packages first, then the service. Then reinstall production dependencies only
# (npm prune would pull the other workspaces back in).
RUN npm run build -w @frys/auth-middleware -w @frys/event-schemas -w @frys/db -w @frys/lambda-http \
 && npm run build -w @frys/media-catalog \
 && rm -rf node_modules \
 && npm ci --omit=dev --ignore-scripts -w @frys/auth-middleware -w @frys/event-schemas -w @frys/db -w @frys/lambda-http -w @frys/media-catalog

FROM node:22-alpine AS runner
ENV NODE_ENV=production
WORKDIR /app

# node_modules holds symlinks into packages/, so copy packages/ too.
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/services/05-media-catalog/package.json ./services/05-media-catalog/package.json
COPY --from=builder /app/services/05-media-catalog/dist ./services/05-media-catalog/dist

USER node
WORKDIR /app/services/05-media-catalog
EXPOSE 3005
CMD ["node", "dist/index.js"]
