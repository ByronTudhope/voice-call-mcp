FROM node:26-alpine3.25 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM alpine:3.25
RUN apk upgrade --no-cache && apk add --no-cache libstdc++ libatomic ca-certificates openssl \
    && addgroup -g 1000 node && adduser -D -u 1000 -G node node
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1
COPY --from=deps /app ./
COPY src ./src
RUN chmod -R a+rX src package*.json
USER node
RUN node --check src/main.ts
EXPOSE 8790 8791 9099 8091
CMD ["node", "src/main.ts"]
