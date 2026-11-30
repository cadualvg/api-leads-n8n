FROM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM ghcr.io/n8n-io/n8n:2.23.4

USER root
RUN mkdir -p /home/node/leads-demo && chown node:node /home/node/leads-demo
USER node

WORKDIR /home/node/leads-demo
COPY --from=dependencies --chown=node:node /app/ ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node n8n/lead-delivery.json ./n8n/lead-delivery.json
COPY --chown=node:node scripts/start-container.mjs ./scripts/start-container.mjs
RUN node scripts/start-container.mjs --prepare

EXPOSE 3100
ENTRYPOINT ["tini", "--", "node", "--max-old-space-size=96", "scripts/start-container.mjs"]
