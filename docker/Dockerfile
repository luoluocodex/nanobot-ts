FROM node:20-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:20-bookworm-slim

WORKDIR /app

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

RUN ln -s /app/dist/cli/index.js /usr/local/bin/nanobot && \
    chmod +x /app/dist/cli/index.js && \
    mkdir -p /root/.nanobot

EXPOSE 18790

ENTRYPOINT ["nanobot"]
CMD ["status"]
