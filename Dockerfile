# The first two stages run on the machine that builds, whatever processor the image is for. All
# they make is JavaScript, and the last stage only copies it. So no emulation is needed.
FROM --platform=$BUILDPLATFORM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM --platform=$BUILDPLATFORM node:26-alpine AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY LICENSE package.json ./
COPY server ./server
COPY --from=packages /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-8080}/healthz" || exit 1
CMD ["node", "server/main.ts"]
