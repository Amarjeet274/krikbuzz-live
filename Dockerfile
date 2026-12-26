FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN npm ci
COPY . .
RUN npm run build
FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package*.json ./
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/client/package.json ./client/
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/server/src ./server/src
COPY --from=build /app/client/dist ./client/dist
USER node
EXPOSE 5000
WORKDIR /app/server
CMD ["node","--experimental-strip-types","src/index.ts"]
