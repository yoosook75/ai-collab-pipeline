# acp-slackbot: Slack ↔ Jira ↔ GitHub bridge (phase 2). Node 22.13+ for built-in node:sqlite.
FROM node:22-alpine
RUN apk add --no-cache openssh-client tini
# #manager: Claude Code CLI turns a message into one intent (no tools). Pinned; raise it on purpose, not by rebuild.
RUN npm install -g @anthropic-ai/claude-code@2.1.353 && npm cache clean --force
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
# runs as an unprivileged "bot" user with the same uid as the host account (1500) that owns the secret files;
# ssh needs a passwd entry for its uid. /data holds the SQLite record, /config and /secrets are mounted read-only.
RUN addgroup -g 1500 bot && adduser -D -H -u 1500 -G bot bot && mkdir -p /data && chown bot:bot /data
USER bot
VOLUME ["/data"]
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--import", "tsx", "src/main.ts"]
