FROM node:22-alpine AS docs-builder
WORKDIR /docs-site
RUN corepack enable && corepack prepare pnpm@10.34.1 --activate
COPY docs-site/package.json docs-site/pnpm-lock.yaml docs-site/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY docs-site/ ./
RUN pnpm exec fumadocs-mdx && pnpm build

FROM oven/bun:1.3.10-alpine AS builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --network-concurrency=4
COPY . .
COPY --from=docs-builder /docs-site/out ./public/docs
RUN bun run build

FROM node:22-alpine
WORKDIR /app
COPY --from=builder /app/.output ./.output
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
