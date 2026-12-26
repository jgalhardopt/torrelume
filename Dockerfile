# syntax=docker/dockerfile:1
#
# The app's image: `docker compose up --build` uses it (docker-compose.yml), and it runs alone against a
# Supabase project too. The public values below are fixed when it is built; everything else, the
# secrets included, comes from the environment of the running container.
#
#   docker build --build-arg NEXT_PUBLIC_SITE_URL=https://app.example.com \
#     --build-arg NEXT_PUBLIC_SUPABASE_URL=… --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=… .

FROM node:22.24.0-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

# ---- deps ----------------------------------------------------------------
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# ---- build ---------------------------------------------------------------
FROM base AS builder
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_OUTPUT_STANDALONE=1
# NEXT_PUBLIC_* values are inlined into the browser bundle at build time, and `.env` files are kept
# out of the build context (.dockerignore), so they come as build args. All of them are public by
# design; never pass a server secret this way.
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_FLAG_REALTIME
ARG NEXT_PUBLIC_KANBAN_TASK_URL
ARG NEXT_PUBLIC_LOGO_URL
# The language of the one page that is made at build time: the crash page. Everything else reads the
# running container's APP_LOCALE.
ARG APP_LOCALE
# Build identity for the "new version" prompt (git short SHA + build time). Empty = feature off.
ARG BUILD_ID=""
ENV NEXT_PUBLIC_BUILD_ID=${BUILD_ID} \
    NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL} \
    NEXT_PUBLIC_SUPABASE_URL=${NEXT_PUBLIC_SUPABASE_URL} \
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY} \
    NEXT_PUBLIC_FLAG_REALTIME=${NEXT_PUBLIC_FLAG_REALTIME} \
    NEXT_PUBLIC_KANBAN_TASK_URL=${NEXT_PUBLIC_KANBAN_TASK_URL} \
    NEXT_PUBLIC_LOGO_URL=${NEXT_PUBLIC_LOGO_URL} \
    APP_LOCALE=${APP_LOCALE}
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
# The licences of what the image carries. The standalone output copies libvips (LGPL, through sharp) without
# its licence notes; NOTICE names the sources. sharp's WebAssembly build, traced too, is never loaded here.
RUN rm -rf .next/standalone/node_modules/@img/sharp-wasm32 \
  && mkdir -p /licenses \
  && for f in LICENSE NOTICE licenses/*; do [ ! -f "$f" ] || cp "$f" /licenses/; done \
  && for d in node_modules/@img/sharp-libvips-*; do [ ! -f "$d/README.md" ] || cp "$d/README.md" "/licenses/$(basename "$d").md"; done

# ---- runtime -------------------------------------------------------------
FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder /licenses ./licenses
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

CMD ["node", "server.js"]
