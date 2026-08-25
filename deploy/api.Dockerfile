FROM node:22.22.0-alpine3.22 AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.api.json ./
COPY apps/api ./apps/api
RUN pnpm build:api
RUN pnpm prune --prod

FROM node:22.22.0-alpine3.22 AS runtime

ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S -g 10001 madar && adduser -S -D -H -u 10001 -G madar madar
COPY --from=build --chown=madar:madar /app/package.json ./package.json
COPY --from=build --chown=madar:madar /app/node_modules ./node_modules
COPY --from=build --chown=madar:madar /app/dist-api ./dist-api
COPY --chown=madar:madar database ./database
USER 10001:10001
EXPOSE 4000
CMD ["node", "dist-api/server.js"]

