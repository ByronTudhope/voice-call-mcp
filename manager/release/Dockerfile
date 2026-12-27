# Managed distribution build. The build context is the repository root.
FROM node:26-alpine3.25 AS deps
WORKDIR /app
COPY bridge/package.json bridge/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM alpine:3.25
RUN apk upgrade --no-cache && apk add --no-cache libstdc++ libatomic ca-certificates openssl \
    && addgroup -g 1000 node && adduser -D -u 1000 -G node node
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1
COPY --from=deps /app ./
COPY bridge/src ./src
COPY asterisk/templates/ /asterisk/templates/
COPY prompts/base.md prompts/operator-rules.md prompts/call-operator.md prompts/trusted-callers.example.json /prompts/
COPY docs/*.md /docs/
RUN chmod -R a+rX src package*.json /asterisk/templates /prompts /docs
USER node
RUN node --check src/main.ts \
    && test -r /asterisk/templates/managed/incoming.inc \
    && test -r /prompts/base.md
EXPOSE 8790 8791 9099 8091
CMD ["node", "src/main.ts"]
