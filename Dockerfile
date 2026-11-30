FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY public ./public
USER node
ENV HOST=0.0.0.0 DATA_DIR=memory:// PUBLIC_DEMO=true
EXPOSE 3100
CMD ["node", "src/index.ts"]
