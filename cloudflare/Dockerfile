# Liftoff Cloud's server for its Cloudflare container (worker.mjs), built from
# the repository root. The same server Render runs, started by start.mjs.
FROM node:22-slim
ENV NODE_ENV=production LIFTOFF_DATA_DIR=/var/data PORT=8787
WORKDIR /srv
COPY cloud/package.json cloud/package-lock.json cloud/
RUN cd cloud && npm ci --omit=dev --no-audit --no-fund
COPY package.json ./
COPY lib lib
COPY skills skills
COPY templates templates
COPY dashboard dashboard
COPY proof/protocol.mjs proof/
COPY cloud/server.mjs cloud/
COPY cloud/lib cloud/lib
COPY cloud/public cloud/public
COPY cloudflare/start.mjs cloudflare/persist.mjs cloudflare/ledger.mjs cloudflare/
RUN mkdir -p /var/data && chown node:node /var/data
USER node
EXPOSE 8787
CMD ["node", "cloudflare/start.mjs"]
