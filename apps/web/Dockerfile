FROM node:24.13.0-alpine AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /web
RUN npm install -g pnpm@10.28.2
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
FROM node:24.13.0-alpine
WORKDIR /web
ENV HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /web/.next/standalone ./
COPY --from=build --chown=node:node /web/.next/static ./.next/static
USER node
CMD ["node","server.js"]
