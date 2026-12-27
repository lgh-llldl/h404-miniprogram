FROM node:24-bookworm-slim
WORKDIR /app
COPY backend/db/package*.json backend/db/
RUN npm ci --prefix backend/db --omit=dev --ignore-scripts
COPY backend/db/*.js backend/db/
COPY backend/db/payment backend/db/payment
COPY backend/b-notify/*.js backend/b-notify/
COPY docs/contracts/schemas/event-envelope.schema.json docs/contracts/schemas/
COPY backend/db/migrations backend/db/migrations
COPY backend/mock/package*.json backend/mock/
RUN npm ci --prefix backend/mock --omit=dev --ignore-scripts
COPY backend/mock/*.js backend/mock/
COPY backend/mock/lib backend/mock/lib
COPY backend/deploy/*.js backend/deploy/
COPY pages/store/catalog.js pages/store/
COPY data/*.js data/
USER node
CMD ["node","backend/deploy/server.js"]
