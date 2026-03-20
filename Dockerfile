FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim

WORKDIR /app

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY docker/healthcheck.sh /usr/local/bin/healthcheck.sh

RUN ln -s /app/dist/cli/index.js /usr/local/bin/nanobot && \
    chmod +x /app/dist/cli/index.js && \
    chmod +x /usr/local/bin/healthcheck.sh && \
    mkdir -p /root/.nanobot

EXPOSE 18790

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["/usr/local/bin/healthcheck.sh"]

ENTRYPOINT ["nanobot"]
CMD ["status"]
