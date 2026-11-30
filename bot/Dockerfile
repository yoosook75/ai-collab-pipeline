# acp-slackbot: Slack ↔ Jira ↔ GitHub bridge (phase 2). Node 22.13+ for built-in node:sqlite.
FROM node:22-alpine
RUN apk add --no-cache openssh-client tini
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
# runs as the unprivileged "node" user; /data holds the SQLite record, /config and /secrets are mounted read-only
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--import", "tsx", "src/main.ts"]
