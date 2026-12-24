FROM node:22-alpine

WORKDIR /app

COPY package.json server.mjs gathering.mjs limits.mjs ./
COPY public ./public

RUN mkdir -p /app/data \
  && chown -R node:node /app

ENV NODE_ENV=production
ENV PORT=3226
ENV MEET_DB=/app/data/gatherings.db

USER node
EXPOSE 3226

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3226/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--no-warnings", "server.mjs"]
