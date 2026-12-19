# Build the exact portable Linux x86_64 runtime bundle used outside Docker.
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS bundle
WORKDIR /opt/image-depot
RUN mkdir -p /opt/image-depot/bin /opt/image-depot/app
WORKDIR /opt/image-depot/app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY scripts ./scripts
COPY scripts/launch-portable.sh /opt/image-depot/image-depot
RUN cp "$(command -v node)" /opt/image-depot/bin/node \
    && chmod 755 /opt/image-depot/bin/node /opt/image-depot/image-depot \
    && mkdir -p /opt/image-depot/data/images/UP /opt/image-depot/data/images/PC \
       /opt/image-depot/data/images/PE /opt/image-depot/data/images/error /opt/image-depot/data/logs

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data
WORKDIR /opt/image-depot
COPY --from=bundle /opt/image-depot /opt/image-depot
RUN mkdir -p /data/images/UP /data/images/PC /data/images/PE /data/images/error /data/logs \
    && chown -R node:node /opt/image-depot /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/opt/image-depot/image-depot"]
