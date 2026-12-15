# No packages to install: Node 24 runs the TypeScript itself and has SQLite built in.
# Pinned by tag and digest, so a rebuild gets exactly this image; Dependabot (.github/dependabot.yml) proposes updates.
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
WORKDIR /app
# copy as the runtime user so the files aren't owned by root inside the image
COPY --chown=node:node src ./src
ENV NODE_ENV=production DATA_DIR=/data PORT=8080 NODE_NO_WARNINGS=1
# the data volume starts out as this folder: owned by the user the API runs as
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 --start-period=15s \
  CMD wget --quiet --tries=1 --spider http://localhost:8080/ || exit 1
CMD ["node", "src/main.ts"]
