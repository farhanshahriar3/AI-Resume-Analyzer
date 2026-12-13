
FROM node:22-bookworm-slim

WORKDIR /app

RUN npm install --global pnpm@12.29.0

COPY . .

RUN pnpm install --frozen-lockfile

RUN pnpm --filter @workspace/resume-analyzer build \
    && pnpm --filter @workspace/api-server build

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "--enable-source-maps", "artifacts/api-server/dist/index.mjs"]
