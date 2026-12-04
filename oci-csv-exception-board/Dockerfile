FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.server.json ./
COPY frontend frontend
COPY backend backend
COPY db db
COPY functions/src functions/src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=8080 DB_INIT=false
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules node_modules
COPY --from=build --chown=node:node /app/dist/backend dist/backend
COPY --from=build --chown=node:node /app/dist/db dist/db
COPY --from=build --chown=node:node /app/frontend/dist frontend/dist
COPY --chown=node:node db/schema.sql db/schema.sql
USER node
EXPOSE 8080
CMD ["node", "dist/backend/src/index.js"]
