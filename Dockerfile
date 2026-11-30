FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY scripts/seed-database.mjs ./scripts/seed-database.mjs
COPY src ./src
COPY public ./public
RUN mkdir /app/demo-data && chown node:node /app/demo-data
USER node
RUN node scripts/seed-database.mjs /app/demo-data
ENV HOST=0.0.0.0 DATA_DIR=/app/demo-data PUBLIC_DEMO=true
EXPOSE 3100
CMD ["node", "--max-old-space-size=128", "--liftoff-only", "src/index.ts"]
