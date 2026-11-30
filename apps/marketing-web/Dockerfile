# syntax=docker/dockerfile:1
# ===========================================================================
# Production image for apps/marketing-web (the public landing site, Next.js) —
# the repo's FIFTH Dockerfile, deliberately a near-copy of apps/admin-web/Dockerfile
# rather than a fresh design. Build from the REPO ROOT:
#
#   docker build -f apps/marketing-web/Dockerfile -t badabhai-marketing-web .
#
# WHY THE REPO ROOT: marketing-web imports @badabhai/design-tokens (tokens.css
# via src/styles/tokens.css), and Next's standalone output tracing needs to see
# real paths through pnpm's symlinked node_modules. .dockerignore keeps
# node_modules / dist / .next / .git out of the context.
#
# NEXT_PUBLIC_* ARE BAKED AT `next build` TIME, NOT READ AT CONTAINER START
# (same trap as apps/payer-web/Dockerfile). The two portal URLs below are the
# ONLY public values this app reads:
#   NEXT_PUBLIC_PAYER_URL -> Company portal (PORTALS.payerUrl)
#   NEXT_PUBLIC_ADMIN_URL -> Admin login (PORTALS.adminLoginUrl)
# Both have sslip.io fallbacks in src/site-config.ts, so an empty/unset ARG is
# SAFE (falls back). The RUN below still `unset`s empty ones so an absent CI
# secret never bakes an empty string into the client bundle.
# Set them by exporting MARKETING_WEB_NEXT_PUBLIC_PAYER_URL /
# MARKETING_WEB_NEXT_PUBLIC_ADMIN_URL as repository secrets (non-sensitive
# config values, stored as secrets for consistency with payer-web).
# ===========================================================================

# ---- builder: install workspace deps + build marketing-web ----
FROM node:22-bookworm-slim AS builder
ENV CI=true \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile

ARG NEXT_PUBLIC_PAYER_URL
ARG NEXT_PUBLIC_ADMIN_URL
RUN set -e; \
    [ -n "$NEXT_PUBLIC_PAYER_URL" ] || unset NEXT_PUBLIC_PAYER_URL; \
    [ -n "$NEXT_PUBLIC_ADMIN_URL" ] || unset NEXT_PUBLIC_ADMIN_URL; \
    pnpm --filter @badabhai/marketing-web... build

# ---- runtime: minimal Node + the standalone server output ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3004 \
    HOSTNAME=0.0.0.0
WORKDIR /app
# NOTE: marketing-web uses distDir ".next-build" for production builds (see
# next.config.mjs — dev keeps `.next` so `pnpm build` while `pnpm dev` runs
# does not kill the dev server). Standalone output therefore lives under
# .next-build, not .next like payer-web/admin-web.
COPY --from=builder /app/apps/marketing-web/public ./apps/marketing-web/public
COPY --from=builder /app/apps/marketing-web/.next-build/standalone ./
COPY --from=builder /app/apps/marketing-web/.next-build/static ./apps/marketing-web/.next-build/static

# ---- build identity (#965): which build is actually running? ----
# Same wiring as apps/api, apps/payer-web, apps/admin-web: the commit sha is
# knowable only at image-build time (no .git in the runtime container), so it
# arrives as a build arg and is promoted to an ENV; src/app/health/route.ts
# reads process.env.GIT_COMMIT_SHA per request and reports it as "build".
# Declared in the RUNTIME stage only so it never enters `next build`'s env.
# Unset/empty is SAFE: the route maps "" to "unknown", never failing.
# PLACED AFTER THE COPYs so a new sha re-runs only this layer.
ARG GIT_COMMIT_SHA
ENV GIT_COMMIT_SHA=${GIT_COMMIT_SHA}
EXPOSE 3004
USER node
CMD ["node", "apps/marketing-web/server.js"]
