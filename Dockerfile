FROM node:22-alpine

ENV NODE_ENV=production \
    TZ=Europe/Brussels

RUN apk add --no-cache tzdata && mkdir -p /data && chown node:node /data

WORKDIR /app
COPY package.json ./
COPY src ./src

USER node
VOLUME /data

HEALTHCHECK --interval=2m --timeout=10s --start-period=3m --retries=2 \
  CMD node src/healthcheck.js

CMD ["node", "src/index.js"]
