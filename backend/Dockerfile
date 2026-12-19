FROM node:22-bookworm
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts tsconfig.json ./
COPY prisma/ ./prisma/
COPY src/ ./src/
COPY simulate.mjs ./
RUN npm ci --include=dev --no-audit --no-fund && npm run build && npm cache clean --force
RUN chown node:node /app
USER node
ENV NODE_ENV=production
CMD ["node", "dist/server.js"]
